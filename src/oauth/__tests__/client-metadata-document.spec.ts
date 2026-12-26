import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { UnauthorizedException } from '@nestjs/common';
import {
  ClientMetadataDocuments,
  isDeniedHost,
  isMetadataDocumentClientId,
  MetadataDocumentError,
  rowFromDocument,
} from '../client-metadata-document';
import { metadataDocumentPolicy } from '../client-metadata-policy';
import { ConsentService } from '../consent.service';
import { isSelfRegisteredClientId, permittedScopes } from '../oauth-scopes.registry';
import { absoluteLifetimeSeconds } from '../refresh-lifetime';
import { carriesOperatorClaims, mayHoldOperatorScopes } from '../operator-client';
import { mustNameResource } from '../resource-registry';
import { SETTINGS_REGISTRY } from '../../common/settings/settings.registry';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { OAuthClientRegistryService } from '../oauth-client-registry.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { Resolve } from '../../common/safe-fetch';

/**
 * Client ID Metadata Documents: anyone can name any URL as a client_id, so
 * what the document may claim is bounded like open DCR (public, PKCE, never
 * first-party, the DCR scopes) and the URL is fetched only through safeFetch.
 */

const dns = (table: Record<string, string>): Resolve => (hostname) =>
  table[hostname]
    ? Promise.resolve([{ address: table[hostname], family: 4 } as LookupAddress])
    : Promise.reject(new Error(`ENOTFOUND ${hostname}`));

/** Prisma's oAuthClient, in memory. */
function fakePrisma() {
  const rows = new Map<string, Record<string, unknown>>();
  const used = new Set<string>();
  const oAuthClient = {
    findUnique: jest.fn(({ where }) => Promise.resolve(rows.get(where.clientId) ?? null)),
    // `OR` is the "has anybody approved it" question (ClientMetadataDocuments.inUse).
    findFirst: jest.fn(({ where }) => Promise.resolve((where.OR && !used.has(where.clientId) ? null : rows.get(where.clientId)) ?? null)),
    create: jest.fn(({ data }) => {
      rows.set(data.clientId, { ...data });
      return Promise.resolve(rows.get(data.clientId));
    }),
    update: jest.fn(({ where, data }) => {
      rows.set(where.clientId, { ...rows.get(where.clientId), ...data });
      return Promise.resolve(rows.get(where.clientId));
    }),
  };
  // Nothing first-party in the table, no document client made today, unless a test says so.
  Object.assign(oAuthClient, {
    findMany: jest.fn(() => Promise.resolve([] as Array<{ clientId: string; name: string }>)),
    count: jest.fn(() => Promise.resolve(0)),
  });
  return {
    prisma: { oAuthClient } as unknown as PrismaService,
    rows,
    used,
    oAuthClient: oAuthClient as typeof oAuthClient & { findMany: jest.Mock; count: jest.Mock },
  };
}

describe('which client_ids name a metadata document', () => {
  it.each([
    ['https://app.example.com/oauth/client.json', true],
    ['https://app.example.com/', false],
    ['http://app.example.com/client.json', false],
    ['https://user:pw@app.example.com/c.json', false],
    ['https://app.example.com/c.json#x', false],
    ['dcr_0123', false],
    ['smart-chat', false],
    // draft §3: no dot segments; any other spelling of the URL than its normal form.
    ['https://app.example.com/a/../client.json', false],
    ['https://app.example.com/./client.json', false],
    ['https://APP.example.com/client.json', false],
    ['https://app.example.com:8443/client.json', true],
  ])('%s → %s', (id, expected) => {
    expect(isMetadataDocumentClientId(id)).toBe(expected);
  });
});

