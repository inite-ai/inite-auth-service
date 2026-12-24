// jose is ESM-only — stub before imports trigger the chain.
jest.mock('jose', () => jest.requireActual('jose'));

import { createHash } from 'crypto';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import * as jose from 'jose';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { JwtStrategy } from '../../auth/strategies/jwt.strategy';
import { FieldCrypto } from '../../common/field-crypto';
import { JwksService } from '../../common/jwks.service';
import { MetricsService } from '../../common/metrics.service';
import { RedisService } from '../../common/redis.service';
import { requestContext } from '../../common/request-context';
import { SETTINGS_REGISTRY } from '../../common/settings/settings.registry';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { PrismaService } from '../../prisma/prisma.service';
import { DpopRequestService } from '../dpop-request.service';
import { DpopProofError, DpopService } from '../dpop.service';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import type { RefreshProof } from '../refresh-dpop';
import { TokenGrantService } from '../token-grant.service';
import { fakeStore, fixtureUser } from './refresh-store.fixture';

/**
 * Sender-constrained tokens for public clients (RFC 9449, DPoP).
 *
 *  - §5: a valid proof at the token endpoint binds the access token
 *    (`cnf.jkt`, `token_type: DPoP`) and a public client's refresh token; a
 *    bound refresh token needs a proof from the same key every time.
 *  - §7: at this server's own endpoints a bound token needs the DPoP scheme
 *    and a proof over the request and the token; as a bearer token it is
 *    refused (§7.2).
 */

const ISSUER = 'https://auth.example.test';
const TOKEN_URL = `${ISSUER}/v1/oauth/token`;
const USERINFO_URL = `${ISSUER}/v1/oauth/userinfo`;
const SIGNING_SECRET = 'test-only-signing-secret-of-32-chars!';

async function newKey() {
  const { publicKey, privateKey } = await jose.generateKeyPair('ES256', { extractable: true });
  const jwk = await jose.exportJWK(publicKey);
  return { privateKey, jwk, jkt: await jose.calculateJwkThumbprint(jwk) };
}
type Key = Awaited<ReturnType<typeof newKey>>;

let serial = 0;
function proofBy(key: Key, claims: Record<string, unknown> = {}): Promise<string> {
  return new jose.SignJWT({
    htm: 'POST',
    htu: TOKEN_URL,
    jti: `jti-${++serial}`,
    iat: Math.floor(Date.now() / 1000),
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: key.jwk })
    .sign(key.privateKey);
}

const ath = (token: string) => createHash('sha256').update(token).digest('base64url');

function harness(env: Record<string, string> = {}) {
  const seen = new Set<string>();
  const redis = {
    setIfAbsent: async (key: string) => !seen.has(key) && !!seen.add(key),
  } as unknown as RedisService;
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const config = {
    get: (k: string, d?: string) =>
      ({ OIDC_ISSUER: ISSUER, JWT_ISSUER: ISSUER, NODE_ENV: 'production', JWT_SECRET: SIGNING_SECRET })[k] ?? d,
  } as unknown as ConfigService;
  const settings = fakeSettings(env);
  const dpop = new DpopRequestService(
    new DpopService(redis),
    config,
    settings,
    audit as unknown as OAuthAuditService,
    { tokenFailures: { inc: jest.fn() } } as unknown as MetricsService,
  );
  const reasons = () =>
    audit.record.mock.calls.map(([e]) => (e as { metadata?: { reason?: string } }).metadata?.reason);
  return { dpop, audit, config, settings, reasons };
}

const tokenRequest = (proof?: string | string[]): Request =>
  ({
    method: 'POST',
    originalUrl: '/v1/oauth/token',
    protocol: 'https',
    // A Host the deployment is not configured with: never trusted in production.
    headers: { host: 'other.example.test', ...(proof ? { dpop: proof } : {}) },
  }) as unknown as Request;

const publicClient = { clientId: 'inite-cli', isPublic: true };
const confidentialClient = { clientId: 'inite-web', isPublic: false };
const party = (client: { clientId: string; isPublic: boolean }, grantType = 'authorization_code') => ({
  client,
  ctx: { ip: '198.51.100.7', userAgent: 'cli/1.0' },
  grantType,
});

