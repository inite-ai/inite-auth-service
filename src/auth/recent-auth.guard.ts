import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  SENSITIVE_ACTION_MAX_AUTH_AGE_DEFAULT,
  SENSITIVE_ACTION_MAX_AUTH_AGE_SECONDS,
} from '../common/settings/sensitive-action-settings';
import { SettingsService } from '../common/settings/settings.service';
import { StepUpService } from '../oauth/step-up.service';
import { durationSeconds } from '../oauth/token-expiry';
import { lastAuthenticatedAt } from '../access/auth-age';

// Moved to access/auth-age.ts, where the principal is resolved; kept here for its importers.
export { lastAuthenticatedAt };

/** The setting in seconds; 0 is "off". An unreadable value is the default, never off. */
export function sensitiveActionMaxAge(settings: SettingsService): number {
  const raw = settings.value(
    SENSITIVE_ACTION_MAX_AUTH_AGE_SECONDS,
    String(SENSITIVE_ACTION_MAX_AUTH_AGE_DEFAULT),
  );
  return durationSeconds(raw) ?? SENSITIVE_ACTION_MAX_AUTH_AGE_DEFAULT;
}

/**
 * A change to what signs the account in (password, e-mail address, passkeys,
 * TOTP, linked wallets), ending every session, and deleting the account need
 * a recent sign-in: a session or token left open is not enough to take the
 * account over. Stands after the guard that authenticates the caller; it
 * authenticates nobody itself.
 *
 * Refused with RFC 9470's `insufficient_user_authentication` and `max_age`
 * (step-up.service.ts); the account UI answers that with a confirmation
 * prompt and repeats the request.
 */
@Injectable()
export class RecentAuthGuard implements CanActivate {
  private readonly stepUp = new StepUpService();

  constructor(private readonly settings: SettingsService) {}

  canActivate(context: ExecutionContext): boolean {
    const maxAge = sensitiveActionMaxAge(this.settings);
    if (maxAge === 0) return true;
    const http = context.switchToHttp();
    this.stepUp.assertRecent(
      lastAuthenticatedAt(http.getRequest<Request>()),
      maxAge,
      http.getResponse<Response>(),
    );
    return true;
  }
}
