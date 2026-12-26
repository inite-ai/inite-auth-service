import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis.service';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { ERASED_REPLAY, keptPairsIn } from '../oauth/refresh-grace';
import { cutSessions } from '../auth/session/session-cutoff';
import {
  BANNED_HASH_PREFIX,
  hasBanMarker,
  isAccountDisabled,
  isAdministrativeLock,
} from './account-state';
import { setAccountMetadataKey } from '../identity/user-metadata';
import { SsfEmitterService } from '../ssf/ssf-emitter.service';
import { CAEP_EVENTS } from '../ssf/caep-event-types';
import { assertNotLastSuperadmin } from '../admin/last-superadmin';
import { SignupQuotaService } from '../common/signup/signup-quota.service';
import type { EmailDoor, SecurityEvent } from '../security-events/catalogue';
import { disabledAccount, endMembership, revokeMemberKeys } from '../organizations/membership-end';
import { changeWithSecurityEvents, type ChangeTx } from '../security-events/must-write';
import { RevocationFeedService } from '../revocation/revocation-feed.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every mailed capability an account can hold, cleared when access ends. */
const NO_MAILED_TOKENS = {
  passwordResetToken: null,
  passwordResetExpires: null,
  passwordResetOAuthParams: Prisma.DbNull,
  emailVerificationToken: null,
  emailVerificationExpires: null,
  pendingEmail: null,
  pendingEmailTokenHash: null,
  pendingEmailExpires: null,
} as const;

/** The door a first proof is recorded under, by the method that made it. */
const PROOF_DOOR: Record<string, EmailDoor> = {
  'email-verification': 'password',
  'password-reset': 'password-reset',
  'magic-link': 'magic-link',
  'email-code': 'email-code',
};

export interface AccountActor {
  /** DID or client id of the operator, for the audit row. */
  actor?: string | null;
  reason?: string | null;
  /** Why, for the relying parties (the CAEP event's reason). An operator's action when absent. */
  cause?: 'auto_suspend';
  /**
   * Events that say more about a disable (the rule that made it): written in
   * the transaction of the change, so the account is not disabled without them.
   */
  also?: SecurityEvent[];
}

/**
 * The one place an account's access is ended or given back.
 *
 * `disable` and `enable` are operator actions (admin API). `endSessions` is
 * what a password reset, a password change and an e-mail change call: the
 * account stays usable, everything signed in before the change is not.
 */
@Injectable()
export class AccountStateService {
  private readonly logger = new Logger(AccountStateService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly audit?: OAuthAuditService,
  ) {}

  // Property injection: the unit fixtures build this service without it.
  @Optional() @Inject(SsfEmitterService) private readonly ssf?: SsfEmitterService;
  @Optional() @Inject(SignupQuotaService) private readonly quota?: SignupQuotaService;
  @Optional() @Inject(RevocationFeedService) private readonly feed?: RevocationFeedService;

  /**
   * Tell the relying parties (Shared Signals). They hold what this server
   * cannot end: their own copy of the person and the keys they issued to
   * them. The subject is the DID, the `sub` of every token. Awaited so the
   * event is in the stream's queue before the operator is answered; a
   * failure is logged and never undoes the change of state.
   */
  private async signal(eventType: string, did: string | null | undefined, reason: string): Promise<void> {
    if (!this.ssf || !did) return;
    try {
      await this.ssf.emit({ eventType, subject: did, claims: { reason } });
    } catch (err) {
      this.logger.warn(`Security event ${eventType} not queued: ${(err as Error)?.message}`);
    }
  }

  /**
   * End what is signed in as this account: refresh tokens (and the pair the
   * reuse grace kept), sign-in links, and every browser session
   * (session-cutoff.ts). Access tokens already issued are refused by the
   * resource servers from the revocation feed (revocation/revocation-feed.ts):
   * the tokens held so far, and not the sign-in that follows. `disable` adds
   * its own mark, behind which every token of the account is.
   *
   * Inside a change (`db` is its transaction) the session cutoff and the
   * feed's mark are the steps a rollback does not undo. They are harmless
   * then: the account signs in again and nothing else has changed.
   */
  async endSessions(
    userId: string,
    db: ChangeTx = this.prisma,
  ): Promise<{ refreshTokensRevoked: number; feedWritten: boolean }> {
    const now = new Date();
    const revoked = await db.refreshToken.updateMany({
      where: { userId, revoked: false },
      data: { revoked: true, revokedAt: now },
    });
    await db.refreshToken.updateMany({
      where: keptPairsIn({ userId }),
      data: ERASED_REPLAY,
    });
    await db.magicLink.deleteMany({ where: { userId } });
    await cutSessions(this.redis, userId, now.getTime());
    let feedWritten = false;
    if (this.feed) {
      const user = await db.user.findUnique({ where: { id: userId }, select: { did: true } });
      feedWritten = await this.feed.sessionsEnded(user?.did, now.getTime());
    }
    return { refreshTokensRevoked: revoked.count, feedWritten };
  }