describe('the settings', () => {
  const def = (key: string) => SETTINGS_REGISTRY.find((d) => d.key === key);
  it('DPOP_ENABLED is a flag, on by default', () => {
    expect(def('DPOP_ENABLED')).toMatchObject({ type: 'flag', default: 'true' });
  });
  it('DPOP_REQUIRED_FOR_PUBLIC_CLIENTS is a flag, off by default', () => {
    expect(def('DPOP_REQUIRED_FOR_PUBLIC_CLIENTS')).toMatchObject({ type: 'flag', default: 'false' });
  });
});

describe('a DPoP proof at the token endpoint', () => {
  it('a valid proof is honoured: its key thumbprint is what gets bound', async () => {
    const { dpop } = harness();
    const key = await newKey();
    await expect(
      dpop.tokenRequestProof(tokenRequest(await proofBy(key)), party(publicClient)),
    ).resolves.toEqual({ jkt: key.jkt, honoured: true });
  });

  it('no proof, nothing required: a bearer token as before', async () => {
    const { dpop, audit } = harness();
    await expect(dpop.tokenRequestProof(tokenRequest(), party(publicClient))).resolves.toEqual({
      honoured: true,
    });
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    ['a replayed jti', 'replayed', async (key: Key) => proofBy(key, { jti: 'fixed' }), true],
    ['another endpoint in htu', 'htu', (key: Key) => proofBy(key, { htu: `${ISSUER}/v1/oauth/revoke` }), false],
    ['the request’s own Host in htu', 'htu', (key: Key) => proofBy(key, { htu: 'https://other.example.test/v1/oauth/token' }), false],
    ['another method in htm', 'htm', (key: Key) => proofBy(key, { htm: 'GET' }), false],
    ['a stale iat', 'iat', (key: Key) => proofBy(key, { iat: Math.floor(Date.now() / 1000) - 600 }), false],
  ])('%s is refused as invalid_dpop_proof and audited by reason, without the proof', async (_n, reason, make, twice) => {
    const { dpop, audit, reasons } = harness();
    const key = await newKey();
    const proof = await make(key);
    if (twice) await dpop.tokenRequestProof(tokenRequest(proof), party(publicClient));
    const error = await dpop
      .tokenRequestProof(tokenRequest(proof), party(publicClient))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DpopProofError);
    expect((error as DpopProofError).getStatus()).toBe(400);
    expect((error as DpopProofError).message).toMatch(/^DPoP proof/); // → invalid_dpop_proof (oauth-errors.ts)
    expect(reasons()).toEqual([reason]);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'token.failed.dpop_invalid', clientId: 'inite-cli', success: false }),
    );
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain(proof);
  });

  it('two DPoP header fields are refused', async () => {
    const { dpop, reasons } = harness();
    const key = await newKey();
    await expect(
      dpop.tokenRequestProof(tokenRequest([await proofBy(key), await proofBy(key)]), party(publicClient)),
    ).rejects.toBeInstanceOf(DpopProofError);
    expect(reasons()).toEqual(['malformed']);
  });

  describe('DPOP_REQUIRED_FOR_PUBLIC_CLIENTS on', () => {
    const on = { DPOP_REQUIRED_FOR_PUBLIC_CLIENTS: 'true' };
    it('a public client without a proof gets no token', async () => {
      const { dpop, reasons } = harness(on);
      await expect(dpop.tokenRequestProof(tokenRequest(), party(publicClient))).rejects.toMatchObject({
        reason: 'missing',
      });
      expect(reasons()).toEqual(['missing']);
    });
    it('a confidential client is not asked', async () => {
      const { dpop } = harness(on);
      await expect(dpop.tokenRequestProof(tokenRequest(), party(confidentialClient))).resolves.toEqual({
        honoured: true,
      });
    });
  });

  describe('DPOP_ENABLED off', () => {
    const off = { DPOP_ENABLED: 'false', DPOP_REQUIRED_FOR_PUBLIC_CLIENTS: 'true' };
    it('a proof on a new grant is not honoured, and none is required', async () => {
      const { dpop } = harness(off);
      const key = await newKey();
      await expect(
        dpop.tokenRequestProof(tokenRequest(await proofBy(key)), party(publicClient)),
      ).resolves.toEqual({ honoured: false });
      await expect(dpop.tokenRequestProof(tokenRequest(), party(publicClient))).resolves.toEqual({
        honoured: false,
      });
    });
    it('a refresh still has its proof validated, for a token that is already bound', async () => {
      const { dpop } = harness(off);
      const key = await newKey();
      await expect(
        dpop.tokenRequestProof(tokenRequest(await proofBy(key)), party(publicClient, 'refresh_token')),
      ).resolves.toEqual({ jkt: key.jkt, honoured: false });
    });
  });
});

