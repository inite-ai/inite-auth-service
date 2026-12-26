import { Injectable, BadRequestException, Optional, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../common/redis.service';
import { IdentityService } from '../../identity/identity.service';
import { LoggerService } from '../../common/logger.service';
import type { User } from '@prisma/client';
import { NormalizedProfile } from './contracts/normalized-profile';
import { FederationState } from './contracts/federation-state';
import { FederationResult } from './contracts/federation-result';
import { FederationEmailConflictError } from './contracts/federation-email-conflict.error';
import { FederationProviders } from './federation-providers.service';
import { ProviderConfig } from './contracts/provider-config';
import { carryOAuthParams } from './failed-sign-in';
import { assertAccountActive } from '../../account/account-state';
import { AccountStateService, requireAccountState } from '../../account/account-state.service';
import { SignupPolicyService, type CreationChallenge } from '../../common/signup/signup-policy.service';
import { TELEGRAM_PROVIDER } from '../telegram/contracts/telegram-provider';
import { logAccountCreated, type SignupDoor } from '../../common/signup/account-created';
import { refusal } from '../../common/problem/refusal';
import { emailTaken, findUserByEmail, normaliseEmail } from '../../common/email-identity';

const STATE_TTL_SECONDS = 600; // 10 min to complete the round-trip
const STATE_KEY = (state: string) => `federation:state:${state}`;

@Injectable()
export class FederationService {
  private readonly logger = new LoggerService();

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly identityService: IdentityService,
    private readonly providers: FederationProviders,
    @Optional() private readonly accountState?: AccountStateService,
    // Optional: unit fixtures build this service without it, and then no
    // door switch or sign-up limit applies.
    @Optional() private readonly signupPolicy?: SignupPolicyService,
  ) {
    this.logger.setContext('FederationService');
  }

  /** Providers with credentials configured, for the login UI. */
  getEnabledProviders(): Array<{ id: string; displayName: string }> {
    return this.providers.getEnabledProviders();
  }

  /**
   * Build the provider authorization URL and stash CSRF/PKCE state in Redis.
   * `returnTo` is where the callback sends the browser afterwards;
   * `oauthParams` carries an in-flight /authorize continuation.
   */
  async getAuthorizationUrl(
    providerId: string,
    opts: { returnTo: string; oauthParams: Record<string, string> },
  ): Promise<{ url: string; state: string }> {
    const cfg = this.providers.resolveConfig(providerId);
    const endpoints = await this.providers.getEndpoints(cfg);

    const state = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(16).toString('base64url');

    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: this.providers.redirectUri(cfg.id),
      response_type: 'code',
      scope: cfg.scopes.join(' '),
      state,
    });

    let codeVerifier: string | undefined;
    if (cfg.usesPkce) {
      codeVerifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
      params.set('code_challenge', challenge);
      params.set('code_challenge_method', 'S256');
    }
    // OIDC providers get a nonce; harmless for plain OAuth2 (GitHub ignores it).
    if (cfg.id !== 'github') params.set('nonce', nonce);

    const stateData: FederationState = {
      provider: cfg.id,
      codeVerifier,
      nonce,
      returnTo: opts.returnTo,
      oauthParams: opts.oauthParams,
    };
    await this.redis.set(STATE_KEY(state), JSON.stringify(stateData), STATE_TTL_SECONDS);

    // `state` goes back to the caller as well, to be bound to the browser.
    return { url: `${endpoints.authorizationEndpoint}?${params.toString()}`, state };
  }

  /**
   * Handle the provider redirect: validate state, exchange the code, fetch the
   * profile, and resolve it to a local user (link or JIT-create).
   */
  async handleCallback(
    providerId: string,
    query: { code?: string; state?: string; error?: string },
  ): Promise<FederationResult> {
    const cfg = this.providers.resolveConfig(providerId);

    if (query.error) {
      throw refusal(new UnauthorizedException(`Provider returned error: ${query.error}`), 'unauthenticated', 'provider_refused');
    }
    if (!query.code || !query.state) {
      throw new BadRequestException('Missing code or state');
    }

    const raw = await this.redis.getDel(STATE_KEY(query.state));
    if (!raw) {
      // Unknown/expired/replayed state — CSRF protection.
      throw refusal(new UnauthorizedException('Invalid or expired state'), 'unauthenticated', 'state_mismatch');
    }
    const stateData: FederationState = JSON.parse(raw);
    try {
      return await this.completeCallback(cfg, query.code, stateData);
    } catch (err) {
      // The state is gone; a failure from here on still says which request it was for.
      throw carryOAuthParams(err, stateData.oauthParams);
    }
  }

  private async completeCallback(
    cfg: ProviderConfig,
    code: string,
    stateData: FederationState,
  ): Promise<FederationResult> {
    if (stateData.provider !== cfg.id) {
      throw refusal(new UnauthorizedException('State/provider mismatch'), 'unauthenticated', 'state_mismatch');
    }

    const endpoints = await this.providers.getEndpoints(cfg);
    const tokens = await this.providers.exchangeCode(cfg, endpoints, {
      code,
      codeVerifier: stateData.codeVerifier,
    });
    const profile = await this.providers.fetchProfile(cfg, endpoints, tokens);

    const { user, isNewUser } = await this.resolveUser(profile);
    return {
      user,
      isNewUser,
      returnTo: stateData.returnTo,
      oauthParams: stateData.oauthParams,
    };
  }

  // ─────────────────────────── linking / JIT ───────────────────────────

  /**
   * The user an external identity is already linked to, or null. Never
   * links or creates: for a caller that must not open an account (a Mini App
   * that only serves people who linked first).
   */
  async findLinkedUser(
    provider: string,
    subject: string,
  ): Promise<FederationResult['user'] | null> {
    const existing = await this.prisma.oAuthIdentity.findUnique({
      where: { provider_providerSubject: { provider, providerSubject: subject } },
      include: { user: true },
    });
    if (existing) assertAccountActive(existing.user);
    return existing ? this.shapeUser(existing.user) : null;
  }

  /**
   * Resolve a normalized provider profile to a local user.
   *
   * 1. Known (provider, subject) → that user (refresh the snapshot).
   * 2. Verified email matching a local user → link to it.
   * 3. Verified email, no local user → JIT-create + link.
   * 4. Unverified email matching a local user → refuse (takeover risk).
   * 5. Unverified or absent email, no match → JIT-create + link.
   */
  async resolveUser(
    profile: NormalizedProfile,
    /** What the sign-in brought for the challenge a new account without an address needs. */
    creation?: CreationChallenge,
  ): Promise<{ user: FederationResult['user']; isNewUser: boolean }> {
    const existing = await this.prisma.oAuthIdentity.findUnique({
      where: {
        provider_providerSubject: {
          provider: profile.provider,
          providerSubject: profile.subject,
        },
      },
      include: { user: true },
    });

    if (existing) {
      // Federated, SAML and Telegram sign-ins all resolve here: a disabled
      // account is refused before anything is refreshed or linked.
      assertAccountActive(existing.user);
      await this.prisma.oAuthIdentity.update({
        where: { id: existing.id },
        data: this.snapshot(profile),
      });
      return { user: this.shapeUser(existing.user), isNewUser: false };
    }

    const emailUser = profile.email
      ? await findUserByEmail(this.prisma, profile.email)
      : null;

    if (emailUser) return this.linkByEmail(emailUser, profile);
    // Accounts that have the address in other spellings only: none is linked and no further one is made.
    if (profile.email && profile.emailVerified && (await emailTaken(this.prisma, profile.email))) {
      throw new FederationEmailConflictError(profile.email);
    }

    return this.createFromProfile(profile, creation);
  }

  /** Rules 3 and 5: nobody is linked and no account matches. */
  private async createFromProfile(
    profile: NormalizedProfile,
    creation?: CreationChallenge,
  ): Promise<{ user: FederationResult['user']; isNewUser: boolean }> {
    // JIT-create. Reuse identity issuance so the new user gets a DID.
    // An address the provider does not vouch for is not written as the
    // account's address: it would hold that address against its owner. It
    // stays on the identity row (snapshot) only.
    // Nobody is linked and no account matches: whether this door creates
    // one is the operator's choice, and a new account counts against the
    // sign-up limits like any other (signup-policy.service.ts).
    const door = await this.admitNewAccount(profile, creation);
    let user = await this.identityService.createIdentity(
      (profile.emailVerified ? profile.email : null) ?? undefined,
      profile.displayName ?? undefined,
    );
    if (profile.emailVerified || profile.avatarUrl) {
      user = await this.prisma.user.update({
        where: { id: user.id },
        data: {
          emailVerified: profile.emailVerified || undefined,
          avatarUrl: profile.avatarUrl ?? undefined,
        },
      });
    }
    await this.linkIdentity(user.id, profile);
    logAccountCreated({
      door,
      userId: user.id,
      // A provider's verified address, or the Telegram account a bot's signature proved.
      contactProven: door === 'telegram' || Boolean(profile.emailVerified && profile.email),
    });
    this.logger.auth('Federated identity JIT-created new user', {
      provider: profile.provider,
      userId: user.id,
    });
    return { user: this.shapeUser(user), isNewUser: true };
  }

  /**
   * Whether an account may be created for this profile: the address a
   * provider vouches for becomes the account's address, so it answers to
   * the same disposable-mail rule as one typed at sign-up; then the door's
   * switch and the sign-up limits. An account that will have no address is
   * counted against the ceiling for those as well.
   */
  private async admitNewAccount(
    profile: NormalizedProfile,
    creation?: CreationChallenge,
  ): Promise<SignupDoor> {
    const door: SignupDoor = profile.provider === TELEGRAM_PROVIDER ? 'telegram' : 'federation';
    const withAddress = Boolean(profile.emailVerified && profile.email);
    if (withAddress) this.signupPolicy?.assertEmailAllowed(profile.email as string, door);
    // Telegram never names an address: its new accounts answer the
    // challenge where the sign-in has a page of this server's (the widget,
    // not a Mini App) and the ceiling for accounts without one.
    if (door === 'telegram') await this.signupPolicy?.admitWithoutEmail(door, creation);
    else if (withAddress) await this.signupPolicy?.admit(door);
    else {
      // A provider that vouches for no address: the same ceiling, no challenge
      // (the provider's redirect carries no token of this server's page).
      this.signupPolicy?.assertDoorOpen(door);
      await this.signupPolicy?.countWithoutEmail(door);
    }
    return door;
  }

  /** A local account already holds the address the provider names. */
  private async linkByEmail(
    emailUser: User,
    profile: NormalizedProfile,
  ): Promise<{ user: FederationResult['user']; isNewUser: boolean }> {
    if (!profile.emailVerified) {
      throw new FederationEmailConflictError(profile.email as string);
    }
    assertAccountActive(emailUser);
    // The provider vouches for the address: if nobody had proven it here
    // yet, what was put on the account before goes (proveEmail).
    if (!emailUser.emailVerified) {
      await requireAccountState(this.accountState).proveEmail(emailUser.id, { method: `federation:${profile.provider}` });
    }
    await this.linkIdentity(emailUser.id, profile);
    this.logger.auth('Federated identity linked to existing user', {
      provider: profile.provider,
      userId: emailUser.id,
    });
    return { user: this.shapeUser(emailUser), isNewUser: false };
  }

  private async linkIdentity(userId: string, profile: NormalizedProfile): Promise<void> {
    await this.prisma.oAuthIdentity.create({
      data: {
        userId,
        provider: profile.provider,
        providerSubject: profile.subject,
        ...this.snapshot(profile),
      },
    });
  }

  private snapshot(profile: NormalizedProfile) {
    return {
      email: profile.email && normaliseEmail(profile.email),
      emailVerified: profile.emailVerified,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      profile: profile.raw as object,
    };
  }

  private shapeUser(u: {
    id: string;
    did: string;
    email: string | null;
    name: string | null;
  }): FederationResult['user'] {
    return { id: u.id, did: u.did, email: u.email, name: u.name };
  }
}
