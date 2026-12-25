import type { OAuthClient, Organization, User } from '@prisma/client';
import { sanitizeCustomClaims } from '../oauth/custom-claims';
import { issuedRoles } from '../oauth/issued-roles';
import { orgClaims } from '../oauth/org-claims';

/** What a demo token is built from: the persona's rows and the product's client. */
export interface DemoTokenRequest {
  user: User;
  org: Organization;
  /** The persona's Membership.role in the demo org. */
  role: string;
  /** The persona's key (`owner`, `nurse`): the token's `demo_persona`. */
  persona: string;
  client: OAuthClient;
  scopes: string[];
}

/**
 * The claims of the access token of a normal sign-in of this persona in the
 * demo org (access-token-claims.ts), with four differences: the org is always
 * the demo org, `demo: true` is always set, `demo_persona` names the persona's
 * key, and there is no `platform_role` (a demo token never carries staff
 * power). The key says which seat of the product's demo this is; it grants
 * nothing, and the product reads the persona's role from its own rows.
 */
export function demoTokenClaims(request: DemoTokenRequest): Record<string, unknown> {
  const { user, org, role, persona, client, scopes } = request;
  const metaRoles = (user.metadata as { roles?: string[] } | null)?.roles ?? [];
  const scope = scopes.join(' ');
  return {
    sub: user.did,
    client_id: client.clientId,
    userId: user.id,
    email: user.email,
    email_verified: user.emailVerified,
    name: user.name,
    picture: user.avatarUrl,
    // Same rule as a sign-in: a demo persona is never a platform operator,
    // so its `admin` is in org_role alone (issued-roles.ts).
    roles: issuedRoles({ user: { metadata: null }, accountRoles: metaRoles, orgRole: role }),
    ...orgClaims({
      org: org.companyId,
      orgId: org.id,
      orgRole: role,
      orgSlug: org.slug,
      demo: true,
    }),
    demo_persona: persona,
    ...sanitizeCustomClaims(client.customClaims),
    scope,
  };
}
