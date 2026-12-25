/**
 * Which stored OAuth clients nobody ever used, for scripts/clients-prune.ts.
 *
 * A client that named itself by URL (a Client ID Metadata Document) used to
 * get a row the first time anyone named it, approved or not. Such rows open
 * nothing, and they are what this lists: unmanaged clients with no consent,
 * no token, no code, no agent and no successful event. A client that has any
 * of those is never removed, whatever else is true of it.
 */

/** Just enough of Prisma to read and remove, so a test can stand in for it. */
export interface PruneStore {
  oAuthClient: {
    findMany(args: object): Promise<StoredClient[]>;
    deleteMany(args: object): Promise<{ count: number }>;
  };
  oAuthConsent: Counter;
  refreshToken: Counter;
  authorizationCode: Counter;
  agent: Counter;
  deviceAuthorization: Counter;
  securityEvent: Counter;
  oAuthAuditLog: Counter;
}
interface Counter {
  count(args: object): Promise<number>;
}

export interface StoredClient {
  clientId: string;
  name: string;
  createdAt: Date;
  firstParty: boolean;
  machineOperator: boolean;
  operatorClaims: boolean;
  customerLane: boolean;
  companyId: string | null;
  isPublic: boolean;
  tokenEndpointAuthMethod: string;
}

/** What a client has been used for. Any number above zero keeps it. */
export interface ClientUse {
  consents: number;
  refreshTokens: number;
  authorizationCodes: number;
  agents: number;
  deviceAuthorizations: number;
  /** Security events and audit rows that name it and record something that succeeded. */
  events: number;
}

export interface PruneEntry {
  client: StoredClient;
  use: ClientUse;
  /** Why it is kept; empty when it may be removed. */
  kept: string[];
}

const URL_CLIENT = [
  { clientId: { startsWith: 'https://' } },
  { clientId: { startsWith: 'http://' } },
];

const SELECT = {
  clientId: true,
  name: true,
  createdAt: true,
  firstParty: true,
  machineOperator: true,
  operatorClaims: true,
  customerLane: true,
  companyId: true,
  isPublic: true,
  tokenEndpointAuthMethod: true,
} as const;

/** The reasons a client is kept: it is managed, it has a privilege, or it was used. */
export function keptBecause(
  client: StoredClient,
  use: ClientUse,
  managed: ReadonlySet<string>,
): string[] {
  const why: string[] = [];
  if (managed.has(client.clientId)) why.push('managed by a manifest in clients/');
  if (client.firstParty) why.push('first-party');
  if (client.machineOperator || client.operatorClaims) why.push('holds operator power');
  if (client.customerLane || client.companyId) why.push('bound to a company');
  if (!client.isPublic || client.tokenEndpointAuthMethod !== 'none') why.push('has a credential');
  for (const [what, n] of Object.entries(use)) if (n > 0) why.push(`${n} ${what}`);
  return why;
}

async function useOf(db: PruneStore, clientId: string): Promise<ClientUse> {
  const where = { where: { clientId } };
  const [
    consents,
    refreshTokens,
    authorizationCodes,
    agents,
    deviceAuthorizations,
    events,
    audited,
  ] = await Promise.all([
    db.oAuthConsent.count(where),
    db.refreshToken.count(where),
    db.authorizationCode.count(where),
    db.agent.count(where),
    db.deviceAuthorization.count(where),
    db.securityEvent.count({
      where: { outcome: 'success', OR: [{ clientId }, { actorClientId: clientId }] },
    }),
    db.oAuthAuditLog.count({ where: { clientId, success: true } }),
  ]);
  return {
    consents,
    refreshTokens,
    authorizationCodes,
    agents,
    deviceAuthorizations,
    events: events + audited,
  };
}

/**
 * Every client that names itself by URL, and every client whose id starts
 * with one of `prefixes`, each with what it was used for and why it is kept.
 */
export async function prunePlan(
  db: PruneStore,
  options: { managed: ReadonlySet<string>; prefixes?: readonly string[] },
): Promise<PruneEntry[]> {
  const named = (options.prefixes ?? [])
    .filter(Boolean)
    .map((prefix) => ({ clientId: { startsWith: prefix } }));
  const clients = await db.oAuthClient.findMany({
    where: { OR: [...URL_CLIENT, ...named] },
    select: SELECT,
    orderBy: { createdAt: 'asc' },
  });
  const plan: PruneEntry[] = [];
  for (const client of clients) {
    const use = await useOf(db, client.clientId);
    plan.push({ client, use, kept: keptBecause(client, use, options.managed) });
  }
  return plan;
}

/**
 * Remove one client, if it is still unused at the moment of the delete: the
 * condition is part of the statement, so a consent or a token that arrived
 * since the plan was read keeps the row (and the cascade never runs over one).
 */
export async function removeUnused(db: PruneStore, clientId: string): Promise<boolean> {
  const none = { none: {} };
  const { count } = await db.oAuthClient.deleteMany({
    where: {
      clientId,
      firstParty: false,
      machineOperator: false,
      operatorClaims: false,
      isPublic: true,
      tokenEndpointAuthMethod: 'none',
      consents: none,
      refreshTokens: none,
      authorizationCodes: none,
      agents: none,
    },
  });
  return count === 1;
}

/** One line per client: what a run prints. No secret is read, so none can be printed. */
export function describeEntry(entry: PruneEntry): string {
  const { client, kept } = entry;
  const verdict = kept.length ? `keep   (${kept.join('; ')})` : 'remove (never used)';
  return `${verdict}  ${client.clientId}  "${client.name}"  created ${client.createdAt.toISOString().slice(0, 10)}`;
}
