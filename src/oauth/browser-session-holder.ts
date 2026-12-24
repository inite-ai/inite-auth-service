import { UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';

/** The browser session a question was put to, and the account signed in to it. */
export interface SessionHolder {
  sessionId: string;
  userId: string;
}

/**
 * Who is answering: the browser session, and only it. A bearer token alone
 * cannot hold a ticket, and a token for another account than the session's
 * is refused, so an approval (a consent, a device) is always tied to the
 * browser that showed the question.
 */
export function browserSessionHolder(req: Request): SessionHolder {
  const userId = (req.user as { userId?: string } | undefined)?.userId;
  const sessionUserId = req.session?.userId;
  if (!userId || !sessionUserId || sessionUserId !== userId || !req.sessionID) {
    throw new UnauthorizedException({
      error: 'login_required',
      error_description: 'Sign in again to continue',
    });
  }
  return { sessionId: req.sessionID, userId };
}