describe('what a proven key binds', () => {
  let store: ReturnType<typeof fakeStore>;
  let audit: { record: jest.Mock };
  let issuer: OAuthTokenIssuerService;
  const jwt = new JwtService({ secret: SIGNING_SECRET });

  const build = (isPublic: boolean) => {
    store = fakeStore();
    store.oAuthClient.findUnique = async () => ({ companyId: null, isPublic }) as never;
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    const config = {
      get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')),
    } as unknown as ConfigService;
    issuer = new OAuthTokenIssuerService(
      store as unknown as PrismaService,
      jwt,
      config,
      fakeSettings({}),
      undefined,
      undefined,
      undefined,
      audit as unknown as OAuthAuditService,
      FieldCrypto.fromEnv('test-only-field-encryption-key'),
    );
  };

  const DEVICE = { requestId: 'r', ip: '198.51.100.7', userAgent: 'cli/1.0' };
  const signIn = (dpopJkt?: string) =>
    requestContext.run(DEVICE, () =>
      issuer.generateTokens({ user: fixtureUser, clientId: 'cli', scope: 'openid', dpopJkt }),
    );
  const refresh = (token: string, proof?: RefreshProof) =>
    requestContext.run(DEVICE, () =>
      issuer.refreshAccessToken(token, 'cli', { clientId: 'cli', allowedScopes: ['openid'], isPublic: true } as never, proof),
    );
  const cnfOf = (accessToken: string) => (jwt.decode(accessToken) as { cnf?: { jkt?: string } }).cnf;
  const errorOf = async (p: Promise<unknown>) => {
    const e = (await p.catch((x: unknown) => x)) as BadRequestException;
    expect(e).toBeInstanceOf(BadRequestException);
    return e;
  };

  describe('a public client', () => {
    beforeEach(() => build(true));

    it('with a proof: access token carries cnf.jkt, token_type is DPoP, the refresh token is bound', async () => {
      const tokens = await signIn('KEY-A');
      expect(cnfOf(tokens.accessToken)).toEqual({ jkt: 'KEY-A' });
      expect(tokens.tokenType).toBe('DPoP');
      expect(store.rows[0]!.dpopJkt).toBe('KEY-A');
      // The id_token is not an access token and carries no confirmation.
      expect(cnfOf(tokens.idToken)).toBeUndefined();
    });

    it('without a proof: a bearer token and an unbound refresh token, as before', async () => {
      const tokens = await signIn();
      expect(cnfOf(tokens.accessToken)).toBeUndefined();
      expect(tokens.tokenType).toBeUndefined();
      expect(store.rows[0]!.dpopJkt).toBeNull();
    });

    it('a bound refresh token rotates with a proof from the same key, and the family stays bound', async () => {
      const first = await signIn('KEY-A');
      const second = await refresh(first.refreshToken, { jkt: 'KEY-A', honoured: true });
      expect(second.tokenType).toBe('DPoP');
      expect(cnfOf(second.accessToken)).toEqual({ jkt: 'KEY-A' });
      expect(store.rows.map((r) => r.dpopJkt)).toEqual(['KEY-A', 'KEY-A']);
      const third = await refresh(second.refreshToken, { jkt: 'KEY-A', honoured: true });
      expect(cnfOf(third.accessToken)).toEqual({ jkt: 'KEY-A' });
    });

    it('a bound refresh token without a proof is refused: invalid_dpop_proof, nothing rotated or revoked', async () => {
      const first = await signIn('KEY-A');
      const e = await errorOf(refresh(first.refreshToken));
      expect(e).toBeInstanceOf(DpopProofError);
      expect(e.message).toMatch(/^DPoP proof/);
      expect(store.rows).toHaveLength(1);
      expect(store.rows[0]!.revoked).toBe(false);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'token.failed.dpop_binding', metadata: expect.objectContaining({ reason: 'missing' }) }),
      );
    });

    it('a bound refresh token with a valid proof from another key is refused: invalid_grant', async () => {
      const first = await signIn('KEY-A');
      const e = await errorOf(refresh(first.refreshToken, { jkt: 'KEY-B', honoured: true }));
      expect(e.getResponse()).toMatchObject({ error: 'invalid_grant' });
      expect(store.rows).toHaveLength(1);
      expect(store.rows[0]!.revoked).toBe(false);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'token.failed.dpop_binding',
          metadata: expect.objectContaining({ reason: 'key_mismatch' }),
        }),
      );
      // The holder of the key is not locked out by the attempt.
      await expect(refresh(first.refreshToken, { jkt: 'KEY-A', honoured: true })).resolves.toBeDefined();
    });

    it('the pair kept for the reuse grace is not handed to a replay without the key', async () => {
      const first = await signIn('KEY-A');
      await refresh(first.refreshToken, { jkt: 'KEY-A', honoured: true });
      await errorOf(refresh(first.refreshToken));
      await errorOf(refresh(first.refreshToken, { jkt: 'KEY-B', honoured: true }));
      // Neither attempt reached theft detection: the live child is intact.
      expect(store.rows.filter((r) => !r.revoked)).toHaveLength(1);
      const replay = await refresh(first.refreshToken, { jkt: 'KEY-A', honoured: true });
      expect(replay.tokenType).toBe('DPoP');
    });

    it('a family issued without a key becomes bound at the first refresh that proves one', async () => {
      const first = await signIn();
      const second = await refresh(first.refreshToken, { jkt: 'KEY-A', honoured: true });
      expect(cnfOf(second.accessToken)).toEqual({ jkt: 'KEY-A' });
      expect(store.rows[1]!.dpopJkt).toBe('KEY-A');
      await errorOf(refresh(second.refreshToken));
    });

    it('DPOP_ENABLED off: a bound family keeps its key, an unbound one is not bound by a proof', async () => {
      const bound = await signIn('KEY-A');
      const next = await refresh(bound.refreshToken, { jkt: 'KEY-A', honoured: false });
      expect(cnfOf(next.accessToken)).toEqual({ jkt: 'KEY-A' });
      await errorOf(refresh(next.refreshToken, { honoured: false }));

      build(true);
      const plain = await signIn();
      const stillPlain = await refresh(plain.refreshToken, { jkt: 'KEY-A', honoured: false });
      expect(cnfOf(stillPlain.accessToken)).toBeUndefined();
      expect(store.rows[1]!.dpopJkt).toBeNull();
    });
  });

  describe('a confidential client (RFC 9449 §5: its refresh tokens are not bound)', () => {
    beforeEach(() => build(false));

    it('the access token is bound to the proven key, the refresh token is not', async () => {
      const tokens = await signIn('KEY-A');
      expect(cnfOf(tokens.accessToken)).toEqual({ jkt: 'KEY-A' });
      expect(store.rows[0]!.dpopJkt).toBeNull();
      const next = await refresh(tokens.refreshToken);
      expect(cnfOf(next.accessToken)).toBeUndefined();
    });
  });

  it('the token response says DPoP for a bound access token and Bearer otherwise', () => {
    const grants = new (TokenGrantService as unknown as new () => TokenGrantService)();
    const pair = { accessToken: 'a', refreshToken: 'r', idToken: 'i', expiresIn: 600, scope: 'openid' };
    expect(grants.toTokenResponse({ ...pair, tokenType: 'DPoP' }).token_type).toBe('DPoP');
    expect(grants.toTokenResponse(pair).token_type).toBe('Bearer');
  });
});

