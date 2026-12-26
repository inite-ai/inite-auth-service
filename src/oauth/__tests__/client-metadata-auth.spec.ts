import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { UnauthorizedException } from '@nestjs/common';
import type { OAuthClient } from '@prisma/client';
import * as jose from 'jose';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import type { Resolve } from '../../common/safe-fetch';
import type { PrismaService } from '../../prisma/prisma.service';
import { connectSecurityEventSinks, resetSecurityEventSinks } from '../../security-events/emit';
import { SECURITY_EVENTS } from '../../security-events/catalogue';
import { resetDowngradeEvents } from '../client-metadata-refusal';
import { REFUSAL_REASONS } from '../../common/problem/refusal-reasons';
import { CLIENT_ASSERTION_TYPE, ClientAssertionService } from '../client-assertion.service';
import { ClientAuthService } from '../client-auth.service';
import { ClientJwksService } from '../client-jwks.service';
import { authOf } from '../client-metadata-auth';
import type { ClientMetadata } from '../client-metadata-row';
import { MetadataDocumentError, rowFromDocument } from '../client-metadata-document';
import { OAuthClientRegistryService } from '../oauth-client-registry.service';
import { needsRegisteredResource } from '../resource-registry';

/**
 * How a client made from a Client ID Metadata Document authenticates
 * (draft-ietf-oauth-client-id-metadata-document §4.1, §5). A document that
 * declares `private_key_jwt` makes a client that must sign in with its key:
 * it is never treated as a public one, and it cannot be made public again by
 * what its URL serves later.
 */

// The stand-in document host is plain http on loopback; here an http URL
// counts as a client_id URL too (the https rule has its own tests).
jest.mock('../client-id-url', () => {
  const actual = jest.requireActual<typeof import('../client-id-url')>('../client-id-url');
  return {
    ...actual,
    isMetadataDocumentClientId: (id: string | null | undefined) =>
      actual.isMetadataDocumentClientId(id) ||
      (typeof id === 'string' && actual.isMetadataDocumentClientId(id.replace(/^http:/, 'https:'))),
  };
});

const ID = 'https://app.example.com/client.json';
const base: ClientMetadata = { client_id: ID, client_name: 'Example', redirect_uris: ['https://app.example.com/cb'] };
const PUBLIC_JWK = { kty: 'EC', crv: 'P-256', x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU', y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0' };

