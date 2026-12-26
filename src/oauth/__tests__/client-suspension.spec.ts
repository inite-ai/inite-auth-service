import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { ConfigService } from '@nestjs/config';
import { INestApplication, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import * as jose from 'jose';
import request from 'supertest';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { MetricsService } from '../../common/metrics.service';
import type { Resolve } from '../../common/safe-fetch';
import type { PrismaService } from '../../prisma/prisma.service';
import { checkAuthorizationRequest } from '../authorization-request';
import { ClientAssertionService } from '../client-assertion.service';
import { ClientAuthService } from '../client-auth.service';
import { ClientSuspendedException, softwareFingerprint } from '../client-suspension';
import { DcrReaperService } from '../dcr-reaper.service';
import { DemoGrantThrottlerGuard } from '../demo-grant-throttler.guard';
import type { ResolvedAuthorizeParams } from '../dto/oauth-requests';
import { MtlsService } from '../mtls.service';
import { OAuthClientRegistryService } from '../oauth-client-registry.service';
import { authorizeErrorMapper, tokenErrorMapper, toOAuthException } from '../oauth-errors';
import { OAuthIntrospectionController } from '../oauth-introspection.controller';
import { OAuthRevocationController } from '../oauth-revocation.controller';
import { TokenIntrospectionService } from '../token-introspection.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { TokenGrantService } from '../token-grant.service';
import { TokenEndpointThrottlerGuard } from '../token-throttler.guard';
import { TokenController } from '../token.controller';

/**
 * The client kill switch. A client an operator suspended is refused wherever
 * a client is named, with the registered OAuth error, and nothing the client
 * does itself brings it back: not its own metadata document, not registering
 * again as the same software.
 */
type Row = Record<string, unknown> & { clientId: string };

/** Does a row match the parts of a Prisma `where` these code paths use? */
function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, want]) => {
    if (key === 'OR') return (want as Array<Record<string, unknown>>).some((w) => matches(row, w));
    if (want !== null && typeof want === 'object' && 'not' in want)
      return (row[key] ?? null) !== want.not;
    if (want !== null && typeof want === 'object' && 'startsWith' in want) {
      return String(row[key]).startsWith(String(want.startsWith));
    }
    if (want !== null && typeof want === 'object') return true; // date ranges: not what is under test
    return (row[key] ?? null) === want;
  });
}

function fakePrisma(seed: Row[] = []) {
  const rows = new Map<string, Row>(seed.map((r) => [r.clientId, { ...r }]));
  const oAuthClient = {
    findUnique: jest.fn(
      async ({ where }: { where: { clientId: string } }) => rows.get(where.clientId) ?? null,
    ),
    findFirst: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        [...rows.values()].find((r) => matches(r, where)) ?? null,
    ),
    findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      [...rows.values()].filter((r) => matches(r, where)),
    ),
    count: jest.fn(async () => 0),
    create: jest.fn(async ({ data }: { data: Row }) => {
      rows.set(data.clientId, { ...data });
      return rows.get(data.clientId);
    }),
    update: jest.fn(
      async ({ where, data }: { where: { clientId: string }; data: Record<string, unknown> }) => {
        rows.set(where.clientId, { ...rows.get(where.clientId)!, ...data });
        return rows.get(where.clientId);
      },
    ),
    deleteMany: jest.fn(async () => ({ count: 0 })),
  };
  return {
    prisma: {
      oAuthClient,
      refreshToken: { findMany: jest.fn(async () => []) },
    } as unknown as PrismaService,
    rows,
    oAuthClient,
  };
}

const SUSPENDED = {
  suspendedAt: new Date('2026-12-01T00:00:00Z'),
  suspendedReason: 'test',
  suspendedBy: 'did:key:op',
};
const SECRET = 'correct-secret-for-tests';
const confidential = (over: Partial<Row> = {}): Row => ({
  clientId: 'partner-app',
  name: 'Partner App',
  active: true,
  isPublic: false,
  tokenEndpointAuthMethod: 'client_secret_post',
  clientSecretHash: bcrypt.hashSync(SECRET, 4),
  redirectUris: ['https://partner.example/cb'],
  allowedGrants: ['authorization_code', 'refresh_token'],
  allowedScopes: ['openid'],
  suspendedAt: null,
  ...over,
});