  /** `endSessions`, and the account's agents: a disabled account acts through nothing. */
  async endAccess(
    userId: string,
    db: ChangeTx = this.prisma,
  ): Promise<{ refreshTokensRevoked: number; feedWritten: boolean }> {
    const ended = await this.endSessions(userId, db);
    await db.agent.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return ended;
  }

  /**
   * A first proof makes a new verified account: it is counted against the
   * share of its mail domain and mail host (SignupQuotaService) before
   * anything is changed, so over the limit the caller's link or code is
   * still good later. A sign-in provider that vouches for the address is
   * not counted: the provider, not a mailbox at the domain, is the proof.
   */
  private async countProof(userId: string, method: string): Promise<void> {
    if (!this.quota || method.startsWith('federation:')) return;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true },
    });
    if (!user?.email || user.emailVerified) return;
    await this.quota.admitProof({ email: user.email, door: PROOF_DOOR[method] ?? 'password', userId });
  }

  /**
   * The first proof of an address by whoever reads its mailbox (a code, a
   * sign-in link, a reset, a provider that vouches for it).
   *
   * An account can exist before that: anybody may register an address with
   * a password. Whatever was put on the account before the proof was put
   * there by someone who had not proven the address, so it does not survive
   * it: password, passkeys, wallets, linked identities, two-factor, API
   * keys, agents, refresh tokens and sessions are removed, and the prover
   * starts from a clean account. Conditional on `emailVerified: false`, so
   * of two proofs arriving together one does this and the other finds an
   * ordinary verified account. Returns whether this call was the first proof.
   */
  async proveEmail(userId: string, by: { method: string; keepIdentityId?: string }): Promise<boolean> {
    await this.countProof(userId, by.method);
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { did: true } });
    // The wipe and its record are one transaction (must-write.ts): either the
    // address is proven, the earlier credentials are gone and the event says
    // so, or none of it happened and the caller's link or code is still good.
    const wiped = await changeWithSecurityEvents(
      this.prisma,
      (tx) => this.wipeForFirstProof(tx, userId, by),
      (removed) =>
        removed
          ? [
              {
                event: 'audit.recorded',
                name: 'account.email_first_proof',
                subjectUserId: userId,
                actor: { kind: 'person', userId },
                details: { sub: user?.did, ...removed },
              },
            ]
          : [],
    );
    if (!wiped) return false;
    await this.audit?.recordRow({
      event: 'account.email_first_proof',
      sub: user?.did,
      success: true,
      metadata: { userId, ...wiped },
    });
    return true;
  }

  /** What `proveEmail` removes, or null when the address was already proven. */
  private async wipeForFirstProof(
    tx: ChangeTx,
    userId: string,
    by: { method: string; keepIdentityId?: string },
  ) {
    const { count } = await tx.user.updateMany({
      where: { id: userId, emailVerified: false },
      data: {
        emailVerified: true,
        passwordHash: null,
        twoFactorSecret: null,
        twoFactorEnabled: false,
        failedLoginCount: 0,
        ...NO_MAILED_TOKENS,
      },
    });
    if (count !== 1) return null;
    const passkeys = await tx.passkey.deleteMany({ where: { userId } });
    const wallets = await tx.wallet.deleteMany({ where: { userId } });
    const identities = await tx.oAuthIdentity.deleteMany({
      where: { userId, ...(by.keepIdentityId ? { id: { not: by.keepIdentityId } } : {}) },
    });
    const apiKeys = await tx.apiKey.updateMany({
      where: { userId, revoked: false },
      data: { revoked: true, revokedAt: new Date() },
    });
    await setAccountMetadataKey(tx, userId, { key: 'backupCodes', value: [] });
    const ended = await this.endAccess(userId, tx);
    return {
      method: by.method,
      passkeysRemoved: passkeys.count,
      walletsRemoved: wallets.count,
      identitiesRemoved: identities.count,
      apiKeysRevoked: apiKeys.count,
      ...ended,
    };
  }

  /**
   * Disabling and enabling are made with their security event
   * (must-write.ts): if `account.disabled` cannot be stored, the account is
   * not disabled and the operator is told to try again.
   */
  async disable(userId: string, by: AccountActor = {}): Promise<{ disabledAt: string }> {
    const user = await this.load(userId);
    // A disabled account signs in nowhere, the console included.
    await assertNotLastSuperadmin(this.prisma, user, null);
    const disabledAt = user.disabledAt ?? new Date();
    const keysEnd = disabledAccount(userId, by);
    const actor = keysEnd.actor;
    const made = await changeWithSecurityEvents(
      this.prisma,
      async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: {
            disabledAt,
            disabledReason: by.reason?.slice(0, 500) ?? user.disabledReason,
            ...NO_MAILED_TOKENS,
          },
        });
        // A disabled account is a member nowhere: its keys do not wait for it.
        const keys = await revokeMemberKeys(tx, keysEnd);
        return { keys, ended: { ...(await this.endAccess(userId, tx)), apiKeysRevoked: keys.length } };
      },
      ({ keys, ended }) => [
        {
          event: 'account.disabled',
          subjectUserId: userId,
          actor,
          details: {
            sub: user.did,
            from: user.disabledAt ? 'disabled' : 'active',
            to: 'disabled',
            reason: by.reason ?? null,
            cause: by.cause ?? null,
            ...ended,
          },
        },
        ...keys,
        ...(by.also ?? []),
      ],
    ).then((done) => done.ended);
    // Once the state is stored and nothing more is issued: every token the
    // account holds is behind this mark at the resource servers.
    const ended = { ...made, feedWritten: await this.closeInFeed(user.did) };
    await this.signal(CAEP_EVENTS.accountDisabled, user.did, by.cause ?? 'admin_disable');
    await this.audit?.recordRow({
      event: 'admin.user.disabled',
      sub: user.did,
      success: true,
      metadata: { userId, actor: by.actor ?? null, reason: by.reason ?? null, ...ended },
    });
    return { disabledAt: disabledAt.toISOString() };
  }

  private async closeInFeed(did: string | null | undefined): Promise<boolean> {
    return this.feed ? this.feed.accountDisabled(did, Date.now()) : false;
  }

  /**
   * Everything `disable` does after the state is written, again, for an
   * account that is already disabled: refresh tokens, agents, browser
   * sessions, the revocation feed and the Shared Signals event. For an
   * account whose state was set where none of that ran (a row edited by
   * hand), and for a receiver that missed the event. It changes no state and
   * refuses an account that is not disabled.
   */
  async signalDisabled(
    userId: string,
    by: AccountActor = {},
  ): Promise<{ signalled: true; feedWritten: boolean }> {
    const user = await this.load(userId);
    if (!isAccountDisabled(user)) throw new BadRequestException('The account is not disabled');
    const made = await endMembership(this.prisma, disabledAccount(userId, { actor: by.actor }), (tx) =>
      this.endAccess(userId, tx),
    );
    const ended = { ...made, feedWritten: await this.closeInFeed(user.did) };
    await this.signal(CAEP_EVENTS.accountDisabled, user.did, 'admin_disable');
    await this.audit?.recordRow({
      event: 'admin.user.disabled',
      sub: user.did,
      success: true,
      metadata: { userId, actor: by.actor ?? null, reason: by.reason ?? null, again: true, ...ended },
    });
    return { signalled: true, feedWritten: ended.feedWritten };
  }

  /**
   * Give the account back. Clears every marker `isAccountDisabled` reads; a
   * hand-written ban marker in `passwordHash` is not a password, so the
   * account comes back without one and sets it through a mailed reset.
   */
  async enable(userId: string, by: AccountActor = {}): Promise<{ enabled: true }> {
    const user = await this.load(userId);
    if (!isAccountDisabled(user)) throw new BadRequestException('The account is not disabled');
    const was = { hadBanMarker: hasBanMarker(user), previousReason: user.disabledReason };
    await changeWithSecurityEvents(
      this.prisma,
      (tx) =>
        tx.user.update({
          where: { id: userId },
          data: {
            disabledAt: null,
            disabledReason: null,
            ...(isAdministrativeLock(user) ? { lockoutUntil: null, failedLoginCount: 0 } : {}),
            ...(hasBanMarker(user) ? { passwordHash: null } : {}),
          },
        }),
      () => ({
        event: 'account.enabled',
        subjectUserId: userId,
        actor: { kind: 'operator', userId: by.actor ?? null },
        details: { sub: user.did, from: 'disabled', to: 'active', reason: by.reason ?? null, ...was },
      }),
    );
    await this.signal(CAEP_EVENTS.accountEnabled, user.did, 'admin_enable');
    await this.audit?.recordRow({
      event: 'admin.user.enabled',
      sub: user.did,
      success: true,
      metadata: { userId, actor: by.actor ?? null, reason: by.reason ?? null, ...was },
    });
    return { enabled: true };
  }

  private async load(userId: string) {
    if (!UUID.test(userId)) throw new BadRequestException('Invalid user id');
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        did: true,
        disabledAt: true,
        disabledReason: true,
        emailVerified: true,
        metadata: true,
        passwordHash: true,
        lockoutUntil: true,
        failedLoginCount: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }
}

/**
 * The service is injected as optional where unit fixtures build a sign-in
 * service by hand; a path that needs it fails rather than skipping the step.
 */
export function requireAccountState(service: AccountStateService | undefined): AccountStateService {
  if (!service) throw new Error('AccountStateService is required on this path');
  return service;
}

export { BANNED_HASH_PREFIX };