describe('what a document says about authentication', () => {
  it('declares nothing: the client is public, and the RFC 7591 default (client_secret_basic) is not applied', () => {
    expect(authOf(base)).toEqual({ method: 'none', jwks: null, jwksUri: null });
    expect(rowFromDocument(ID, base)).toMatchObject({ isPublic: true, tokenEndpointAuthMethod: 'none', jwks: null, jwksUri: null });
  });

  it('reads the plural form: private_key_jwt there alone is not a public client', () => {
    const row = rowFromDocument(ID, { ...base, token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks: { keys: [PUBLIC_JWK] } });
    expect(row).toMatchObject({ isPublic: false, tokenEndpointAuthMethod: 'private_key_jwt', jwks: { keys: [PUBLIC_JWK] }, jwksUri: null, firstParty: false });
  });

  it('reads the singular form when the plural is absent', () => {
    const row = rowFromDocument(ID, { ...base, token_endpoint_auth_method: 'private_key_jwt', jwks_uri: 'https://app.example.com/jwks.json' });
    expect(row).toMatchObject({ isPublic: false, tokenEndpointAuthMethod: 'private_key_jwt', jwks: null, jwksUri: 'https://app.example.com/jwks.json' });
  });

  it('a client that offers a key beside "none" is held to the key', () => {
    const doc = { ...base, token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], jwks_uri: 'https://app.example.com/jwks.json' };
    expect(authOf(doc).method).toBe('private_key_jwt');
    // The singular beside it, as published documents carry it.
    expect(authOf({ ...doc, token_endpoint_auth_method: 'private_key_jwt' }).method).toBe('private_key_jwt');
  });

  it('takes a method it knows and does not mind the others', () => {
    expect(authOf({ ...base, token_endpoint_auth_methods_supported: ['tls_client_auth', 'none'] }).method).toBe('none');
  });

  it('a public client is given no keys, whatever it publishes', () => {
    expect(authOf({ ...base, token_endpoint_auth_methods_supported: ['none'], jwks_uri: 'https://app.example.com/jwks.json' })).toEqual({ method: 'none', jwks: null, jwksUri: null });
  });

  it.each([
    ['a shared-secret method in the plural', { token_endpoint_auth_methods_supported: ['private_key_jwt', 'client_secret_basic'], jwks: { keys: [PUBLIC_JWK] } }, /shared secret/],
    ['a shared-secret method in the singular', { token_endpoint_auth_method: 'client_secret_basic' }, /shared secret/],
    ['client_secret_jwt', { token_endpoint_auth_methods_supported: ['client_secret_jwt'] }, /shared secret/],
    ['a singular that is not one of the plural', { token_endpoint_auth_methods_supported: ['none'], token_endpoint_auth_method: 'private_key_jwt' }, /must be one of/],
    ['no method this server takes', { token_endpoint_auth_methods_supported: ['tls_client_auth'] }, /is supported here/],
    ['an empty list of methods', { token_endpoint_auth_methods_supported: [] }, /is supported here/],
    ['a list that is not one', { token_endpoint_auth_methods_supported: 'private_key_jwt' }, /list of method names/],
    ['a method that is not a string', { token_endpoint_auth_method: ['none'] }, /must be a string/],
    ['private_key_jwt with no key', { token_endpoint_auth_methods_supported: ['private_key_jwt'] }, /must publish jwks or jwks_uri/],
    ['jwks and jwks_uri together', { token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks: { keys: [PUBLIC_JWK] }, jwks_uri: 'https://app.example.com/jwks.json' }, /must not both be present/],
    ['jwks and jwks_uri together on a public client', { jwks: { keys: [PUBLIC_JWK] }, jwks_uri: 'https://app.example.com/jwks.json' }, /must not both be present/],
    ['a private key in jwks', { token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks: { keys: [{ ...PUBLIC_JWK, d: 'AAAA' }] } }, /public keys only/],
    ['a private key in the jwks of a public client', { jwks: { keys: [{ kty: 'RSA', n: 'AQAB', e: 'AQAB', p: 'AAAA' }] } }, /public keys only/],
    ['a symmetric key in jwks', { token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks: { keys: [{ kty: 'oct', k: 'AAAA' }] } }, /public keys only/],
    ['an empty JWK Set', { token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks: { keys: [] } }, /JWK Set/],
    ['a jwks_uri that is not https', { token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks_uri: 'http://app.example.com/jwks.json' }, /jwks_uri is not accepted/],
    ['a jwks_uri on another port', { token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks_uri: 'https://app.example.com:8443/jwks.json' }, /jwks_uri is not accepted/],
    ['a jwks_uri with credentials', { token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks_uri: 'https://u:p@app.example.com/jwks.json' }, /jwks_uri is not accepted/],
    ['a jwks_uri at a private address', { token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks_uri: 'https://169.254.169.254/jwks.json' }, /jwks_uri is not accepted/],
    ['a jwks_uri on an internal name', { token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks_uri: 'https://localhost/jwks.json' }, /jwks_uri is not accepted/],
    ['a client secret', { client_secret: 's' }, /client_secret/],
  ])('refuses %s', (_what, over, message) => {
    expect(() => rowFromDocument(ID, { ...base, ...over })).toThrow(MetadataDocumentError);
    expect(() => rowFromDocument(ID, { ...base, ...over })).toThrow(message);
  });

  it('draft §6: a document that lists response types and not `code` is refused', () => {
    expect(() => rowFromDocument(ID, { ...base, response_types: ['token'] })).toThrow(/response_types must include code/);
    expect(rowFromDocument(ID, { ...base, response_types: ['code', 'token'] }).allowedGrants).toContain('authorization_code');
    expect(() => rowFromDocument(ID, { ...base, grant_types: ['client_credentials'] })).toThrow(/grant_types/);
  });

  it('a self-registered client binds to a registered resource, public or not', () => {
    expect(needsRegisteredResource({ clientId: ID, isPublic: false })).toBe(true);
    expect(needsRegisteredResource({ clientId: 'dcr_1', isPublic: false })).toBe(true);
    expect(needsRegisteredResource({ clientId: 'partner', isPublic: false })).toBe(false);
  });

  it('the downgrade refusal is one of the reasons a security event may carry', () => {
    expect(REFUSAL_REASONS).toContain('auth_method_downgrade');
  });
});