describe('a bound access token at this server’s own endpoints', () => {
  const jwt = new JwtService({ secret: SIGNING_SECRET, signOptions: { issuer: ISSUER } });
  const person = { id: 'u1', did: 'did:key:u1', email: 'a@b.test', metadata: {} };

  // The strategy verifies with the test secret (HS256 is refused in production);
  // the DPoP check keeps the production configuration of the harness.
  const strategyConfig = {
    get: (k: string, d?: string) => ({ JWT_SECRET: SIGNING_SECRET, JWT_ISSUER: ISSUER })[k] ?? d,
  } as unknown as ConfigService;

  function setup() {
    const h = harness();
    const strategy = new JwtStrategy(
      { validateUser: async () => person } as never,
      strategyConfig,
      {} as JwksService,
      h.settings,
      undefined,
      h.dpop,
    );
    return { ...h, strategy };
  }

  const claims = (jkt?: string) => ({
    sub: person.did,
    userId: person.id,
    client_id: 'inite-cli',
    aud: 'inite-cli',
    scope: 'openid',
    ...(jkt ? { cnf: { jkt } } : {}),
  });

  const res = () => ({ setHeader: jest.fn() });
  const userinfo = (authorization: string, proof?: string, response = res()): Request =>
    ({
      method: 'GET',
      originalUrl: '/v1/oauth/userinfo?x=1',
      path: '/v1/oauth/userinfo',
      protocol: 'https',
      ip: '198.51.100.7',
      headers: { host: 'other.example.test', authorization, ...(proof ? { dpop: proof } : {}) },
      res: response,
    }) as unknown as Request;
  const proofFor = (key: Key, token: string, extra: Record<string, unknown> = {}) =>
    proofBy(key, { htm: 'GET', htu: USERINFO_URL, ath: ath(token), ...extra });

  it('DPoP scheme with a proof over this request and this token: accepted', async () => {
    const { strategy } = setup();
    const key = await newKey();
    const token = jwt.sign(claims(key.jkt));
    await expect(
      strategy.validate(userinfo(`DPoP ${token}`, await proofFor(key, token)), claims(key.jkt)),
    ).resolves.toMatchObject({ kind: 'user', userId: 'u1', tokenUse: 'access' });
  });

  it('presented as a bearer token: refused (RFC 9449 §7.2), audited as bearer_downgrade', async () => {
    const { strategy, reasons, audit } = setup();
    const key = await newKey();
    const token = jwt.sign(claims(key.jkt));
    const response = res();
    await expect(
      strategy.validate(userinfo(`Bearer ${token}`, undefined, response), claims(key.jkt)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    // A proof alongside does not make the Bearer scheme acceptable either.
    await expect(
      strategy.validate(userinfo(`Bearer ${token}`, await proofFor(key, token)), claims(key.jkt)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(reasons()).toEqual(['bearer_downgrade', 'bearer_downgrade']);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'resource.failed.dpop', clientId: 'inite-cli', success: false }),
    );
    expect(response.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      expect.stringMatching(/^DPoP error="invalid_token", algs="ES256 /),
    );
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain(token);
  });

  it.each([
    ['no proof', 'missing', async () => undefined],
    ['a proof from another key', 'key_mismatch', async (_k: Key, t: string) => proofFor(await newKey(), t)],
    ['a proof for another token (ath)', 'ath', (k: Key) => proofFor(k, 'another.access.token')],
    ['a proof without ath', 'ath', (k: Key) => proofBy(k, { htm: 'GET', htu: USERINFO_URL })],
    ['a proof for another method', 'htm', (k: Key, t: string) => proofFor(k, t, { htm: 'POST' })],
    ['a proof made for the token endpoint', 'htu', (k: Key, t: string) => proofFor(k, t, { htu: TOKEN_URL })],
    ['a stale proof', 'iat', (k: Key, t: string) => proofFor(k, t, { iat: Math.floor(Date.now() / 1000) - 600 })],
  ])('DPoP scheme with %s: refused', async (_n, reason, make) => {
    const { strategy, reasons } = setup();
    const key = await newKey();
    const token = jwt.sign(claims(key.jkt));
    await expect(
      strategy.validate(userinfo(`DPoP ${token}`, await make(key, token)), claims(key.jkt)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(reasons()).toEqual([reason]);
  });

  it('a proof is good for one request', async () => {
    const { strategy, reasons } = setup();
    const key = await newKey();
    const token = jwt.sign(claims(key.jkt));
    const proof = await proofFor(key, token);
    await strategy.validate(userinfo(`DPoP ${token}`, proof), claims(key.jkt));
    await expect(
      strategy.validate(userinfo(`DPoP ${token}`, proof), claims(key.jkt)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(reasons()).toEqual(['replayed']);
  });

  it('a token that is not bound: Bearer as before, the DPoP scheme refused', async () => {
    const { strategy, reasons } = setup();
    const key = await newKey();
    const token = jwt.sign(claims());
    await expect(strategy.validate(userinfo(`Bearer ${token}`), claims())).resolves.toMatchObject({
      kind: 'user',
    });
    await expect(
      strategy.validate(userinfo(`DPoP ${token}`, await proofFor(key, token)), claims()),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(reasons()).toEqual(['not_bound']);
  });

  it('a strategy built without the DPoP check refuses a bound token outright', async () => {
    const { settings } = harness();
    const bare = new JwtStrategy({ validateUser: async () => person } as never, strategyConfig, {} as JwksService, settings);
    await expect(bare.validate(userinfo('Bearer t'), claims('KEY-A'))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(bare.validate(userinfo('Bearer t'), claims())).resolves.toMatchObject({ kind: 'user' });
  });
});
