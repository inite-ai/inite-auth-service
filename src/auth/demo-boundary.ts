import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { isDemoPersonaEmail } from '../organizations/demo-tenant';

/**
 * The demo stays in the products. A demo token (demo-grant.ts) is a
 * read-only, two-hour pass for a product's resource servers, issued without
 * any credential; it is not a sign-in at this server. Without this boundary
 * Auth's own endpoints took it as one, so the pass could be turned into an
 * ordinary grant: a session, an authorization code, a consent, a refresh
 * token, a credential on the persona's account.
 *
 * Two markers, either one refuses, so a token that lost its claim on the way
 * is still caught by the account it names:
 *  - the token says `demo` (org-claims.ts writes `demo: true`, nothing else);
 *  - the user is a demo persona (`metadata.isDemo`, or a seeded persona
 *    address under `.invalid`, demo-tenant.ts).
 *
 * What still serves a demo token, on purpose: the demo grant itself,
 * introspection and revocation (the product authenticates as a client), and
 * the RFC 8693 exchange, which carries `demo` on to the target resource.
 */

/** Any `demo` claim but an explicit false: the issuer only ever writes true. */
export function carriesDemoClaim(payload: { demo?: unknown } | null | undefined): boolean {
  return payload?.demo !== undefined && payload.demo !== false;
}

export interface MaybeDemoUser {
  email?: string | null;
  metadata?: unknown;
}

export function isDemoPersonaUser(user: MaybeDemoUser | null | undefined): boolean {
  if (!user) return false;
  const meta = user.metadata as { isDemo?: unknown } | null | undefined;
  return meta?.isDemo === true || isDemoPersonaEmail(user.email);
}

/** RFC 6749 §4.1.2.1: the resource owner's side refused; no code, no consent. */
export const demoAccessDenied = (): ForbiddenException =>
  new ForbiddenException({
    error: 'access_denied',
    error_description: 'A demo account cannot authorize applications',
  });

/** RFC 6749 §5.2, at the token endpoint: nothing a demo persona holds is a grant. */
export const demoNoGrant = (): BadRequestException =>
  new BadRequestException({
    error: 'invalid_grant',
    error_description: 'A demo account holds no grant',
  });

/** The one query the code, consent and device valves share. */
interface UserLookup {
  user: {
    findUnique(args: {
      where: { id: string };
      select: { email: true; metadata: true };
    }): Promise<MaybeDemoUser | null>;
  };
}

/** Throws `access_denied` when the user is a demo persona. */
export async function refuseDemoPersona(prisma: UserLookup, userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, metadata: true },
  });
  if (isDemoPersonaUser(user)) throw demoAccessDenied();
}

/**
 * Refuses the token GET /oauth/session was handed when it says `demo`, or
 * names a demo persona without saying so.
 */
export async function refuseDemoSession(
  prisma: UserLookup,
  payload: Record<string, unknown>,
): Promise<void> {
  if (carriesDemoClaim(payload)) throw new UnauthorizedException('Invalid token');
  if (typeof payload.userId === 'string') await refuseDemoPersona(prisma, payload.userId);
}
