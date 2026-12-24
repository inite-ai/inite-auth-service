import { CUSTOMER_ROLE } from './customer-lane';

/**
 * Which organisation a person's token names.
 *
 * A person can belong to several organisations, and a product reads `org` as
 * the tenant it works in, so the choice has to be the same on every request
 * and must not hand one product's tenant to another:
 *
 *   1. The client's tenant (customer-lane.ts `tokenTenant`), when the person
 *      is an active member of it. A `customer` membership counts only for a
 *      customer-lane client: the lane is the one door a customer's token
 *      comes through.
 *   2. Otherwise a staff membership (any role but `customer`), in this
 *      order: an organisation the client keeps itself (companyId
 *      `<clientId>:<tenant>`: app orgs and storefront orgs), the person's
 *      own personal workspace, then the rest; oldest first inside each, the
 *      membership id last so two equal dates still sort one way.
 *   3. Never: a `customer` membership for any other client, or an app
 *      organisation another client keeps (metadata.app.owner) — being a
 *      learner in one product's team is not being a tenant of another
 *      product.
 *
 * Only active memberships are passed in: one that waits for the person's
 * agreement (`pending`) or was switched off names nothing.
 */
export interface TokenMembership {
  id: string;
  role: string;
  createdAt: Date;
  organization: { companyId: string; metadata: unknown };
}

export interface TokenClient {
  clientId: string;
  /** The companyId the token is for (customer-lane.ts `tokenTenant`). */
  tenant: string | null;
  customerLane: boolean;
}

function metadataOf(org: { metadata: unknown }): Record<string, unknown> {
  const m = org.metadata;
  return m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : {};
}

/** The client that keeps this organisation as an app org, if one does. */
function appOwner(org: { metadata: unknown }): string | null {
  const app = metadataOf(org).app;
  const owner = app && typeof app === 'object' ? (app as { owner?: unknown }).owner : undefined;
  return typeof owner === 'string' && owner ? owner : null;
}

const isCustomer = (m: { role: string }) => m.role === CUSTOMER_ROLE;

function rank(m: TokenMembership, client: TokenClient): number {
  if (m.organization.companyId.startsWith(`${client.clientId}:`)) return 0;
  if (metadataOf(m.organization).personal === true) return 1;
  return 2;
}

export function chooseTokenMembership<M extends TokenMembership>(
  memberships: readonly M[],
  client: TokenClient,
): M | null {
  if (client.tenant) {
    const own = memberships.find((m) => m.organization.companyId === client.tenant);
    if (own && (!isCustomer(own) || client.customerLane)) return own;
  }
  const staff = memberships.filter((m) => {
    if (isCustomer(m)) return false;
    const owner = appOwner(m.organization);
    return owner === null || owner === client.clientId;
  });
  staff.sort(
    (a, b) =>
      rank(a, client) - rank(b, client) ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
  return staff[0] ?? null;
}
