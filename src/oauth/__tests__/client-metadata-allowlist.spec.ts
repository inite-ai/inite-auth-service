import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { UnauthorizedException } from '@nestjs/common';
import { SETTINGS_REGISTRY } from '../../common/settings/settings.registry';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import type { Resolve } from '../../common/safe-fetch';
import type { PrismaService } from '../../prisma/prisma.service';
import { connectSecurityEventSinks, resetSecurityEventSinks } from '../../security-events/emit';
import { AuthorizationDetailsService } from '../authorization-details.service';
import { DEFAULT_ALLOWED_HOSTS, isAllowedHost } from '../client-metadata-hosts';
import {
  metadataDocumentMode,
  metadataDocumentPolicy,
  metadataDocumentsEnabled,
} from '../client-metadata-policy';
import { ConsentService } from '../consent.service';
import { OAuthClientRegistryService } from '../oauth-client-registry.service';
import { OAuthService } from '../oauth.service';

/**
 * Which hosts may name a client. By default only the listed ones: a URL on
 * any other host is refused before anything leaves this server, and nothing
 * is stored for a client nobody has approved.
 */

// The stand-in document hosts are plain http on loopback. That a client_id
// must be an https URL is client-id-url.ts's own rule, with its own tests
// (client-metadata-document.spec.ts); here an http URL counts as one too.
jest.mock('../client-id-url', () => {
  const actual = jest.requireActual<typeof import('../client-id-url')>('../client-id-url');
  return {
    isMetadataDocumentClientId: (id: string | null | undefined) =>
      actual.isMetadataDocumentClientId(id) ||
      (typeof id === 'string' && actual.isMetadataDocumentClientId(id.replace(/^http:/, 'https:'))),
  };
});

/** The tables a client touches, in memory. */
function fakePrisma() {
  const rows = new Map<string, Record<string, unknown>>();
  const used = new Set<string>();
  const codes: Array<Record<string, unknown>> = [];
  const oAuthClient = {
    findUnique: jest.fn(({ where }) => Promise.resolve(rows.get(where.clientId) ?? null)),
    // `OR` is the "has anybody approved it" question; `active` is validateClient's.
    findFirst: jest.fn(({ where }) =>
      Promise.resolve(
        (where.OR && !used.has(where.clientId) ? null : rows.get(where.clientId)) ?? null,
      ),
    ),
    findMany: jest.fn(() => Promise.resolve([])),
    count: jest.fn(() => Promise.resolve(rows.size)),
    create: jest.fn(({ data }) => {
      rows.set(data.clientId, { ...data });
      return Promise.resolve(rows.get(data.clientId));
    }),
    update: jest.fn(({ where, data }) => {
      rows.set(where.clientId, { ...rows.get(where.clientId), ...data });
      return Promise.resolve(rows.get(where.clientId));
    }),
  };
  const prisma = {
    oAuthClient,
    oAuthConsent: { findUnique: jest.fn(() => Promise.resolve(null)) },
    user: { findUnique: jest.fn(() => Promise.resolve({ id: 'u1', emailVerified: true })) },
    authorizationCode: {
      create: jest.fn(({ data }) => {
        // The foreign key of the real table: a code names a client that exists.
        if (!rows.has(data.clientId))
          return Promise.reject(new Error('authorization_codes_clientId_fkey'));
        codes.push(data);
        return Promise.resolve(data);
      }),
    },
  };
  return { prisma: prisma as unknown as PrismaService, rows, used, codes, oAuthClient };
}