describe('what a document may claim', () => {
  const id = 'https://app.example.com/client.json';
  const good = { client_id: id, client_name: 'Example', redirect_uris: ['https://app.example.com/cb'] };

  it('becomes a public, never first-party client with the DCR scopes only', () => {
    const row = rowFromDocument(id, { ...good, scope: 'openid break3:read brain:admin', grant_types: ['authorization_code', 'client_credentials'] });
    expect(row).toMatchObject({ isPublic: true, tokenEndpointAuthMethod: 'none', firstParty: false });
    expect(row.allowedScopes).toEqual(['openid', 'break3:read']);
    expect(row.allowedGrants).toEqual(['authorization_code']);
  });

  it('refuses a document that names another client_id', () => {
    expect(() => rowFromDocument(id, { ...good, client_id: 'https://evil.example/client.json' })).toThrow(MetadataDocumentError);
  });

  it('refuses a client that would authenticate with a secret', () => {
    expect(() => rowFromDocument(id, { ...good, token_endpoint_auth_method: 'client_secret_post' })).toThrow(/shared secret/);
  });

  it('marks the row as made from a document: the mark, not the shape of the row, says so later', () => {
    expect(rowFromDocument(id, good)).toMatchObject({ metadataDocument: true });
  });

  it.each([[[]], [['javascript:alert(1)']], [['http://app.example.com/cb']], [['https://app.example.com/cb#frag']]])(
    'refuses redirect_uris %j',
    (redirect_uris) => {
      expect(() => rowFromDocument(id, { ...good, redirect_uris })).toThrow(/redirect_uris/);
    },
  );

  it('requires client_name (MCP 2026-07-28: client_id, client_name, redirect_uris)', () => {
    expect(() => rowFromDocument(id, { client_id: id, redirect_uris: good.redirect_uris })).toThrow(/client_name is required/);
    expect(() => rowFromDocument(id, { ...good, client_name: '   ' })).toThrow(/client_name is required/);
  });

  it('refuses a document that carries a client secret (draft §4.1)', () => {
    expect(() => rowFromDocument(id, { ...good, client_secret: 's' })).toThrow(/client_secret/);
    expect(() => rowFromDocument(id, { ...good, client_secret_expires_at: 0 })).toThrow(/client_secret/);
  });

  it('allows a loopback redirect for native apps', () => {
    expect(rowFromDocument(id, { ...good, redirect_uris: ['http://127.0.0.1:8123/cb'] }).redirectUris).toEqual(['http://127.0.0.1:8123/cb']);
  });
});