const dns =
  (table: Record<string, string>): Resolve =>
  (hostname) =>
    table[hostname]
      ? Promise.resolve([{ address: table[hostname], family: 4 } as LookupAddress])
      : Promise.reject(new Error(`ENOTFOUND ${hostname}`));

/** Prisma's oAuthClient, in memory. */
function fakePrisma() {
  const rows = new Map<string, Record<string, unknown>>();
  const oAuthClient = {
    findUnique: jest.fn(({ where }) => Promise.resolve(rows.get(where.clientId) ?? null)),
    findFirst: jest.fn(({ where }) => Promise.resolve((where.OR ? null : rows.get(where.clientId)) ?? null)),
    findMany: jest.fn(() => Promise.resolve([])),
    count: jest.fn(() => Promise.resolve(0)),
    create: jest.fn(({ data }) => {
      rows.set(data.clientId, { ...data });
      return Promise.resolve(rows.get(data.clientId));
    }),
    update: jest.fn(({ where, data }) => {
      rows.set(where.clientId, { ...rows.get(where.clientId), ...data });
      return Promise.resolve(rows.get(where.clientId));
    }),
  };
  return { prisma: { oAuthClient } as unknown as PrismaService, rows, oAuthClient };
}

describe('a document client at the token endpoint', () => {
  const ISSUER = 'https://auth.test';
  let server: http.Server;
  let port: number;
  let hits: number;
  let keyHits: number;
  let body: Record<string, unknown>;
  let priv: jose.CryptoKey;
  let other: jose.CryptoKey;
  let publicJwk: jose.JWK;
  let events: Array<Record<string, unknown>>;

  beforeAll(async () => {
    const pair = await jose.generateKeyPair('ES256', { extractable: true });
    priv = pair.privateKey;
    other = (await jose.generateKeyPair('ES256')).privateKey;
    publicJwk = { ...(await jose.exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' };
    server = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/jwks.json') {
        keyHits++;
        res.end(JSON.stringify({ keys: [publicJwk] }));
        return;
      }
      hits++;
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
    keyHits = 0;
    events = [];
    resetDowngradeEvents();
    connectSecurityEventSinks({ write: (line) => void events.push(JSON.parse(line)) });
  });
  afterEach(() => resetSecurityEventSinks());

  const id = () => `http://client.test:${port}/client.json`;
  // Plain http and an allowed private name only because the stand-in host is local.
  const local = () => ({ requireHttps: false, ports: [port], allowPrivateHosts: ['client.test'], resolve: dns({ 'client.test': '127.0.0.1' }) });
  const doc = (over: Record<string, unknown> = {}) => ({ client_id: id(), client_name: 'Key Tool', redirect_uris: ['https://client.test/cb'], ...over });
  const keyDoc = (over: Record<string, unknown> = {}) => doc({ token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks: { keys: [publicJwk] }, ...over });
  const refusals = () => events.filter((e) => e.event === 'client.metadata.refused');

  /** The token endpoint's client authentication, with the real services behind it. */
  function door(prisma: PrismaService, env: Record<string, string> = {}) {
    const settings = fakeSettings({ CLIENT_ID_METADATA_DOCUMENT_MODE: 'open', ...env });
    const registry = new OAuthClientRegistryService(prisma, local(), settings);
    const jti = { consume: jest.fn(() => Promise.resolve()) };
    const assertions = new ClientAssertionService(prisma, new ClientJwksService(local(), settings), jti as never);
    const auth = new ClientAuthService(
      registry,
      assertions,
      { get: () => ISSUER } as never,
      { isEnabled: () => false, usesMtls: () => false } as never,
    );
    const present = (fields: Record<string, string> = {}) =>
      auth.authenticate({ body: { client_id: id(), ...fields }, audiences: auth.tokenAudiences() });
    return { registry, auth, present, jti };
  }

  const assertion = (key: jose.CryptoKey = priv, sub: string = id()) =>
    new jose.SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: 'k1', typ: 'client-authentication+jwt' })
      .setIssuer(sub)
      .setSubject(sub)
      .setAudience(ISSUER)
      .setJti(`jti-${Math.random()}`)
      .setExpirationTime('1m')
      .sign(key);
  const signed = async (key?: jose.CryptoKey) => ({ client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: await assertion(key) });

  it('a client whose document declares private_key_jwt must present an assertion signed with its key', async () => {
    body = keyDoc();
    const { prisma, rows } = fakePrisma();
    const { registry, present, jti } = door(prisma);

    await expect(registry.validateClient(id())).resolves.toMatchObject({ isPublic: false, tokenEndpointAuthMethod: 'private_key_jwt' });
    // As a public client it is nobody: no assertion, no entry.
    await expect(present()).rejects.toThrow(UnauthorizedException);
    await expect(present()).rejects.toThrow(/private_key_jwt/);
    await expect(present({ client_secret: 'anything' })).rejects.toThrow(UnauthorizedException);
    await expect(present(await signed(other))).rejects.toThrow(/signature\/claims invalid/);

    // Before anybody approved it (a pushed request): it is what its document says, and nothing is stored.
    await expect(present(await signed())).resolves.toMatchObject({ clientId: id(), tokenEndpointAuthMethod: 'private_key_jwt' });
    expect(jti.consume).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(0);

    // Approved: the row says what the document said, and the same door holds.
    await registry.keepMetadataDocumentClient(id());
    expect(rows.get(id())).toMatchObject({ isPublic: false, tokenEndpointAuthMethod: 'private_key_jwt', metadataDocument: true, jwks: { keys: [publicJwk] }, jwksUri: null });
    await expect(present()).rejects.toThrow(/private_key_jwt/);
    await expect(present(await signed())).resolves.toBe(rows.get(id()));
    await expect(present(await signed(other))).rejects.toThrow(UnauthorizedException);
    expect(hits).toBe(1);
  });

  it('an assertion in another client’s name does not open this one', async () => {
    body = keyDoc();
    const { prisma } = fakePrisma();
    const { present } = door(prisma);
    const foreign = await assertion(priv, 'https://someone.example/client.json');
    await expect(present({ client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: foreign })).rejects.toThrow(/iss\/sub/);
  });

  it('draft §5: a public document client that presents client authentication is refused', async () => {
    body = doc();
    const { prisma } = fakePrisma();
    const { registry, present } = door(prisma);
    await expect(present()).resolves.toMatchObject({ isPublic: true, tokenEndpointAuthMethod: 'none' });
    await expect(present(await signed())).rejects.toThrow(/not registered for private_key_jwt/);
    await expect(present({ client_secret: 'anything' })).rejects.toThrow(UnauthorizedException);
    await registry.keepMetadataDocumentClient(id());
    await expect(present(await signed())).rejects.toThrow(/not registered for private_key_jwt/);
    await expect(present({ client_secret: 'anything' })).rejects.toThrow(UnauthorizedException);
  });

  describe('a row that exists', () => {
    const storedKey = () => ({ clientId: id(), name: 'Before', active: true, isPublic: false, tokenEndpointAuthMethod: 'private_key_jwt', jwks: { keys: [publicJwk] }, jwksUri: null, metadataDocument: true, redirectUris: ['https://client.test/cb'] });
    const storedPublic = () => ({ clientId: id(), name: 'Before', active: true, isPublic: true, tokenEndpointAuthMethod: 'none', jwks: null, jwksUri: null, metadataDocument: true, redirectUris: ['https://client.test/cb'] });

    it('is refreshed from its document, a public one and a key one alike', async () => {
      for (const [stored, served, expected] of [
        [storedPublic(), doc({ client_name: 'After' }), { name: 'After', isPublic: true }],
        [storedKey(), keyDoc({ client_name: 'After' }), { name: 'After', isPublic: false, tokenEndpointAuthMethod: 'private_key_jwt' }],
      ] as const) {
        body = served;
        const { prisma, rows } = fakePrisma();
        rows.set(id(), stored);
        await expect(door(prisma).registry.validateClient(id())).resolves.toMatchObject(expected);
        expect(rows.get(id())).toMatchObject(expected);
      }
      expect(hits).toBe(2);
    });

    it('a key client whose document stops declaring the key is refused, and its row is not made public', async () => {
      const { prisma, rows } = fakePrisma();
      rows.set(id(), storedKey());
      for (const served of [doc(), doc({ token_endpoint_auth_methods_supported: ['none'] }), doc({ token_endpoint_auth_method: 'none', jwks: { keys: [publicJwk] } })]) {
        body = served;
        const { registry, present } = door(prisma);
        await expect(registry.validateClient(id())).rejects.toThrow(UnauthorizedException);
        // Neither as the public client the document now describes, nor with the old key.
        await expect(present()).rejects.toThrow(UnauthorizedException);
        await expect(present(await signed())).rejects.toThrow(UnauthorizedException);
      }
      expect(rows.get(id())).toEqual(storedKey());
      // Its own event, a change and never sampled; once for the client, however often it is asked for.
      expect(events.filter((e) => e.event === 'client.auth_method.downgrade_refused')).toEqual([
        expect.objectContaining({ outcome: 'refused', details: { host: 'client.test', from: 'private_key_jwt', to: 'none' } }),
      ]);
      expect(SECURITY_EVENTS['client.auth_method.downgrade_refused']).toEqual({ outcome: 'refused', class: 'change' });
      // Not also a sampled refusal, and never the path of the URL.
      expect(refusals()).toHaveLength(0);
      expect(JSON.stringify(events)).not.toContain('client.json');

      // The document declares the key again: the client is itself again.
      body = keyDoc();
      const { present } = door(prisma);
      await expect(present(await signed())).resolves.toMatchObject({ tokenEndpointAuthMethod: 'private_key_jwt' });
    });

    it('a public client whose document starts declaring a key becomes a key client', async () => {
      body = keyDoc();
      const { prisma, rows } = fakePrisma();
      rows.set(id(), storedPublic());
      const { present } = door(prisma);
      await expect(present()).rejects.toThrow(/private_key_jwt/);
      expect(rows.get(id())).toMatchObject({ isPublic: false, tokenEndpointAuthMethod: 'private_key_jwt', jwks: { keys: [publicJwk] } });
      await expect(present(await signed())).resolves.toMatchObject({ clientId: id() });
      expect(refusals()).toHaveLength(0);
    });

    it('a key client its document may rotate the keys of', async () => {
      const fresh = await jose.generateKeyPair('ES256', { extractable: true });
      body = keyDoc({ jwks: { keys: [{ ...(await jose.exportJWK(fresh.publicKey)), kid: 'k1', alg: 'ES256' }] } });
      const { prisma, rows } = fakePrisma();
      rows.set(id(), storedKey());
      const { present } = door(prisma);
      await expect(present(await signed(fresh.privateKey))).resolves.toMatchObject({ clientId: id() });
      await expect(present(await signed())).rejects.toThrow(UnauthorizedException);
    });

    it.each([
      ['a key client', { isPublic: false, tokenEndpointAuthMethod: 'private_key_jwt', jwks: { keys: [{ kty: 'OKP', crv: 'Ed25519', x: 'operator' }] } }],
      ['a public client', { isPublic: true, tokenEndpointAuthMethod: 'none', jwks: null }],
      ['a client with a secret', { isPublic: false, tokenEndpointAuthMethod: 'client_secret_post', jwks: null }],
    ])('%s registered another way under a URL-shaped id is never rewritten by a document', async (_what, columns) => {
      body = keyDoc({ client_name: 'Taken Over' });
      const { prisma, rows } = fakePrisma();
      const provisioned = { clientId: id(), name: 'Provisioned', active: true, metadataDocument: false, jwksUri: null, ...columns };
      rows.set(id(), { ...provisioned });
      const { registry, present } = door(prisma);
      await expect(registry.validateClient(id())).resolves.toMatchObject({ name: 'Provisioned' });
      // The document's key is not this client's key.
      await expect(present(await signed())).rejects.toThrow(UnauthorizedException);
      expect(rows.get(id())).toEqual(provisioned);
      expect(hits).toBe(0);
    });
  });

  describe('jwks_uri: one more URL the client chose', () => {
    const KEYS = 'https://keys.example.net/jwks.json';
    const LISTED = { CLIENT_ID_METADATA_DOCUMENT_MODE: 'allowlist', CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS: 'client.test' };
    const uriDoc = () => doc({ token_endpoint_auth_methods_supported: ['private_key_jwt'], jwks_uri: KEYS });

    it('in allowlist mode its host is held to the list the client_id host is held to', async () => {
      body = uriDoc();
      const { prisma, rows } = fakePrisma();
      await expect(door(prisma, LISTED).registry.validateClient(id())).rejects.toThrow(/jwks_uri host is not on the list/);
      expect(refusals()).toEqual([expect.objectContaining({ reason: 'host_not_allowed' })]);
      expect(rows.size).toBe(0);

      const both = { ...LISTED, CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS: 'client.test, keys.example.net' };
      await expect(door(fakePrisma().prisma, both).registry.validateClient(id())).resolves.toMatchObject({ jwksUri: KEYS, isPublic: false });
    });

    it('the deny-list refuses it in every mode', async () => {
      body = uriDoc();
      const env = { CLIENT_ID_METADATA_DOCUMENT_MODE: 'open', CLIENT_ID_METADATA_DOCUMENT_DENIED_HOSTS: 'example.net' };
      await expect(door(fakePrisma().prisma, env).registry.validateClient(id())).rejects.toThrow(/jwks_uri host is not accepted/);
      expect(refusals()).toEqual([expect.objectContaining({ reason: 'host_denied' })]);
    });

    describe('when the keys are fetched', () => {
      const client = (jwksUri: string, metadataDocument: boolean) => ({ clientId: id(), jwks: null, jwksUri, metadataDocument }) as unknown as OAuthClient;
      const keysAt = () => `http://client.test:${port}/jwks.json`;
      const verify = (svc: ClientJwksService, c: OAuthClient) =>
        assertion().then((jwt) => jose.jwtVerify(jwt, svc.resolveKeySet(c)));

      it('a document client’s keys come from a listed host only, checked at every use', async () => {
        const env: Record<string, string> = { ...LISTED };
        const svc = new ClientJwksService(local(), fakeSettings(env));
        await expect(verify(svc, client(keysAt(), true))).resolves.toBeTruthy();
        expect(keyHits).toBe(1);

        // Taken off the list: not read again, also not from what was fetched before.
        env.CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS = 'elsewhere.test';
        expect(() => svc.resolveKeySet(client(keysAt(), true))).toThrow(/jwks_uri refused/);
        env.CLIENT_ID_METADATA_DOCUMENT_MODE = 'off';
        expect(() => svc.resolveKeySet(client(keysAt(), true))).toThrow(UnauthorizedException);
        expect(keyHits).toBe(1);
      });

      it('the lists are about document clients: a registered client’s jwks_uri is fetched as before', async () => {
        const svc = new ClientJwksService(local(), fakeSettings({ ...LISTED, CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS: 'elsewhere.test' }));
        await expect(verify(svc, client(keysAt(), false))).resolves.toBeTruthy();
        expect(keyHits).toBe(1);
      });

      it('port 443 only for a document client, and no address that is not public', () => {
        const open = fakeSettings({ CLIENT_ID_METADATA_DOCUMENT_MODE: 'open' });
        const svc = new ClientJwksService({}, open);
        expect(() => svc.resolveKeySet(client('https://keys.example.net:80/jwks.json', true))).toThrow(/port 80 is not fetched/);
        expect(() => svc.resolveKeySet(client('https://keys.example.net:80/jwks.json', false))).not.toThrow();
        expect(() => svc.resolveKeySet(client('https://10.0.0.5/jwks.json', true))).toThrow(/jwks_uri refused/);
        expect(() => svc.resolveKeySet(client('http://keys.example.net/jwks.json', true))).toThrow(/jwks_uri refused/);
      });

      it('goes out through the relay when one is set, and fails when the relay does', async () => {
        const env = { CLIENT_ID_METADATA_DOCUMENT_MODE: 'open', CLIENT_ID_METADATA_FETCH_PROXY_URL: 'http://127.0.0.1:1' };
        const svc = new ClientJwksService({ requireHttps: false, ports: [port], allowPrivateHosts: ['client.test'], resolve: dns({ 'client.test': '127.0.0.1' }) }, fakeSettings(env));
        await expect(verify(svc, client(keysAt(), true))).rejects.toThrow();
        expect(keyHits).toBe(0);
        // A registered client's keys do not use the documents' relay.
        await expect(verify(svc, client(keysAt(), false))).resolves.toBeTruthy();
        expect(keyHits).toBe(1);
      });
    });
  });
});