describe('the allow-list of client hosts', () => {
  it.each([
    ['claude.ai', ['claude.ai'], true],
    ['CLAUDE.ai.', [' Claude.AI '], true],
    ['evil.claude.ai', ['claude.ai'], false],
    ['claude.ai.evil.example', ['claude.ai'], false],
    ['notclaude.ai', ['claude.ai'], false],
    ['app.example.com', ['*.example.com'], true],
    ['a.b.example.com', ['*.example.com'], true],
    ['example.com', ['*.example.com'], false],
    ['badexample.com', ['*.example.com'], false],
    ['example.com', ['*'], false],
    ['example.com', ['*.com'], false],
    ['example.com', ['*.'], false],
    ['a.example.com', ['*.*.com'], false],
    ['example.com', [''], false],
    ['', ['']],
  ])('isAllowedHost(%j, %j) → %s', (host, allowed, expected = false) => {
    expect(isAllowedHost(host, allowed)).toBe(expected);
  });

  it('the default is the list, with the hosts the known MCP clients publish on and no others', () => {
    const def = (key: string) => SETTINGS_REGISTRY.find((d) => d.key === key);
    expect(def('CLIENT_ID_METADATA_DOCUMENT_MODE')).toMatchObject({
      type: 'text',
      default: 'allowlist',
      options: ['allowlist', 'open', 'off'],
    });
    expect(def('CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS')).toMatchObject({
      type: 'csv',
      default: DEFAULT_ALLOWED_HOSTS.join(','),
    });
    expect(def('CLIENT_ID_METADATA_FETCH_PROXY_URL')).toMatchObject({ type: 'text', secret: true });
    expect(def('CLIENT_ID_METADATA_FETCH_PROXY_URL')?.default).toBeUndefined();
    expect([...DEFAULT_ALLOWED_HOSTS]).toEqual(['claude.ai', 'chatgpt.com', 'vscode.dev']);

    // With no settings to ask, and with nothing set, the answer is the same.
    for (const settings of [undefined, fakeSettings({})]) {
      const policy = metadataDocumentPolicy(settings);
      expect(policy.mode()).toBe('allowlist');
      expect(policy.allowedHosts()).toEqual(['claude.ai', 'chatgpt.com', 'vscode.dev']);
      expect(policy.proxyUrl()).toBe('');
    }
  });

  it.each([
    [{}, 'allowlist', true],
    [{ CLIENT_ID_METADATA_DOCUMENT_MODE: 'open' }, 'open', true],
    [{ CLIENT_ID_METADATA_DOCUMENT_MODE: 'off' }, 'off', false],
    // A value that is not a mode is the safe default, not `open`.
    [{ CLIENT_ID_METADATA_DOCUMENT_MODE: 'anything' }, 'allowlist', true],
    // The older switch still turns everything off.
    [
      { CLIENT_ID_METADATA_DOCUMENTS_ENABLED: 'false', CLIENT_ID_METADATA_DOCUMENT_MODE: 'open' },
      'off',
      false,
    ],
  ])('%j → mode %s, advertised in discovery: %s', (env, mode, advertised) => {
    expect(metadataDocumentMode(fakeSettings(env))).toBe(mode);
    expect(metadataDocumentsEnabled(fakeSettings(env))).toBe(advertised);
  });

  it('an emptied list is the default list, not "every host" and not "no host"', () => {
    const policy = metadataDocumentPolicy(
      fakeSettings({ CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS: ' , ' }),
    );
    expect(policy.allowedHosts()).toEqual([...DEFAULT_ALLOWED_HOSTS]);
  });
});

