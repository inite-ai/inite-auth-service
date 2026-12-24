import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { SettingsService } from '../settings/settings.service';
import { emailDomain, isRefusedEmailDomain } from './disposable-email';
import { emitSecurityEvent } from '../../security-events/emit';
import type { EmailDoor } from '../../security-events/catalogue';
import { SubnetRateLimiter } from './subnet-rate-limiter.service';
import { requestContext } from '../request-context';
import type { SignupDoor } from './account-created';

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
  constructor(
    private readonly settings: SettingsService,
    private readonly subnets: SubnetRateLimiter,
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
    if (this.isRefusedEmail(email, door)) throw new BadRequestException(SIGNUP_REFUSED_MESSAGE);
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
    throw new ForbiddenException({
      message: 'New accounts cannot be created by this sign-in method. Sign in to an existing account, or register another way.',
      error: 'signup_disabled',
      statusCode: 403,
    });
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
}
