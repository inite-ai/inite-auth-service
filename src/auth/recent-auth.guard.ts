import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  SENSITIVE_ACTION_MAX_AUTH_AGE_DEFAULT,
  SENSITIVE_ACTION_MAX_AUTH_AGE_SECONDS,
} from '../common/settings/sensitive-action-settings';
import { SettingsService } from '../common/settings/settings.service';
import { StepUpService } from '../oauth/step-up.service';
import { durationSeconds } from '../oauth/token-expiry';

/**
 * When the caller last proved who they are, as far as this request shows.
 *
 *  - The browser session of the same account: when the account was bound to
 *    it, which every sign-in and every confirmation (passkey step-up, an
 *    e-mailed code) stamps (session-cutoff.ts `authAt`).
 *  - The first-party token: the passkey ceremony it states (`amr` + `auth_time`).
 *
 * The later of the two. A token says nothing else about when the person
 * signed in (the session hands out a new one on request), so a bearer token
 * with no session and no passkey ceremony has no known time.
 */
export function lastAuthenticatedAt(req: Request): Date | null {
  const user = req.user as { userId?: string; passkeyAt?: Date | null } | undefined;
  if (!user?.userId) return null;
  const session = req.session as { userId?: string; authAt?: unknown } | undefined;
  const fromSession =
    session?.userId === user.userId && typeof session.authAt === 'number' ? session.authAt : 0;
  const fromToken = user.passkeyAt instanceof Date ? user.passkeyAt.getTime() : 0;
  const latest = Math.max(fromSession, Number.isFinite(fromToken) ? fromToken : 0);
  return latest > 0 ? new Date(latest) : null;
}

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
