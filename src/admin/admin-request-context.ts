import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/authenticated-user';

/** Pulls IP + UA off an admin request for audit-log enrichment. */
export function adminContext(req: Request): {
  ip: string;
  userAgent: string;
  operatorSub: string | null;
} {
  const ip = req.ip || '';
  const user = (req as Request & { user?: AuthenticatedUser }).user;
  const operatorSub =
    user?.kind === 'user'
      ? user.userId
      : user?.kind === 'machine'
        ? user.sub
        : null;
  return {
    ip,
    userAgent: (req.headers['user-agent'] as string | undefined) ?? '',
    operatorSub,
  };
}
