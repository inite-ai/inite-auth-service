import { UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as jose from 'jose';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import type { PrismaService } from '../../prisma/prisma.service';
import { CLIENT_ASSERTION_TYPE, ClientAssertionService } from '../client-assertion.service';
import { ClientAuthService } from '../client-auth.service';
import { ClientJwksService } from '../client-jwks.service';
import { OAuthClientRegistryService } from '../oauth-client-registry.service';
import { OAuthIntrospectionController } from '../oauth-introspection.controller';
import { OAuthRevocationController } from '../oauth-revocation.controller';
import { TokenIntrospectionService } from '../token-introspection.service';

/**
 * Revocation (RFC 7009) and introspection (RFC 7662) authenticate the client
 * that calls them. A client registered for private_key_jwt, by an operator,
 * through registration or by its metadata document, has no secret to present
 * there: it presents the same client assertion as at the token endpoint.
 */
const ISSUER = 'https://auth.test';
const SECRET = 'correct-secret-for-tests';
const NOW = Math.floor(Date.now() / 1000);

type Row = Record<string, unknown> & { clientId: string };

describe('a private_key_jwt client at the revocation and introspection endpoints', () => {
  let priv: jose.CryptoKey;
  let other: jose.CryptoKey;
  let jwks: { keys: jose.JWK[] };

  beforeAll(async () => {
    const pair = await jose.generateKeyPair('ES256', { extractable: true });
    priv = pair.privateKey;
    other = (await jose.generateKeyPair('ES256')).privateKey;
    jwks = { keys: [{ ...(await jose.exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' }] };
  });

  const row = (over: Partial<Row> & { clientId: string }): Row => ({
    name: over.clientId,
    active: true,
    isPublic: false,
    tokenEndpointAuthMethod: 'private_key_jwt',
    jwks,
    jwksUri: null,
    metadataDocument: false,
    clientSecretHash: bcrypt.hashSync('unusable', 4),
    redirectUris: ['https://partner.example/cb'],
    suspendedAt: null,
    ...over,
  });
  const KEY = () => row({ clientId: 'key-client' });
  const DCR = () => row({ clientId: 'dcr_0123', redirectUris: ['https://api.example/cb'] });
  const SECRET_CLIENT = () =>
    row({ clientId: 'secret-client', tokenEndpointAuthMethod: 'client_secret_post', jwks: null, clientSecretHash: bcrypt.hashSync(SECRET, 4) });
  const PUBLIC = () => row({ clientId: 'public-client', isPublic: true, tokenEndpointAuthMethod: 'none', jwks: null });

  function build(rows: Row[], payload: Record<string, unknown> = {}, mtls?: Record<string, unknown>) {
    const byId = new Map(rows.map((r) => [r.clientId, r]));
    const lookup = jest.fn(({ where }) => Promise.resolve(byId.get(where.clientId) ?? null));
    const prisma = { oAuthClient: { findFirst: lookup, findUnique: lookup } } as unknown as PrismaService;
    // Document clients are off: these are registered clients, whatever their id looks like.
    const settings = fakeSettings({ CLIENT_ID_METADATA_DOCUMENTS_ENABLED: 'false' });
    const registry = new OAuthClientRegistryService(prisma, {}, settings);
    const jti = { consume: jest.fn(() => Promise.resolve()) };
    const auth = new ClientAuthService(
      registry,
      new ClientAssertionService(prisma, new ClientJwksService({}, settings), jti as never),
      { get: () => ISSUER } as never,
      (mtls ?? { isEnabled: () => false, usesMtls: () => false }) as never,
    );
    const tokens = { revokeToken: jest.fn(() => Promise.resolve()) };
    const verifying = { verifyToken: jest.fn().mockResolvedValue(payload) };
    const introspection = new TokenIntrospectionService(
      verifying as never,
      registry,
      { introspectionClaims: jest.fn().mockResolvedValue(null) } as never,
      {} as never,
      // The caller rule decides the answer (the other mode only records a mismatch).
      fakeSettings({ INTROSPECTION_CALLER_RULE_MODE: 'enforce' }),
    );
    return {
      revocation: new OAuthRevocationController(auth, tokens as never),
      introspect: new OAuthIntrospectionController(auth, introspection),
      tokens,
      verifying,
      jti,
    };
  }

  const assertion = (sub: string, over: { key?: jose.CryptoKey; aud?: string } = {}) =>
    new jose.SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
      .setIssuer(sub)
      .setSubject(sub)
      .setAudience(over.aud ?? ISSUER)
      .setJti(`jti-${Math.random()}`)
      .setExpirationTime('1m')
      .sign(over.key ?? priv);
  const signed = async (sub: string, over: { key?: jose.CryptoKey; aud?: string } = {}) => ({
    client_assertion_type: CLIENT_ASSERTION_TYPE,
    client_assertion: await assertion(sub, over),
  });

  describe('revocation', () => {
    it('revokes its own token with an assertion, and the assertion is spent', async () => {
      const { revocation, tokens, jti } = build([KEY()]);
      await expect(revocation.revoke('rt', { client_id: 'key-client', ...(await signed('key-client')) })).resolves.toEqual({ success: true });
      expect(tokens.revokeToken).toHaveBeenCalledWith('rt', 'key-client');
      expect(jti.consume).toHaveBeenCalledTimes(1);
    });

    it('the client is the one the assertion proves, not one the body names', async () => {
      const { revocation, tokens } = build([KEY(), SECRET_CLIENT()]);
      // No client_id in the body: the assertion says who it is.
      await revocation.revoke('rt', await signed('key-client'));
      expect(tokens.revokeToken).toHaveBeenLastCalledWith('rt', 'key-client');
      // Another client's id beside its own assertion: refused, nothing revoked.
      tokens.revokeToken.mockClear();
      await expect(revocation.revoke('rt', { client_id: 'secret-client', ...(await signed('key-client')) })).rejects.toThrow(/iss\/sub/);
      expect(tokens.revokeToken).not.toHaveBeenCalled();
    });

    it.each([
      ['the issuer', ISSUER, true],
      ['the revocation endpoint', `${ISSUER}/v1/oauth/revoke`, true],
      ['the token endpoint', `${ISSUER}/v1/oauth/token`, true],
      ['the introspection endpoint', `${ISSUER}/v1/oauth/introspect`, false],
      ['another server', 'https://elsewhere.example', false],
    ])('an assertion made out to %s', async (_what, aud, accepted) => {
      const { revocation, tokens } = build([KEY()]);
      const call = revocation.revoke('rt', { client_id: 'key-client', ...(await signed('key-client', { aud })) });
      if (accepted) await expect(call).resolves.toEqual({ success: true });
      else await expect(call).rejects.toThrow(UnauthorizedException);
      expect(tokens.revokeToken).toHaveBeenCalledTimes(accepted ? 1 : 0);
    });

    it('refuses a key client without an assertion, with a wrong key, or with a secret', async () => {
      const { revocation, tokens } = build([KEY()]);
      await expect(revocation.revoke('rt', { client_id: 'key-client' })).rejects.toThrow(/private_key_jwt/);
      await expect(revocation.revoke('rt', { client_id: 'key-client', client_secret: 'unusable' })).rejects.toThrow(UnauthorizedException);
      await expect(revocation.revoke('rt', { client_id: 'key-client', ...(await signed('key-client', { key: other })) })).rejects.toThrow(/signature\/claims invalid/);
      await expect(
        revocation.revoke('rt', { client_id: 'key-client', client_assertion: await assertion('key-client'), client_assertion_type: 'something-else' }),
      ).rejects.toMatchObject({ status: 400 });
      expect(tokens.revokeToken).not.toHaveBeenCalled();
    });

    it('an assertion does not open a client that is registered for a secret, or for none', async () => {
      const { revocation, tokens } = build([SECRET_CLIENT(), PUBLIC()]);
      for (const id of ['secret-client', 'public-client', 'nobody']) {
        await expect(revocation.revoke('rt', { client_id: id, ...(await signed(id)) })).rejects.toThrow(UnauthorizedException);
      }
      expect(tokens.revokeToken).not.toHaveBeenCalled();
    });

    it('a client with a secret, and a public one, revoke as they always did', async () => {
      const { revocation, tokens } = build([SECRET_CLIENT(), PUBLIC()]);
      await revocation.revoke('rt', { client_id: 'secret-client', client_secret: SECRET });
      await revocation.revoke('rt', { client_id: 'public-client' });
      expect(tokens.revokeToken.mock.calls).toEqual([['rt', 'secret-client'], ['rt', 'public-client']]);
      await expect(revocation.revoke('rt', { client_id: 'secret-client', client_secret: 'wrong' })).rejects.toThrow(UnauthorizedException);
      await expect(revocation.revoke('rt', { client_id: 'secret-client' })).rejects.toThrow(/client_secret is required/);
    });
  });

  describe('a client registered for a certificate (RFC 8705)', () => {
    const MTLS = () => row({ clientId: 'mtls-client', tokenEndpointAuthMethod: 'tls_client_auth', jwks: null, clientSecretHash: bcrypt.hashSync(SECRET, 4) });
    const mtls = (client: Row) => ({
      isEnabled: () => true,
      usesMtls: (c: Row) => c.tokenEndpointAuthMethod === 'tls_client_auth',
      presentedCertificate: (req: { cert?: string }) => req.cert ?? null,
      authenticate: jest.fn((id: string, cert: string) =>
        cert === 'its-certificate' && id === client.clientId ? Promise.resolve(client) : Promise.reject(new UnauthorizedException('certificate')),
      ),
    });

    it('revokes with its certificate, and is not accepted with a secret in its place', async () => {
      const client = MTLS();
      const { revocation, tokens } = build([client], {}, mtls(client));
      await revocation.revoke('rt', { client_id: 'mtls-client' }, { cert: 'its-certificate' } as never);
      expect(tokens.revokeToken).toHaveBeenCalledWith('rt', 'mtls-client');
      tokens.revokeToken.mockClear();
      await expect(revocation.revoke('rt', { client_id: 'mtls-client' }, { cert: 'another' } as never)).rejects.toThrow(UnauthorizedException);
      await expect(revocation.revoke('rt', { client_id: 'mtls-client', client_secret: SECRET }, {} as never)).rejects.toThrow(/mTLS/);
      expect(tokens.revokeToken).not.toHaveBeenCalled();
    });
  });

  describe('introspection', () => {
    const issuedTo = (clientId: string, aud = 'https://api.example') => ({ sub: clientId, client_id: clientId, token_use: 'client', aud, exp: NOW + 300 });

    it('is told about a token issued to it', async () => {
      const { introspect } = build([KEY()], issuedTo('key-client'));
      await expect(introspect.introspect('a.jwt', { client_id: 'key-client', ...(await signed('key-client', { aud: `${ISSUER}/v1/oauth/introspect` })) })).resolves.toMatchObject({ active: true, client_id: 'key-client' });
    });

    it('is told nothing about a token issued to another client', async () => {
      const { introspect } = build([KEY(), SECRET_CLIENT()], issuedTo('secret-client'));
      await expect(introspect.introspect('a.jwt', { client_id: 'key-client', ...(await signed('key-client')) })).resolves.toEqual({ active: false });
    });

    it('without a valid assertion the token is not even read', async () => {
      const { introspect, verifying } = build([KEY()], issuedTo('key-client'));
      await expect(introspect.introspect('a.jwt', { client_id: 'key-client' })).rejects.toThrow(/private_key_jwt/);
      await expect(introspect.introspect('a.jwt', { client_id: 'key-client', ...(await signed('key-client', { key: other })) })).rejects.toThrow(UnauthorizedException);
      await expect(introspect.introspect('a.jwt', { client_id: 'key-client', ...(await signed('key-client', { aud: `${ISSUER}/v1/oauth/revoke` })) })).rejects.toThrow(UnauthorizedException);
      expect(verifying.verifyToken).not.toHaveBeenCalled();
    });

    it('a self-registered client is nobody’s resource server: a redirect URI it chose on an origin does not make that origin’s tokens its own', async () => {
      // The token is for https://api.example and was issued to someone else.
      const payload = issuedTo('secret-client', 'https://api.example/mcp');
      const dcr = build([DCR()], payload);
      await expect(dcr.introspect.introspect('a.jwt', { client_id: 'dcr_0123', ...(await signed('dcr_0123')) })).resolves.toEqual({ active: false });
      // The same with a secret, as such a client could always present one.
      const withSecret = build([{ ...DCR(), tokenEndpointAuthMethod: 'client_secret_post', clientSecretHash: bcrypt.hashSync(SECRET, 4) }], payload);
      await expect(withSecret.introspect.introspect('a.jwt', { client_id: 'dcr_0123', client_secret: SECRET })).resolves.toEqual({ active: false });
      // Its own tokens it is still told about.
      const own = build([DCR()], issuedTo('dcr_0123', 'https://api.example/mcp'));
      await expect(own.introspect.introspect('a.jwt', { client_id: 'dcr_0123', ...(await signed('dcr_0123')) })).resolves.toMatchObject({ active: true });
    });

    it('an operator-registered resource server still reads the tokens made out to its own origin, by key or by secret', async () => {
      const payload = issuedTo('secret-client', 'https://partner.example/api');
      const byKey = build([KEY()], payload);
      await expect(byKey.introspect.introspect('a.jwt', { client_id: 'key-client', ...(await signed('key-client')) })).resolves.toMatchObject({ active: true });
      const bySecret = build([{ ...SECRET_CLIENT(), clientId: 'resource-server' }], payload);
      await expect(bySecret.introspect.introspect('a.jwt', { client_id: 'resource-server', client_secret: SECRET })).resolves.toMatchObject({ active: true });
    });
  });
});
