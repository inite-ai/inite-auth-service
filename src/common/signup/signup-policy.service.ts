import { BadRequestException, ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { SettingsService } from '../settings/settings.service';
import { emailDomain, isRefusedEmailDomain } from './disposable-email';
import { emitSecurityEvent } from '../../security-events/emit';
import type { EmailDoor } from '../../security-events/catalogue';
import { SubnetRateLimiter } from './subnet-rate-limiter.service';
import { requestContext } from '../request-context';
import type { SignupDoor } from './account-created';
import { SignupQuotaService } from './signup-quota.service';
import { refusal } from '../../common/problem/refusal';
import { ChallengeService } from '../challenge/challenge.service';
import { enforceChallenge } from '../challenge/challenge-enforce';

/**
 * What a sign-in that may create an account brought for the challenge. The
 * door reads it from the request; it is looked at only when an account is
 * about to be created.
 */
export interface CreationChallenge {
  /** The token the hosted page sent with the sign-in, if any. */
  token?: string;
  /** A token already verified earlier in the same sign-in (the Telegram widget's start). */
  passed?: boolean;
  /**
   * The sign-in comes from a page that is not this server's and cannot show
   * the challenge (a Telegram Mini App). Set by the door, never read from
   * the request: what such a sign-in brings is the bot-signed initData, and
   * the account it creates is still counted against every ceiling.
   */
  noPage?: boolean;
  /** The route, for the security event of a refusal. */
  route: string;
}

/** The Turnstile action of each door that asks only on creation. */
const CREATION_ACTION: Partial<Record<SignupDoor, string>> = {
  wallet: 'wallet_signup',
  telegram: 'telegram_signup',
};

/** The action the hosted page renders the widget with for a door (and the server checks). */
export const creationChallengeAction = (door: 'wallet' | 'telegram'): string => CREATION_ACTION[door]!;

/**
 * The one answer a refused registration gets, whatever the reason behind it,
 * so the response does not teach a caller which rule to work around.
 */
export const SIGNUP_REFUSED_MESSAGE = 'Registration is not available for this email address';

/** The reason code of a refusal by the disposable-mail rule (`signup.refused`). */
export const EMAIL_DOMAIN_REFUSED_REASON = 'email_domain_refused';

/** The doors that create an account from a sign-in by somebody unknown, and their switches. */
const DOOR_SWITCH: Partial<Record<SignupDoor, string>> = {
  wallet: 'WALLET_SIGNUP_ENABLED',
  telegram: 'TELEGRAM_SIGNUP_ENABLED',
  federation: 'FEDERATION_SIGNUP_ENABLED',
};

/**
 * Who may create an account by e-mail, and how many one network may create.
 * Every path that mints one from an address the caller typed (password
 * registration, the e-mail code, the sign-in link) asks here, so a rule
 * cannot be passed by switching method. The doors that mint one with no
 * address at all, or with a provider's word for it (wallet, Telegram, a
 * sign-in provider), are counted here too and have a switch each.
 * Accounts an operator or a tenant's own identity provider vouches for
 * (SCIM, SAML) do not come through this.
 */
@Injectable()
export class SignupPolicyService {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly settings: SettingsService,
    private readonly subnets: SubnetRateLimiter,
    // Optional: unit fixtures build the policy without it, and then no
    // domain is looked up and no proof is counted.
    @Optional() private readonly quota?: SignupQuotaService,
    // Optional for the same reason: without it no door asks for a challenge.
    @Optional() private readonly challenge?: ChallengeService,
  ) {}

  /**
   * A disposable-mail address: no new account is created for it, and none
   * that exists takes it as its address. A refusal is recorded once per
   * asking, with the door and the domain; the address itself is not.
   */
  isRefusedEmail(email: string, door: EmailDoor): boolean {
    if (!isRefusedEmailDomain(this.settings, email)) return false;
    emitSecurityEvent({
      event: 'signup.refused',
      door,
      reason: EMAIL_DOMAIN_REFUSED_REASON,
      details: { emailDomain: emailDomain(email) },
    });
    return true;
  }

  /**
   * Throws the generic refusal when no account may be created for the
   * address, or take it as its own (an e-mail change, a provider's word).
   */
  assertEmailAllowed(email: string, door: EmailDoor): void {
    if (this.isRefusedEmail(email, door)) throw refusal(new BadRequestException(SIGNUP_REFUSED_MESSAGE), 'blocked_domain');
  }

  /**
   * Whether mail can reach the address at all (SignupQuotaService): a domain
   * with no mail host and no address record gets no sign-up and no change of
   * address to it. The doors that answer the same to everybody ask this and
   * stay silent; the others use `assertReachable`.
   */
  async isReachable(email: string, door: EmailDoor): Promise<boolean> {
    return (await this.quota?.canReceiveMail(email, door)) ?? true;
  }

  /**
   * Whether a link or a code may start an account for this address: not on
   * the disposable-mail list, and mail can reach it.
   */
  async mayStart(email: string, door: EmailDoor): Promise<boolean> {
    return !this.isRefusedEmail(email, door) && (await this.isReachable(email, door));
  }

  /**
   * Throws the generic refusal, the same for either reason, when no account
   * may be created for the address or take it as its own: a disposable-mail
   * domain, or one no mail can reach.
   */
  async assertMayRegister(email: string, door: EmailDoor): Promise<void> {
    if (!(await this.mayStart(email, door))) throw refusal(new BadRequestException(SIGNUP_REFUSED_MESSAGE), 'blocked_domain');
  }

  /**
   * The first proof of a new account's address is about to be taken: 429
   * when its domain or mail host has had its share of new verified accounts
   * (SignupQuotaService). Asked before the link, code or token is used up.
   */
  async admitProof(proof: { email: string; door: EmailDoor; userId?: string }): Promise<void> {
    await this.quota?.admitProof(proof);
  }

  /**
   * Whether this door creates accounts at all. Each door that makes one out
   * of a sign-in by somebody unknown has a switch (Admin → Settings); off,
   * the unknown caller is refused before anything is written. Sign-in of an
   * account that exists never asks here.
   */
  assertDoorOpen(door: SignupDoor): void {
    const key = DOOR_SWITCH[door];
    if (!key || this.settings.flag(key)) return;
    throw refusal(
      new ForbiddenException({
        message: 'New accounts cannot be created by this sign-in method. Sign in to an existing account, or register another way.',
        error: 'signup_disabled',
        statusCode: 403,
      }),
      'signup_disabled',
    );
  }

  /**
   * Count one account about to be created: against the caller's network
   * (SIGNUP_SUBNET_LIMIT per SIGNUP_SUBNET_WINDOW) and against the ceiling
   * for everyone together (SIGNUP_GLOBAL_HOURLY_LIMIT); 429 when either has
   * had its share. Called right before the account is created, by every
   * self-service door, so a refused or mistyped attempt costs nothing and a
   * limit cannot be passed by switching method. The address is the
   * request's own (clientIpMiddleware), never a header; outside a request
   * (a script, a test) no network is counted.
   */
  async countSignup(door: SignupDoor = 'password'): Promise<void> {
    await this.subnets.consume('signup', requestContext.get()?.ip);
    await this.subnets.consumeGlobalSignup(door);
  }

  /** The switch and both limits, for a door that creates from a sign-in. */
  async admit(door: SignupDoor): Promise<void> {
    this.assertDoorOpen(door);
    await this.countSignup(door);
  }

  /**
   * For a door that creates an account with no e-mail address (wallet,
   * Telegram): the switch, the challenge, then the limits, with the
   * narrower ceiling for such accounts counted first
   * (SIGNUP_NO_EMAIL_HOURLY_LIMIT). Called only once the sign-in is proven
   * and nobody is linked, right before the account is created. A sign-in
   * that has no page of this server's (`creation.noPage`, a Telegram Mini
   * App) is not asked for the challenge it could not show; the switch and
   * the limits apply to it all the same.
   *
   * The challenge is asked here and not by a guard on the route, so a wallet
   * or Telegram user who already has an account is never asked. Whether one
   * exists is therefore visible in the answer only to a caller who has
   * already proven control of that wallet or Telegram account, which is the
   * person it belongs to.
   */
  async admitWithoutEmail(door: SignupDoor, creation?: CreationChallenge): Promise<void> {
    this.assertDoorOpen(door);
    await this.requireCreationChallenge(door, creation);
    await this.countWithoutEmail(door);
  }

  /** Both ceilings and the network limit, for an account created without an address by any door. */
  async countWithoutEmail(door: SignupDoor): Promise<void> {
    await this.subnets.consumeNoEmailSignup(door);
    await this.countSignup(door);
  }

  /** Whether a sign-in of this scope that would create an account needs a solved challenge now. */
  creationChallengeApplies(): boolean {
    return this.challenge?.applies('signup') ?? false;
  }

  /**
   * Verify a token handed over before it is known whether an account will
   * be created (the Telegram widget's start). False when none was sent or it
   * did not verify: the sign-in goes on, and is refused only if it turns out
   * to create an account.
   */
  async passesCreationChallenge(door: 'wallet' | 'telegram', creation: CreationChallenge): Promise<boolean> {
    if (!this.challenge || !this.creationChallengeApplies() || !creation.token) return false;
    try {
      await enforceChallenge(
        this.challenge,
        {
          token: creation.token,
          action: creationChallengeAction(door),
          route: creation.route,
          ip: requestContext.get()?.ip,
        },
        emitSecurityEvent,
      );
      return true;
    } catch {
      return false;
    }
  }

  private async requireCreationChallenge(door: SignupDoor, creation?: CreationChallenge): Promise<void> {
    const action = CREATION_ACTION[door];
    if (!action || !this.challenge || !this.creationChallengeApplies()) return;
    if (creation?.passed || creation?.noPage) return;
    await enforceChallenge(
      this.challenge,
      {
        token: creation?.token,
        action,
        route: creation?.route ?? `signup ${door}`,
        ip: requestContext.get()?.ip,
      },
      emitSecurityEvent,
    );
  }
}