describe('a suspended client is refused wherever a client is named', () => {
  it('the registry refuses it, with or without its secret, as RFC 6749 invalid_client', async () => {
    const registry = new OAuthClientRegistryService(fakePrisma([confidential(SUSPENDED)]).prisma);
    for (const attempt of [
      registry.validateClient('partner-app'),
      registry.validateClient('partner-app', SECRET),
      registry.validateClientWithSecret('partner-app', SECRET),
      registry.getClientInfo('partner-app'),
    ]) {
      await expect(attempt).rejects.toBeInstanceOf(ClientSuspendedException);
      await expect(attempt).rejects.toMatchObject({
        status: 401,
        response: { error: 'invalid_client', error_description: 'This client is suspended' },
      });
    }
  });

  it('the same client, not suspended, is accepted: the refusal is the suspension', async () => {
    const registry = new OAuthClientRegistryService(fakePrisma([confidential()]).prisma);
    await expect(registry.validateClient('partner-app', SECRET)).resolves.toMatchObject({
      clientId: 'partner-app',
    });
  });

  it('the error keeps its code through the token endpoint’s error shaping', () => {
    const shaped = toOAuthException(new ClientSuspendedException(), tokenErrorMapper);
    expect(shaped.getStatus()).toBe(401);
    expect(shaped.getResponse()).toMatchObject({ error: 'invalid_client' });
  });

  it('/authorize and the consent endpoints answer unauthorized_client, directly', async () => {
    const registry = new OAuthClientRegistryService(fakePrisma([confidential(SUSPENDED)]).prisma);
    const oauthService = { customerLaneOrg: jest.fn(), normalizeScope: jest.fn() };
    const attempt = checkAuthorizationRequest(
      { clientRegistry: registry, oauthService: oauthService as never },
      {
        clientId: 'partner-app',
        redirectUri: 'https://partner.example/cb',
        codeChallenge: 'c',
      } as ResolvedAuthorizeParams,
    );
    await expect(attempt).rejects.toMatchObject({
      status: 400,
      response: { error: 'unauthorized_client', error_description: 'This client is suspended' },
    });
    const thrown = await attempt.catch((e: unknown) => e);
    expect(toOAuthException(thrown as never, authorizeErrorMapper).getResponse()).toMatchObject({
      error: 'unauthorized_client',
    });
    // Nothing after the client check ran.
    expect(oauthService.normalizeScope).not.toHaveBeenCalled();
  });

  it('an unknown client at /authorize is still invalid_client, as before', async () => {
    const registry = new OAuthClientRegistryService(fakePrisma().prisma);
    await expect(
      checkAuthorizationRequest({ clientRegistry: registry, oauthService: {} as never }, {
        clientId: 'nobody',
        redirectUri: 'https://x.example/cb',
      } as ResolvedAuthorizeParams),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('private_key_jwt: a valid assertion of a suspended client does not authenticate it', async () => {
    const { privateKey, publicKey } = await jose.generateKeyPair('RS256', { extractable: true });
    const publicJwk = await jose.exportJWK(publicKey);
    const row = confidential({ ...SUSPENDED, tokenEndpointAuthMethod: 'private_key_jwt' });
    const jti = { consume: jest.fn() };
    const service = new ClientAssertionService(
      fakePrisma([row]).prisma,
      { resolveKeySet: () => jose.createLocalJWKSet({ keys: [publicJwk] }) } as never,
      jti as never,
    );
    const now = Math.floor(Date.now() / 1000);
    const assertion = await new jose.SignJWT({})
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer('partner-app')
      .setSubject('partner-app')
      .setAudience('https://auth.example/v1/oauth/token')
      .setJti('j1')
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(privateKey);
    await expect(
      service.authenticate({
        assertion,
        clientIdHint: 'partner-app',
        audiences: ['https://auth.example/v1/oauth/token'],
      }),
    ).rejects.toBeInstanceOf(ClientSuspendedException);
    expect(jti.consume).not.toHaveBeenCalled();
  });
});

describe('POST /oauth/token for a suspended client', () => {
  let app: INestApplication;
  const grants = {
    grantRefreshToken: jest.fn(),
    grantAuthorizationCode: jest.fn(),
    grantClientCredentials: jest.fn(),
    grantDeviceCode: jest.fn(),
    grantTokenExchange: jest.fn(),
  };
  const audit = { record: jest.fn() };

  beforeAll(async () => {
    const { prisma } = fakePrisma([
      confidential(SUSPENDED),
      confidential({
        ...SUSPENDED,
        clientId: 'public-app',
        isPublic: true,
        tokenEndpointAuthMethod: 'none',
      }),
    ]);
    const registry = new OAuthClientRegistryService(prisma);
    const mtls = { isEnabled: () => false, usesMtls: () => false } as unknown as MtlsService;
    const moduleRef = await Test.createTestingModule({
      controllers: [TokenController],
      providers: [
        { provide: OAuthClientRegistryService, useValue: registry },
        {
          provide: ClientAuthService,
          useValue: new ClientAuthService(registry, {} as never, new ConfigService(), mtls),
        },
        { provide: OAuthAuditService, useValue: audit },
        {
          provide: MetricsService,
          useValue: {
            tokenLatency: { startTimer: () => jest.fn() },
            tokenFailures: { inc: jest.fn() },
          },
        },
        { provide: TokenGrantService, useValue: grants },
      ],
    })
      .overrideGuard(TokenEndpointThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(DemoGrantThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication();
    app.enableVersioning({ type: VersioningType.URI });
    await app.init();
  });
  afterAll(() => app?.close());

  const token = (body: Record<string, string>) =>
    request(app.getHttpServer()).post('/v1/oauth/token').type('form').send(body);

  it.each([
    ['refresh_token', { refresh_token: 'rt', client_id: 'partner-app', client_secret: SECRET }],
    ['refresh_token', { refresh_token: 'rt', client_id: 'public-app' }],
    ['authorization_code', { code: 'c', code_verifier: 'v', client_id: 'public-app' }],
    ['client_credentials', { client_id: 'partner-app', client_secret: SECRET }],
    ['urn:ietf:params:oauth:grant-type:device_code', { device_code: 'd', client_id: 'public-app' }],
    [
      'urn:ietf:params:oauth:grant-type:token-exchange',
      { subject_token: 's', client_id: 'partner-app', client_secret: SECRET },
    ],
  ])('%s: 401 invalid_client, and no grant runs', async (grant_type, body) => {
    const res = await token({ grant_type, ...body }).expect(401);
    expect(res.body).toEqual({
      error: 'invalid_client',
      error_description: 'This client is suspended',
    });
    for (const grant of Object.values(grants)) expect(grant).not.toHaveBeenCalled();
  });
});

describe('introspection (RFC 7662) and a suspended client', () => {
  const NOW = Math.floor(Date.now() / 1000);
  function build(rows: Row[], payload: Record<string, unknown>) {
    const registry = new OAuthClientRegistryService(fakePrisma(rows).prisma);
    const verifying = { verifyToken: jest.fn().mockResolvedValue(payload) };
    const apiKeys = { introspectionClaims: jest.fn().mockResolvedValue(null) };
    const introspection = new TokenIntrospectionService(
      verifying as never,
      registry,
      apiKeys as never,
      {} as never,
      fakeSettings({}),
    );
    const clientAuth = new ClientAuthService(registry, {} as never, { get: () => 'https://auth.example' } as never, { isEnabled: () => false, usesMtls: () => false } as never);
    const controller = new OAuthIntrospectionController(clientAuth, introspection);
    const revocation = new OAuthRevocationController(clientAuth, {} as never);
    return { controller, revocation, verifying };
  }
  const resourceServer = confidential({ clientId: 'resource-server' });

  it('a suspended client cannot introspect, and the token is not even read', async () => {
    const { controller, verifying } = build([confidential(SUSPENDED)], { sub: 'did:key:u' });
    await expect(controller.introspect('a.jwt', { client_id: 'partner-app', client_secret: SECRET })).rejects.toBeInstanceOf(
      ClientSuspendedException,
    );
    expect(verifying.verifyToken).not.toHaveBeenCalled();
  });

  it('a token issued to a suspended client is not active, whoever asks', async () => {
    const { controller } = build([resourceServer, confidential(SUSPENDED)], {
      sub: 'partner-app',
      client_id: 'partner-app',
      token_use: 'client',
      aud: 'https://api.example',
      exp: NOW + 300,
    });
    await expect(controller.introspect('a.jwt', { client_id: 'resource-server', client_secret: SECRET })).resolves.toEqual({
      active: false,
    });
  });

  it('the same token is active while its client is not suspended', async () => {
    const { controller } = build([resourceServer, confidential()], {
      sub: 'partner-app',
      client_id: 'partner-app',
      token_use: 'client',
      aud: 'https://api.example',
      exp: NOW + 300,
    });
    await expect(controller.introspect('a.jwt', { client_id: 'resource-server', client_secret: SECRET })).resolves.toMatchObject({
      active: true,
    });
  });

  it('a suspended client cannot revoke either: it is refused before any token is touched', async () => {
    const { revocation } = build([confidential(SUSPENDED)], {});
    await expect(revocation.revoke('rt', { client_id: 'partner-app', client_secret: SECRET })).rejects.toBeInstanceOf(
      ClientSuspendedException,
    );
  });
});

describe('a suspended metadata-document client is not read back into service', () => {
  let server: http.Server;
  let port: number;
  let hits = 0;
  const dns: Resolve = () =>
    Promise.resolve([{ address: '127.0.0.1', family: 4 } as LookupAddress]);
  const id = () => `http://client.test:${port}/client.json`;
  const local = () => ({
    requireHttps: false,
    ports: [port],
    allowPrivateHosts: ['client.test'],
    resolve: dns,
  });

  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      hits++;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          client_id: id(),
          client_name: 'Local Tool',
          redirect_uris: ['https://client.test/cb'],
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

  // The stand-in document host is plain http on loopback; the id check that
  // demands https is client-id-url.ts's own and has its own tests.
  it('its document is not fetched again, its row is not rewritten, and it stays refused', async () => {
    const { ClientMetadataDocuments } = await import('../client-metadata-document');
    const { prisma, rows, oAuthClient } = fakePrisma();
    const { metadataDocumentPolicy } = await import('../client-metadata-policy');
    const { fakeSettings } = await import('../../common/settings/settings.test-fixture');
    const anyHost = metadataDocumentPolicy(fakeSettings({ CLIENT_ID_METADATA_DOCUMENT_MODE: 'open' }));
    const docs = new ClientMetadataDocuments(prisma, anyHost, { fetchOptions: local() });
    // A person approved it: that is when its row is written.
    await docs.persist(id());
    expect(rows.get(id())).toMatchObject({ active: true, name: 'Local Tool' });
    expect(hits).toBe(1);

    // An operator suspends it; a new process (nothing cached) sees it named again.
    Object.assign(rows.get(id())!, SUSPENDED);
    oAuthClient.update.mockClear();
    const afterRestart = new ClientMetadataDocuments(prisma, anyHost, { fetchOptions: local() });
    await expect(afterRestart.resolve(id())).resolves.toBeNull();
    expect(hits).toBe(1);
    expect(oAuthClient.update).not.toHaveBeenCalled();
    expect(oAuthClient.create).toHaveBeenCalledTimes(1);
    expect(rows.get(id())).toMatchObject({ suspendedAt: SUSPENDED.suspendedAt });
  });

  it('what a document writes never includes the suspension columns', async () => {
    const { rowFromDocument } = await import('../client-metadata-document');
    const row = rowFromDocument('https://app.example/c.json', {
      client_id: 'https://app.example/c.json',
      client_name: 'App',
      redirect_uris: ['https://app.example/cb'],
    });
    expect(Object.keys(row).filter((k) => k.startsWith('suspended'))).toEqual([]);
  });

  it('an https client_id that is suspended is refused by validateClient without a fetch', async () => {
    const url = 'https://app.example.com/oauth/client.json';
    const { prisma } = fakePrisma([
      confidential({
        ...SUSPENDED,
        clientId: url,
        isPublic: true,
        tokenEndpointAuthMethod: 'none',
      }),
    ]);
    // Any fetch would fail: the name resolves nowhere.
    const registry = new OAuthClientRegistryService(prisma, {
      resolve: () => Promise.reject(new Error('no fetch expected')),
    });
    await expect(registry.validateClient(url)).rejects.toBeInstanceOf(ClientSuspendedException);
  });
});

describe('registering again does not bring suspended software back (RFC 7591)', () => {
  const REDIRECTS = ['https://tool.example/cb', 'http://127.0.0.1:8123/cb'];
  const suspendedTool = (over: Partial<Row> = {}): Row =>
    confidential({
      ...SUSPENDED,
      clientId: 'dcr_0123456789abcdef0123456789abcdef',
      name: 'Handy Tool',
      redirectUris: REDIRECTS,
      softwareId: 'handy-tool-v1',
      softwareFingerprint: softwareFingerprint({ name: 'Handy Tool', redirectUris: REDIRECTS }),
      ...over,
    });
  const register = (prisma: PrismaService, meta: Record<string, unknown>) =>
    new OAuthClientRegistryService(prisma).registerDynamicClient({
      token_endpoint_auth_method: 'none',
      ...meta,
    } as never);

  it('the same software_id is refused, whatever name and redirects come with it', async () => {
    const { prisma, oAuthClient } = fakePrisma([suspendedTool()]);
    await expect(
      register(prisma, {
        client_name: 'Something Else',
        redirect_uris: ['https://elsewhere.example/cb'],
        software_id: 'handy-tool-v1',
      }),
    ).rejects.toMatchObject({ status: 400, response: { error: 'invalid_client_metadata' } });
    expect(oAuthClient.create).not.toHaveBeenCalled();
  });

  it('the same name and redirect URIs are refused without a software_id: case, space and order do not matter', async () => {
    const { prisma, oAuthClient } = fakePrisma([suspendedTool()]);
    await expect(
      register(prisma, { client_name: '  handy TOOL ', redirect_uris: [...REDIRECTS].reverse() }),
    ).rejects.toMatchObject({ status: 400, response: { error: 'invalid_client_metadata' } });
    await expect(
      register(prisma, {
        client_name: 'Handy Tool',
        redirect_uris: REDIRECTS,
        software_id: 'a-new-id',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(oAuthClient.create).not.toHaveBeenCalled();
  });

  it('other software registers as before, and its identity is kept on the row', async () => {
    const { prisma, rows } = fakePrisma([suspendedTool()]);
    const { client } = await register(prisma, {
      client_name: 'Other Tool',
      redirect_uris: ['https://other.example/cb'],
      software_id: ' other-tool ',
    });
    expect(rows.get(client.clientId)).toMatchObject({
      softwareId: 'other-tool',
      softwareFingerprint: softwareFingerprint({
        name: 'Other Tool',
        redirectUris: ['https://other.example/cb'],
      }),
    });
  });

  it('the same software registers while its earlier client is not suspended', async () => {
    const { prisma } = fakePrisma([suspendedTool({ suspendedAt: null })]);
    await expect(
      register(prisma, {
        client_name: 'Handy Tool',
        redirect_uris: REDIRECTS,
        software_id: 'handy-tool-v1',
      }),
    ).resolves.toMatchObject({ clientSecret: null });
  });

  it('the reaper leaves a suspended registration in place: it is what refuses the next one', async () => {
    const { prisma, oAuthClient } = fakePrisma([suspendedTool({ createdAt: new Date(0) })]);
    await new DcrReaperService(prisma).reapStaleClients();
    expect(oAuthClient.findMany.mock.calls[0]?.[0].where).toMatchObject({ suspendedAt: null });
    expect(oAuthClient.deleteMany).not.toHaveBeenCalled();
  });
});