describe('a client_id URL, by mode', () => {
  let server: http.Server;
  let port: number;
  let hits: number;
  let events: Array<Record<string, unknown>>;
  const lookups = jest.fn<ReturnType<Resolve>, [string]>((hostname) =>
    Promise.resolve([
      {
        address: hostname.endsWith('.test') ? '127.0.0.1' : '10.0.0.1',
        family: 4,
      } as LookupAddress,
    ]),
  );

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      hits++;
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'max-age=600');
      res.end(
        JSON.stringify({
          client_id:
            req.url === '/wrong.json'
              ? 'https://someone.example/else.json'
              : `http://${req.headers.host}${req.url}`,
          client_name: 'Listed Tool',
          redirect_uris: ['https://listed.test/cb', 'http://127.0.0.1/callback'],
          scope: 'openid profile admin',
        }),
      );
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
    events = [];
    lookups.mockClear();
    connectSecurityEventSinks({ write: (line) => void events.push(JSON.parse(line)) });
  });
  afterEach(() => resetSecurityEventSinks());

  // Plain http and a private address only because the stand-in hosts are local.
  const local = () => ({
    requireHttps: false,
    ports: [port],
    allowPrivateHosts: ['listed.test', 'sub.wild.test', 'other.test'],
    resolve: lookups,
  });
  const registryWith = (env: Record<string, string>, prisma: PrismaService) =>
    new OAuthClientRegistryService(prisma, local(), fakeSettings(env));
  const LISTED = { CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS: 'listed.test, *.wild.test' };
  const listed = () => `http://listed.test:${port}/client.json`;
  const unlisted = () => `http://other.test:${port}/client.json`;
  const refusals = () => events.filter((e) => e.event === 'client.metadata.refused');

  describe('allowlist (the default)', () => {
    it('a host that is not listed is refused before anything is looked up or fetched, and nothing is stored', async () => {
      const { prisma, rows } = fakePrisma();
      const registry = registryWith(LISTED, prisma);
      const refused = registry.validateClient(unlisted());
      await expect(refused).rejects.toThrow(UnauthorizedException);
      await expect(refused).rejects.toThrow(
        'Invalid client: this client_id host is not on the list of client hosts accepted here',
      );
      expect(lookups).not.toHaveBeenCalled();
      expect(hits).toBe(0);
      expect(rows.size).toBe(0);
    });

    it('with nothing configured, a request-catcher URL is refused the same way', async () => {
      const { prisma, rows } = fakePrisma();
      const registry = new OAuthClientRegistryService(prisma, { resolve: lookups });
      await expect(registry.validateClient('https://abc123.catcher.example/probe')).rejects.toThrow(
        /not on the list/,
      );
      expect(lookups).not.toHaveBeenCalled();
      expect(rows.size).toBe(0);
    });

    it('the refusal is a security event that names the host and nothing else of the URL', async () => {
      const { prisma } = fakePrisma();
      const registry = registryWith(LISTED, prisma);
      const probe = `http://other.test:${port}/hook/a1b2c3?session=opaque-value`;
      await expect(registry.validateClient(probe)).rejects.toThrow(UnauthorizedException);
      expect(refusals()).toHaveLength(1);
      expect(refusals()[0]).toMatchObject({
        event: 'client.metadata.refused',
        outcome: 'refused',
        reason: 'host_not_allowed',
        clientId: null,
        details: { host: 'other.test' },
      });
      const line = JSON.stringify(refusals()[0]);
      expect(line).not.toContain('a1b2c3');
      expect(line).not.toContain('opaque-value');
    });

    it('a `*.suffix` entry accepts a subdomain', async () => {
      const { prisma } = fakePrisma();
      const registry = registryWith(LISTED, prisma);
      await expect(
        registry.validateClient(`http://sub.wild.test:${port}/client.json`),
      ).resolves.toMatchObject({ name: 'Listed Tool' });
      expect(hits).toBe(1);
    });

    it('a listed client, end to end: read once, no row until a person approves it, then the row', async () => {
      const { prisma, rows, codes } = fakePrisma();
      const registry = registryWith(LISTED, prisma);
      const oauth = new OAuthService(
        prisma,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        new AuthorizationDetailsService(fakeSettings({})),
        undefined,
        fakeSettings({}),
        registry,
      );

      // /authorize: the client is what its document says.
      const client = await registry.validateClient(listed());
      expect(client).toMatchObject({
        clientId: listed(),
        name: 'Listed Tool',
        isPublic: true,
        tokenEndpointAuthMethod: 'none',
        firstParty: false,
        active: true,
        allowedGrants: ['authorization_code', 'refresh_token'],
        // Only what open registration may ask for: `admin` is not carried.
        allowedScopes: ['openid', 'profile'],
      });
      expect(registry.validateRedirectUri(client, 'https://listed.test/cb')).toBe(true);
      expect(registry.validateRedirectUri(client, 'http://127.0.0.1:53211/callback')).toBe(true);
      expect(registry.validateRedirectUri(client, 'https://elsewhere.test/cb')).toBe(false);
      registry.validateGrantType(client, 'authorization_code');
      await expect(registry.getClientInfo(listed())).resolves.toMatchObject({
        name: 'Listed Tool',
        verified: false,
        logoUrl: null,
      });

      // The consent screen is always asked, and until it is answered nothing is stored.
      const consent = new ConsentService(prisma);
      await expect(
        consent.isRequired({ userId: 'u1', clientId: listed(), scope: 'openid' }),
      ).resolves.toBe(true);
      expect(rows.size).toBe(0);
      expect(hits).toBe(1);
      // It has no secret: presenting one names no client.
      await expect(registry.validateClient(listed(), 'anything')).rejects.toThrow('Invalid client');
      expect(events.filter((e) => e.event === 'client.registered')).toHaveLength(0);

      // The person approves: the first code writes the row it refers to.
      const code = await oauth.createAuthorizationCode({
        userId: 'u1',
        clientId: listed(),
        redirectUri: 'https://listed.test/cb',
        scope: 'openid',
        codeChallenge: 'c',
        codeChallengeMethod: 'S256',
      });
      expect(code).toEqual(expect.any(String));
      expect(codes).toHaveLength(1);
      expect(rows.get(listed())).toMatchObject({
        name: 'Listed Tool',
        isPublic: true,
        firstParty: false,
        active: true,
      });
      expect(rows.get(listed())?.clientSecretHash).toMatch(/^\$2/);
      expect(events.filter((e) => e.event === 'client.registered')).toEqual([
        expect.objectContaining({ clientId: listed(), outcome: 'success' }),
      ]);

      // From here on it is the stored client; the document was read once.
      await expect(registry.validateClient(listed())).resolves.toBe(rows.get(listed()));
      await oauth.createAuthorizationCode({
        userId: 'u1',
        clientId: listed(),
        redirectUri: 'https://listed.test/cb',
        scope: 'openid',
        codeChallenge: 'c',
        codeChallengeMethod: 'S256',
      });
      expect(rows.size).toBe(1);
      expect(events.filter((e) => e.event === 'client.registered')).toHaveLength(1);
      expect(hits).toBe(1);
      expect(refusals()).toHaveLength(0);
    });

    it('no code, and so no row, for a client on a host that is not listed', async () => {
      const { prisma, rows, codes } = fakePrisma();
      const registry = registryWith(LISTED, prisma);
      await expect(registry.keepMetadataDocumentClient(unlisted())).rejects.toThrow(
        UnauthorizedException,
      );
      // Not a document URL at all: nothing to keep, nothing thrown.
      await expect(registry.keepMetadataDocumentClient('dcr_abc')).resolves.toBeUndefined();
      expect(rows.size).toBe(0);
      expect(codes).toHaveLength(0);
      expect(hits).toBe(0);
    });

    describe('a client on an unlisted host that already has a row', () => {
      const stored = () => ({
        clientId: unlisted(),
        name: 'Stored Before',
        isPublic: true,
        tokenEndpointAuthMethod: 'none',
        metadataDocument: true,
        active: true,
        redirectUris: ['https://other.test/cb'],
      });

      it('keeps working from its row when people approved it, and its document is not read', async () => {
        const { prisma, rows, used, oAuthClient } = fakePrisma();
        rows.set(unlisted(), stored());
        used.add(unlisted());
        const registry = registryWith(LISTED, prisma);
        await expect(registry.validateClient(unlisted())).resolves.toMatchObject({
          name: 'Stored Before',
        });
        await expect(registry.validateClient(unlisted())).resolves.toMatchObject({
          name: 'Stored Before',
        });
        expect(hits).toBe(0);
        expect(lookups).not.toHaveBeenCalled();
        expect(oAuthClient.update).not.toHaveBeenCalled();
        expect(refusals()).toHaveLength(0);
      });

      it('is refused when nobody ever approved it: a row a probe left opens nothing', async () => {
        const { prisma, rows } = fakePrisma();
        rows.set(unlisted(), stored());
        const registry = registryWith(LISTED, prisma);
        await expect(registry.validateClient(unlisted())).rejects.toThrow(/not on the list/);
        expect(hits).toBe(0);
        expect(refusals()).toEqual([expect.objectContaining({ reason: 'host_not_allowed' })]);
      });

      it('is read again once its host is listed', async () => {
        const { prisma, rows, used } = fakePrisma();
        rows.set(unlisted(), stored());
        used.add(unlisted());
        const env: Record<string, string> = { ...LISTED };
        const registry = registryWith(env, prisma);
        await registry.validateClient(unlisted());
        env.CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS = 'other.test';
        await expect(registry.validateClient(unlisted())).resolves.toMatchObject({
          name: 'Listed Tool',
        });
        expect(hits).toBe(1);
      });

      it('the deny-list still refuses it, approved or not', async () => {
        const { prisma, rows, used } = fakePrisma();
        rows.set(unlisted(), stored());
        used.add(unlisted());
        const registry = registryWith(
          { ...LISTED, CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS: 'other.test' },
          prisma,
        );
        await expect(registry.validateClient(unlisted())).rejects.toThrow(/host is not accepted/);
        expect(refusals()).toEqual([expect.objectContaining({ reason: 'host_denied' })]);
      });
    });

    it('taking a host off the list applies to a document read a moment ago', async () => {
      const { prisma } = fakePrisma();
      const env: Record<string, string> = { ...LISTED };
      const registry = registryWith(env, prisma);
      await registry.validateClient(listed());
      env.CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS = 'elsewhere.test';
      await expect(registry.validateClient(listed())).rejects.toThrow(/not on the list/);
      expect(hits).toBe(1);
    });
  });

  describe('open', () => {
    it('reads any public host, as before the list existed, and still stores nothing before approval', async () => {
      const { prisma, rows } = fakePrisma();
      const registry = registryWith({ CLIENT_ID_METADATA_DOCUMENT_MODE: 'open' }, prisma);
      await expect(registry.validateClient(unlisted())).resolves.toMatchObject({
        name: 'Listed Tool',
      });
      expect(hits).toBe(1);
      expect(rows.size).toBe(0);
      expect(refusals()).toHaveLength(0);
    });
  });

  describe('off', () => {
    it('refuses a listed host as well, without a fetch', async () => {
      const { prisma } = fakePrisma();
      const registry = registryWith({ ...LISTED, CLIENT_ID_METADATA_DOCUMENT_MODE: 'off' }, prisma);
      await expect(registry.validateClient(listed())).rejects.toThrow(/not accepted here/);
      expect(hits).toBe(0);
      expect(refusals()).toEqual([
        expect.objectContaining({ reason: 'documents_disabled', details: { host: 'listed.test' } }),
      ]);
    });
  });

  it('every other refusal is an event with its own reason', async () => {
    const { prisma } = fakePrisma();
    const registry = registryWith({ CLIENT_ID_METADATA_DOCUMENT_MODE: 'open' }, prisma);
    // The document says another client_id than its URL.
    await expect(registry.validateClient(`http://other.test:${port}/wrong.json`)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(registry.validateClient(`http://nowhere.example:${port}/a.json`)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(refusals().map((e) => e.reason)).toEqual(['document_invalid', 'document_unreachable']);
  });
});
