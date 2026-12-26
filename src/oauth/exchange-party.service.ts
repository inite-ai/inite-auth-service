import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import {
  ACCOUNT_STATE_SELECT,
  accountDisabledNoGrant,
  isAccountDisabled,
} from '../account/account-state';
import { emailMissingNoToken, heldWithoutEmail } from '../auth/email-required';
import { sessionCutoff } from '../auth/session/session-cutoff';
import { refuseUnverifiedToken } from '../auth/verified-email';
import { RedisService } from '../common/redis.service';
import { SettingsService } from '../common/settings/settings.service';
import { PrismaService } from '../prisma/prisma.service';
import { RevocationFeedService } from '../revocation/revocation-feed.service';

type Claims = Record<string, unknown>;

/** Which of the two tokens of an RFC 8693 request a refusal is about. */
export type ExchangeParty = 'subject_token' | 'actor_token';

const invalidGrant = (description: string) =>
  new BadRequestException({ error: 'invalid_grant', error_description: description });

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

const HELD_ACCOUNT_SELECT = {
  id: true,
  email: true,
  emailVerified: true,
  createdAt: true,
  ...ACCOUNT_STATE_SELECT,
} as const;

/**
 * Whether a token presented to the RFC 8693 exchange still stands.
 *
 * Its signature and expiry say it was good when it was signed. Since then the
 * account may have been deleted or disabled, put under the e-mail hold, or
 * had its sessions ended (a password reset or change, an operator's
 * revoke-sessions, a replayed authorization code): every other grant asks,
 * and an exchange that did not would turn a token that is refused everywhere
 * else into a fresh one. The subject and the actor are held to the same
 * rules.
 *
 * "Ended since" is read where this server writes it: the account's session
 * cutoff (auth/session/session-cutoff.ts) and the revocation feed's own list
 * (revocation/revocation-feed.ts), under the rule its readers apply, `iat`
 * earlier than the mark. A store that cannot be read refuses the exchange
 * rather than letting an ended token through, as the session middleware does.
 */
@Injectable()
export class ExchangePartyService {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly settings?: SettingsService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly feed?: RevocationFeedService,
  ) {}

  async assertStanding(claims: Claims, party: ExchangeParty): Promise<void> {
    const userId = text(claims.userId);
    if (userId) await this.assertAccount(userId, party);
    if (await this.endedSince(claims, userId)) {
      throw invalidGrant(`${party} was issued before its access was ended`);
    }
  }

  /** A person's token is exchanged only while the person has an account that may hold a token. */
  private async assertAccount(userId: string, party: ExchangeParty): Promise<void> {
    if (!this.prisma) return;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: HELD_ACCOUNT_SELECT,
    });
    if (!user) throw invalidGrant(`${party} names no account`);
    // A token of an account disabled since it was issued is not exchanged.
    if (isAccountDisabled(user)) throw accountDisabledNoGrant();
    // Nor one of an account the issuer would hand no token today
    // (verified-email.ts, email-required.ts). The refusal is recorded once,
    // by the exchange's own audit.
    refuseUnverifiedToken(this.settings, user);
    if (await heldWithoutEmail(this.prisma, this.settings, { ...user, id: userId })) {
      throw emailMissingNoToken();
    }
  }

  private async endedSince(claims: Claims, userId: string | null): Promise<boolean> {
    const iat = typeof claims.iat === 'number' && Number.isFinite(claims.iat) ? claims.iat : 0;
    try {
      const marks = await Promise.all([
        userId && this.redis ? sessionCutoff(this.redis, userId).then(seconds) : null,
        this.feedMark('sub', text(claims.sub)),
        this.feedMark('client', text(claims.client_id)),
      ]);
      return marks.some((nbf) => nbf !== null && iat < nbf);
    } catch {
      return true;
    }
  }

  private async feedMark(kind: 'sub' | 'client', id: string | null): Promise<number | null> {
    return id && this.feed ? this.feed.notBefore(kind, id) : null;
  }
}

/** A cutoff in ms as the feed's `nbf`: a token of that same second is not behind it. */
function seconds(cutoffMs: number | null): number | null {
  return cutoffMs === null ? null : Math.floor(cutoffMs / 1000);
}
