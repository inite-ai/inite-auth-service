import { BadRequestException, Injectable } from '@nestjs/common';
import { SettingsService } from '../settings/settings.service';
import { domainList, isDisposableEmail } from './disposable-email';
import { SubnetRateLimiter } from './subnet-rate-limiter.service';
import { requestContext } from '../request-context';

/**
 * The one answer a refused registration gets, whatever the reason behind it,
 * so the response does not teach a caller which rule to work around.
 */
export const SIGNUP_REFUSED_MESSAGE = 'Registration is not available for this email address';

/**
 * Who may create an account by e-mail, and how many one network may create.
 * Every path that mints one from an address the caller typed (password
 * registration, the e-mail code, the sign-in link) asks here, so a rule
 * cannot be passed by switching method.
 * Accounts an operator or an identity provider vouches for (SCIM, SAML,
 * federation) do not come through this.
 */
@Injectable()
export class SignupPolicyService {
  constructor(
    private readonly settings: SettingsService,
    private readonly subnets: SubnetRateLimiter,
  ) {}

  /** A disposable-mail address: no new account is created for it. */
  isRefusedEmail(email: string): boolean {
    return isDisposableEmail(email, {
      blocked: domainList(this.settings.value('SIGNUP_BLOCKED_EMAIL_DOMAINS')),
      allowed: domainList(this.settings.value('SIGNUP_ALLOWED_EMAIL_DOMAINS')),
    });
  }

  /** Throws the generic refusal when no account may be created for the address. */
  assertEmailAllowed(email: string): void {
    if (this.isRefusedEmail(email)) throw new BadRequestException(SIGNUP_REFUSED_MESSAGE);
  }

  /**
   * Count one account about to be created against the caller's network
   * (SIGNUP_SUBNET_LIMIT per SIGNUP_SUBNET_WINDOW); 429 when the network has
   * had its share. Called right before the account is created, so a refused
   * or mistyped attempt costs the network nothing. The address is the
   * request's own (clientIpMiddleware), never a header; outside a request
   * (a script, a test) nothing is counted.
   */
  async countSignup(): Promise<void> {
    await this.subnets.consume('signup', requestContext.get()?.ip);
  }
}