describe('fetching the document', () => {
  let server: http.Server;
  let port: number;
  let hits: number;
  let body: unknown;

  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      hits++;
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'max-age=600');
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  beforeEach(() => {
    hits = 0;
  });

  // Plain http and an allowed private name only because the stand-in host is local.
  const local = () => ({ requireHttps: false, ports: [port], allowPrivateHosts: ['client.test'], resolve: dns({ 'client.test': '127.0.0.1' }) });
  /** Any host is read (`open`), so these tests are about the document and not about the list. */
  const open = (env: Record<string, string> = {}) => metadataDocumentPolicy(fakeSettings({ CLIENT_ID_METADATA_DOCUMENT_MODE: 'open', ...env }));
  const documents = (prisma: PrismaService, fetchOptions: object = local(), env: Record<string, string> = {}) =>
    new ClientMetadataDocuments(prisma, open(env), { fetchOptions });

  it('reads the document once, and keeps no row until the client is approved', async () => {
    const id = `http://client.test:${port}/client.json`;
    body = { client_id: id, client_name: 'Local', redirect_uris: ['https://client.test/cb'] };
    const { prisma, rows } = fakePrisma();
    const docs = documents(prisma);
    await expect(docs.resolve(id)).resolves.toMatchObject({ name: 'Local', isPublic: true });
    await docs.resolve(id);
    expect(hits).toBe(1);
    expect(rows.size).toBe(0);

    await expect(docs.persist(id)).resolves.toBe(true);
    expect(rows.get(id)).toMatchObject({ name: 'Local', isPublic: true, firstParty: false });
    await expect(docs.persist(id)).resolves.toBe(false);
    expect(hits).toBe(1);
  });

  it('never reaches a private address', async () => {
    const { prisma } = fakePrisma();
    const docs = documents(prisma, { ports: [443, port], resolve: dns({ 'client.test': '127.0.0.1' }) });
    await expect(docs.resolve(`https://client.test:${port}/client.json`)).rejects.toThrow(MetadataDocumentError);
    await expect(docs.resolve('https://169.254.169.254/latest/meta-data/')).rejects.toThrow(MetadataDocumentError);
    expect(hits).toBe(0);
  });

  it('turns a bad document into "Invalid client" at validateClient', async () => {
    const { prisma } = fakePrisma();
    const registry = new OAuthClientRegistryService(
      prisma,
      { ports: [443], resolve: dns({ 'app.example.com': '127.0.0.1' }) },
      fakeSettings({ CLIENT_ID_METADATA_DOCUMENT_MODE: 'open' }),
    );
    await expect(registry.validateClient('https://app.example.com/client.json')).rejects.toThrow(UnauthorizedException);
  });
  describe('the runtime switches', () => {
    const id = () => `http://client.test:${port}/client.json`;
    const doc = (over: Record<string, unknown> = {}) => ({
      client_id: id(),
      client_name: 'Local',
      redirect_uris: ['https://client.test/cb'],
      ...over,
    });
    const docsWith = (env: Record<string, string>, prisma: PrismaService) =>
      new ClientMetadataDocuments(prisma, metadataDocumentPolicy(fakeSettings(env)), { fetchOptions: local() });

    it('the settings are in the admin registry: enabled is a flag on by default, the deny-list a csv', () => {
      const def = (key: string) => SETTINGS_REGISTRY.find((d) => d.key === key);
      expect(def('CLIENT_ID_METADATA_DOCUMENTS_ENABLED')).toMatchObject({ type: 'flag', default: 'true' });
      expect(def('CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS')).toMatchObject({ type: 'csv' });
    });

    it('off: no document is fetched, and a client read a moment ago is refused as well', async () => {
      body = doc();
      const { prisma } = fakePrisma();
      const env: Record<string, string> = { CLIENT_ID_METADATA_DOCUMENT_MODE: 'open' };
      const docs = docsWith(env, prisma);
      await docs.resolve(id());
      env.CLIENT_ID_METADATA_DOCUMENTS_ENABLED = 'false';
      await expect(docs.resolve(id())).rejects.toThrow(MetadataDocumentError);
      expect(hits).toBe(1);
    });

    it('a denied host, and any subdomain of it, is refused before any fetch, cached or not', async () => {
      body = doc();
      const { prisma, rows } = fakePrisma();
      const env: Record<string, string> = { CLIENT_ID_METADATA_DOCUMENT_MODE: 'open' };
      const docs = docsWith(env, prisma);
      await docs.resolve(id());
      await docs.persist(id());
      env.CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS = 'other.example, CLIENT.test';
      await expect(docs.resolve(id())).rejects.toThrow(/host is not accepted/);
      expect(hits).toBe(1);

      const fresh = docsWith(
        { CLIENT_ID_METADATA_DOCUMENT_MODE: 'open', CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS: 'test' },
        fakePrisma().prisma,
      );
      await expect(fresh.resolve(id())).rejects.toThrow(/host is not accepted/);
      expect(hits).toBe(1);
      expect(rows.size).toBe(1);
    });

    it('the deny-list wins over the allow-list', async () => {
      body = doc();
      const docs = docsWith(
        { CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS: 'client.test', CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS: 'client.test' },
        fakePrisma().prisma,
      );
      await expect(docs.resolve(id())).rejects.toMatchObject({ reason: 'host_denied' });
      expect(hits).toBe(0);
    });

    it.each([
      ['evil.example', ['evil.example'], true],
      ['a.b.evil.example', ['evil.example'], true],
      ['a.evil.example', ['*.evil.example'], true],
      ['EVIL.example.', ['evil.example'], true],
      ['notevil.example', ['evil.example'], false],
      ['evil.example.org', ['evil.example'], false],
      ['app.example', [''], false],
    ])('isDeniedHost(%s, %j) → %s', (host, denied, expected) => {
      expect(isDeniedHost(host, denied)).toBe(expected);
    });

    it('validateClient answers "Invalid client" for a URL client_id when the switch is off', async () => {
      const { prisma } = fakePrisma();
      const registry = new OAuthClientRegistryService(
        prisma,
        local(),
        fakeSettings({ CLIENT_ID_METADATA_DOCUMENTS_ENABLED: 'false' }),
      );
      const refused = registry.validateClient('https://app.example.com/client.json');
      await expect(refused).rejects.toThrow(UnauthorizedException);
      await expect(refused).rejects.toThrow(/not accepted here/);
      expect(hits).toBe(0);
    });
  });

  describe('what is kept, and what is not', () => {
    const id = () => `http://client.test:${port}/client.json`;

    it('an invalid document leaves no row, and is not read again on every request: only after a minute', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      try {
        body = { client_id: 'https://evil.example/client.json', client_name: 'X', redirect_uris: ['https://client.test/cb'] };
        const { prisma, rows } = fakePrisma();
        const docs = documents(prisma);
        await expect(docs.resolve(id())).rejects.toThrow(/does not match its URL/);
        expect(rows.size).toBe(0);
        body = { client_id: id(), client_name: 'Fixed', redirect_uris: ['https://client.test/cb'] };
        // The same refusal, from memory: nothing leaves this server.
        await expect(docs.resolve(id())).rejects.toThrow(/does not match its URL/);
        await expect(docs.resolve(id())).rejects.toThrow(/does not match its URL/);
        expect(hits).toBe(1);
        jest.advanceTimersByTime(61_000);
        await expect(docs.resolve(id())).resolves.toMatchObject({ name: 'Fixed' });
        expect(hits).toBe(2);
        expect(rows.size).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it('a name that reads as one of the deployment’s own applications is refused, as open registration does', async () => {
      body = { client_id: id(), client_name: 'INITE Billing', redirect_uris: ['https://client.test/cb'] };
      const { prisma, rows } = fakePrisma();
      await expect(documents(prisma).resolve(id())).rejects.toThrow(/resembles/);
      expect(rows.size).toBe(0);
    });

    it('a client registered another way under a URL-shaped id is left as it is: no fetch, no overwrite', async () => {
      body = { client_id: id(), client_name: 'Local', redirect_uris: ['https://client.test/cb'] };
      const { prisma, rows } = fakePrisma();
      const provisioned = { clientId: id(), name: 'Provisioned', isPublic: false, tokenEndpointAuthMethod: 'client_secret_post', firstParty: true };
      rows.set(id(), { ...provisioned });
      await expect(documents(prisma).resolve(id())).resolves.toBeNull();
      expect(hits).toBe(0);
      expect(rows.get(id())).toEqual(provisioned);
    });

    it('new document clients are bounded per day where the row is written; a known one is still refreshed', async () => {
      body = { client_id: id(), client_name: 'Local', redirect_uris: ['https://client.test/cb'] };
      const { prisma, rows, oAuthClient } = fakePrisma();
      oAuthClient.count.mockResolvedValue(3);
      const docs = documents(prisma, local(), { DCR_DAILY_CAP: '3' });
      await expect(docs.persist(id())).rejects.toThrow(/too many new clients/);
      expect(rows.size).toBe(0);
      rows.set(id(), { clientId: id(), name: 'Old', isPublic: true, tokenEndpointAuthMethod: 'none', metadataDocument: true });
      const other = documents(prisma, local(), { DCR_DAILY_CAP: '3' });
      await other.resolve(id());
      expect(rows.get(id())).toMatchObject({ name: 'Local' });
    });

    it('a redirect is not followed and an oversized document is cut', async () => {
      const big = http.createServer((req, res) => {
        if (req.url === '/redirect.json') {
          res.writeHead(302, { location: '/client.json' });
          res.end();
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ pad: 'x'.repeat(64 * 1024) }));
      });
      await new Promise<void>((r) => big.listen(0, '127.0.0.1', r));
      const bigPort = (big.address() as AddressInfo).port;
      const opts = { requireHttps: false, ports: [bigPort], allowPrivateHosts: ['client.test'], resolve: dns({ 'client.test': '127.0.0.1' }) };
      const { prisma, rows } = fakePrisma();
      const docs = documents(prisma, opts);
      try {
        await expect(docs.resolve(`http://client.test:${bigPort}/redirect.json`)).rejects.toThrow(MetadataDocumentError);
        await expect(docs.resolve(`http://client.test:${bigPort}/client.json`)).rejects.toThrow(MetadataDocumentError);
        expect(rows.size).toBe(0);
      } finally {
        big.closeAllConnections();
        await new Promise<void>((r) => big.close(() => r()));
      }
    });
  });
});

