import { BadRequestException, Injectable } from '@nestjs/common';
import { SettingsService } from '../settings/settings.service';
import { domainList, isDisposableEmail } from './disposable-email';

/**
 * The one answer a refused registration gets, whatever the reason behind it,
 * so the response does not teach a caller which rule to work around.
 */
export const SIGNUP_REFUSED_MESSAGE = 'Registration is not available for this email address';

/**
 * Who may create an account by e-mail. Every path that mints one from an
 * address the caller typed (password registration, the e-mail code, the
 * sign-in link) asks here, so the rule cannot be passed by switching method.
 * Accounts an operator or an identity provider vouches for (SCIM, SAML,
 * federation) do not come through this.
 */
@Injectable()
export class SignupPolicyService {
  constructor(private readonly settings: SettingsService) {}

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
}
