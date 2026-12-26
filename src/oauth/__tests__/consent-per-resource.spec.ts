import { ConsentService } from '../consent.service';

/**
 * A remembered approval is for the resource the request named (RFC 8707;
 * draft-ietf-oauth-client-id-metadata-document §10.12): a yes for one
 * resource does not answer a request for another, for any client.
 */
const BRAIN = 'https://brain.inite.ai/mcp';
const BILLING = 'https://billing.inite.ai/mcp';
const CLIENT = { clientId: 'partner-app', firstParty: false, isPublic: false, tokenEndpointAuthMethod: 'client_secret_post' };

type Consent = { id: string; userId: string; clientId: string; scopes: string[]; createdAt: Date; updatedAt: Date };
type ResourceRow = { consentId: string; resourceUri: string; scopes: string[] };

/** The two consent tables, in memory, with the cascade of the real foreign key. */
function store(client: Record<string, unknown> = CLIENT) {
  const consents: Consent[] = [];
  const resources: ResourceRow[] = [];
  const find = (w: { userId_clientId: { userId: string; clientId: string } }) =>
    consents.find((c) => c.userId === w.userId_clientId.userId && c.clientId === w.userId_clientId.clientId);
  const shaped = (c: Consent | undefined, select?: { resources?: { where?: { resourceUri: string } } }) =>
    c && {
      ...c,
      client: { ...client, name: 'Partner', logoUrl: null },
      resources: resources.filter(
        (r) => r.consentId === c.id && (!select?.resources?.where || r.resourceUri === select.resources.where.resourceUri),
      ),
    };
  const prisma = {
    user: { findUnique: jest.fn(async () => ({ id: 'u1', emailVerified: true, enabled: true })) },
    oAuthClient: { findUnique: jest.fn(async () => client) },
    oAuthConsent: {
      findUnique: jest.fn(async ({ where, select }) => shaped(find(where), select) ?? null),
      findMany: jest.fn(async ({ where }) => consents.filter((c) => c.userId === where.userId).map((c) => shaped(c))),
      upsert: jest.fn(async ({ where, create, update }) => {
        const existing = find(where);
        if (existing) return Object.assign(existing, update);
        const row = { id: `consent-${consents.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...create };
        consents.push(row);
        return row;
      }),
      deleteMany: jest.fn(({ where }) => {
        for (const c of consents.filter((x) => x.userId === where.userId && x.clientId === where.clientId)) {
          consents.splice(consents.indexOf(c), 1);
          // ON DELETE CASCADE.
          for (const r of resources.filter((x) => x.consentId === c.id)) resources.splice(resources.indexOf(r), 1);
        }
        return { count: 1 };
      }),
    },
    oAuthConsentResource: {
      findUnique: jest.fn(async ({ where }) => {
        const k = where.consentId_resourceUri;
        return resources.find((r) => r.consentId === k.consentId && r.resourceUri === k.resourceUri) ?? null;
      }),
      upsert: jest.fn(async ({ where, create, update }) => {
        const k = where.consentId_resourceUri;
        const existing = resources.find((r) => r.consentId === k.consentId && r.resourceUri === k.resourceUri);
        if (existing) return Object.assign(existing, update);
        resources.push({ ...create });
        return create;
      }),
    },
    refreshToken: { updateMany: jest.fn(() => ({ count: 0 })) },
    $transaction: jest.fn(async (ops: unknown[]) => Promise.all(ops)),
  };
  return { consent: new ConsentService(prisma as never), consents, resources, prisma };
}

const ask = (scope: string, resource?: string) => ({ userId: 'u1', clientId: CLIENT.clientId, scope, resource });
const USER = '6f1c1f0e-2d0b-4f6e-9a55-0b8f0f2f6f11';

describe('a remembered consent is for one resource', () => {
  it('an approval for one resource does not answer a request for another', async () => {
    const { consent } = store();
    await consent.record(ask('openid brain:read', BRAIN));
    await expect(consent.isRequired(ask('openid brain:read', BRAIN))).resolves.toBe(false);
    // The same scopes, another resource: asked, about all of them.
    await expect(consent.pending(ask('openid brain:read', BILLING))).resolves.toEqual({
      required: true,
      newScopes: ['openid', 'brain:read'],
      approvedScopes: [],
    });
    await expect(consent.isRequired(ask('openid', BILLING))).resolves.toBe(true);
  });

  it('nor a request that names no resource; and an approval without a resource answers none that names one', async () => {
    const { consent } = store();
    await consent.record(ask('openid profile', BRAIN));
    await expect(consent.isRequired(ask('openid profile'))).resolves.toBe(true);

    const other = store();
    await other.consent.record(ask('openid profile'));
    await expect(other.consent.isRequired(ask('openid profile'))).resolves.toBe(false);
    await expect(other.consent.isRequired(ask('openid profile', BRAIN))).resolves.toBe(true);
  });

  it('a request without a resource is remembered and answered as before', async () => {
    const { consent, consents, resources } = store();
    await consent.record(ask('openid'));
    await consent.record(ask('email'));
    expect(consents).toEqual([expect.objectContaining({ scopes: ['openid', 'email'] })]);
    expect(resources).toHaveLength(0);
    await expect(consent.pending(ask('openid email profile'))).resolves.toEqual({
      required: true,
      newScopes: ['profile'],
      approvedScopes: ['openid', 'email'],
    });
  });

  it('asking the same resource for more asks only about the new scopes of that resource', async () => {
    const { consent } = store();
    await consent.record(ask('openid brain:read', BRAIN));
    await consent.record(ask('openid billing:read', BILLING));
    await expect(consent.pending(ask('openid brain:read brain:write', BRAIN))).resolves.toEqual({
      required: true,
      newScopes: ['brain:write'],
      approvedScopes: ['openid', 'brain:read'],
    });
    // What was approved for billing is not approved for brain.
    await expect(consent.pending(ask('openid billing:read', BRAIN))).resolves.toMatchObject({
      required: true,
      newScopes: ['billing:read'],
    });
    await consent.record(ask('brain:write', BRAIN));
    await expect(consent.isRequired(ask('openid brain:read brain:write', BRAIN))).resolves.toBe(false);
  });

  it('an approval for a resource is kept under that resource only: the previous release, which reads the client row, asks again rather than assume', async () => {
    const { consent, consents, resources } = store();
    await consent.record(ask('openid brain:read', BRAIN));
    expect(consents).toEqual([expect.objectContaining({ clientId: CLIENT.clientId, scopes: [] })]);
    expect(resources).toEqual([{ consentId: consents[0]!.id, resourceUri: BRAIN, scopes: ['openid', 'brain:read'] }]);
  });

  it('a consent row from before this release answers no request that names a resource: the person is asked once', async () => {
    const { consent, consents } = store();
    consents.push({ id: 'old', userId: 'u1', clientId: CLIENT.clientId, scopes: ['openid', 'brain:read'], createdAt: new Date(0), updatedAt: new Date(0) });
    await expect(consent.isRequired(ask('openid brain:read', BRAIN))).resolves.toBe(true);
    await expect(consent.isRequired(ask('openid brain:read'))).resolves.toBe(false);
    await consent.record(ask('openid brain:read', BRAIN));
    await expect(consent.isRequired(ask('openid brain:read', BRAIN))).resolves.toBe(false);
    // What the row held for requests without a resource is untouched.
    expect(consents[0]!.scopes).toEqual(['openid', 'brain:read']);
  });

  it('the rule is for every client: a self-registered one, a partner, and a public first-party one', async () => {
    for (const client of [
      { ...CLIENT, clientId: 'https://tools.example/client.json', isPublic: true, tokenEndpointAuthMethod: 'none' },
      { ...CLIENT, clientId: 'dcr_0123' },
      { ...CLIENT, clientId: 'inite-cli', firstParty: true, isPublic: true, tokenEndpointAuthMethod: 'none' },
    ]) {
      const { consent } = store(client);
      const q = (resource: string) => ({ userId: 'u1', clientId: client.clientId, scope: 'openid brain:read', resource });
      await consent.record(q(BRAIN));
      await expect(consent.isRequired(q(BRAIN))).resolves.toBe(false);
      await expect(consent.isRequired(q(BILLING))).resolves.toBe(true);
    }
  });

  it('the deployment’s own confidential applications are still not asked, whatever the resource', async () => {
    const { consent } = store({ ...CLIENT, firstParty: true });
    await expect(consent.isRequired(ask('openid brain:read', BRAIN))).resolves.toBe(false);
  });

  it('the list of connected applications shows each resource with what was approved for it', async () => {
    const { consent } = store();
    await consent.record({ ...ask('openid'), userId: USER });
    await consent.record({ ...ask('openid brain:read', BRAIN), userId: USER });
    await consent.record({ ...ask('billing:read', BILLING), userId: USER });
    await expect(consent.list(USER)).resolves.toEqual([
      expect.objectContaining({
        clientId: CLIENT.clientId,
        scopes: ['openid', 'brain:read', 'billing:read'],
        resources: [
          { resource: BRAIN, scopes: ['openid', 'brain:read'] },
          { resource: BILLING, scopes: ['billing:read'] },
        ],
      }),
    ]);
  });

  it('disconnecting the application forgets every resource of it', async () => {
    const { consent, consents, resources } = store();
    await consent.record({ ...ask('openid brain:read', BRAIN), userId: USER });
    await consent.record({ ...ask('openid', BILLING), userId: USER });
    await consent.revoke(USER, CLIENT.clientId);
    expect(consents).toHaveLength(0);
    expect(resources).toHaveLength(0);
    await expect(consent.isRequired({ ...ask('openid brain:read', BRAIN), userId: USER })).resolves.toBe(true);
  });
});