describe('a metadata-document client is a self-registered client, whatever its row says', () => {
  const id = 'https://app.example.com/client.json';
  // A row someone marked by hand: none of the marks is honoured.
  const marked = {
    clientId: id,
    firstParty: true,
    isPublic: false,
    operatorClaims: true,
    machineOperator: true,
    allowedScopes: ['openid', 'brain:admin', 'admin', 'telegram'],
    allowedGrants: ['authorization_code'],
  };

  it('is told apart by its client_id alone', () => {
    expect(isSelfRegisteredClientId(id)).toBe(true);
    expect(isSelfRegisteredClientId('dcr_0123')).toBe(true);
    expect(isSelfRegisteredClientId('inite-cli')).toBe(false);
  });

  it('the scope ceiling is the one open registration has', () => {
    expect(permittedScopes(marked, 'openid brain:read brain:write brain:admin admin telegram offline_access')).toEqual(
      permittedScopes({ ...marked, clientId: 'dcr_0123' }, 'openid brain:read brain:write brain:admin admin telegram offline_access'),
    );
    expect(permittedScopes(marked, 'brain:admin admin')).toEqual([]);
  });

  it('is never first-party: consent is asked, the third-party refresh ceiling applies, no operator power', () => {
    expect(ConsentService.isFirstParty(marked)).toBe(false);
    expect(absoluteLifetimeSeconds(undefined, marked)).toBe(30 * 86400);
    expect(mayHoldOperatorScopes(marked)).toBe(false);
    expect(carriesOperatorClaims(marked)).toBe(false);
    expect(mustNameResource(marked)).toBe(true);
  });

  it('consent is required until the person has approved every scope asked', async () => {
    const consents: Record<string, string[]> = {};
    const consent = new ConsentService({
      oAuthClient: { findUnique: async () => ({ ...marked }) },
      oAuthConsent: { findUnique: async () => (consents[id] ? { scopes: consents[id] } : null) },
      membership: { count: async () => 1, findFirst: async () => ({ id: 'm' }), findMany: async () => [{ id: 'm' }] },
      user: { findUnique: async () => ({ id: 'u1', emailVerified: true }) },
    } as unknown as PrismaService);
    const ask = (scope: string) => consent.isRequired({ userId: 'u1', clientId: id, scope });
    await expect(ask('openid profile')).resolves.toBe(true);
    consents[id] = ['openid', 'profile'];
    await expect(ask('openid profile')).resolves.toBe(false);
    await expect(ask('openid profile brain:read')).resolves.toBe(true);
  });
});
