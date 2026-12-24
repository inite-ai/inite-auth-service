// jose is ESM-only — stub before imports trigger the chain.
jest.mock('jose', () => jest.requireActual('jose'));

import { Test, TestingModule } from '@nestjs/testing';
import * as jose from 'jose';
import { DpopProofError, DpopService } from '../dpop.service';
import { RedisService } from '../../common/redis.service';
import { createHash } from 'crypto';

const URL_UNDER_TEST = 'https://auth.inite.ai/v1/oauth/token';

async function buildKey(alg: 'ES256' | 'EdDSA' = 'ES256') {
  const { publicKey, privateKey } = await jose.generateKeyPair(alg, {
    extractable: true,
  });
  const publicJwk = await jose.exportJWK(publicKey);
  return { publicKey, privateKey, publicJwk, alg };
}

async function signProof(opts: {
  privateKey: jose.CryptoKey;
  publicJwk: jose.JWK;
  alg: string;
  htu?: string;
  htm?: string;
  iat?: number;
  jti?: string;
  ath?: string;
}): Promise<string> {
  return new jose.SignJWT({
    ...(opts.ath ? { ath: opts.ath } : {}),
    htu: opts.htu ?? URL_UNDER_TEST,
    htm: opts.htm ?? 'POST',
    iat: opts.iat,
    jti: opts.jti ?? `jti-${Math.random().toString(36).slice(2)}`,
  })
    .setProtectedHeader({
      alg: opts.alg,
      typ: 'dpop+jwt',
      jwk: opts.publicJwk,
    })
    .setIssuedAt(opts.iat ?? Math.floor(Date.now() / 1000))
    .sign(opts.privateKey);
}

describe('DpopService', () => {
  let svc: DpopService;
  let redis: { setIfAbsent: jest.Mock };

  beforeEach(async () => {
    // SET NX as Redis does it: true the first time a key is seen.
    const seen = new Set<string>();
    redis = {
      setIfAbsent: jest.fn(async (key: string) => !seen.has(key) && !!seen.add(key)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DpopService,
        { provide: RedisService, useValue: redis },
      ],
    }).compile();

    svc = module.get<DpopService>(DpopService);
  });

  it('accepts a well-formed ES256 proof and returns the jkt', async () => {
    const k = await buildKey('ES256');
    const proof = await signProof({
      privateKey: k.privateKey,
      publicJwk: k.publicJwk,
      alg: k.alg,
    });
    const expectedJkt = await jose.calculateJwkThumbprint(k.publicJwk);

    const result = await svc.validate(proof, 'POST', URL_UNDER_TEST);
    expect(result.jkt).toBe(expectedJkt);
    expect(result.alg).toBe('ES256');
    expect(redis.setIfAbsent).toHaveBeenCalledTimes(1);
    // Only a digest of the jti is stored, with a TTL past the iat window.
    const [key, , ttl] = redis.setIfAbsent.mock.calls[0];
    expect(key).toMatch(new RegExp(`^dpop:jti:${expectedJkt}:[A-Za-z0-9_-]{43}$`));
    expect(ttl).toBeGreaterThan(120);
  });

  it('accepts EdDSA proofs', async () => {
    const k = await buildKey('EdDSA');
    const proof = await signProof({
      privateKey: k.privateKey,
      publicJwk: k.publicJwk,
      alg: k.alg,
    });
    const result = await svc.validate(proof, 'POST', URL_UNDER_TEST);
    expect(result.alg).toBe('EdDSA');
  });

  it('rejects RS256 (alg not in allow-list)', async () => {
    const k = await buildKey('ES256');
    // Hand-craft a proof claiming RS256 — verification would fail
    // anyway, but the alg check trips first.
    const fauxProof = await new jose.SignJWT({
      htu: URL_UNDER_TEST,
      htm: 'POST',
      jti: 'x',
    })
      .setProtectedHeader({ alg: k.alg, typ: 'dpop+jwt', jwk: k.publicJwk })
      .setIssuedAt()
      .sign(k.privateKey);
    // Tamper alg header in the proof payload header
    const parts = fauxProof.split('.');
    const newHeader = Buffer.from(
      JSON.stringify({ alg: 'RS256', typ: 'dpop+jwt', jwk: k.publicJwk }),
    ).toString('base64url');
    const tampered = [newHeader, parts[1], parts[2]].join('.');

    await expect(
      svc.validate(tampered, 'POST', URL_UNDER_TEST),
    ).rejects.toThrow(/alg.*not allowed/);
  });

  it('rejects proofs with the wrong typ header', async () => {
    const k = await buildKey('ES256');
    const jwt = await new jose.SignJWT({ htu: URL_UNDER_TEST, htm: 'POST', jti: 'x' })
      .setProtectedHeader({ alg: 'ES256', typ: 'JWT', jwk: k.publicJwk })
      .setIssuedAt()
      .sign(k.privateKey);
    await expect(
      svc.validate(jwt, 'POST', URL_UNDER_TEST),
    ).rejects.toThrow(/typ must be dpop\+jwt/);
  });

  it('rejects proofs with a private-key jwk in the header', async () => {
    const k = await buildKey('ES256');
    const fauxJwk = { ...k.publicJwk, d: 'not-allowed' };
    const proof = await new jose.SignJWT({
      htu: URL_UNDER_TEST,
      htm: 'POST',
      jti: 'x',
    })
      .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: fauxJwk })
      .setIssuedAt()
      .sign(k.privateKey);
    await expect(
      svc.validate(proof, 'POST', URL_UNDER_TEST),
    ).rejects.toThrow(/must not contain private/);
  });

  it('rejects proofs with htm mismatch', async () => {
    const k = await buildKey('ES256');
    const proof = await signProof({
      privateKey: k.privateKey,
      publicJwk: k.publicJwk,
      alg: k.alg,
      htm: 'GET',
    });
    await expect(
      svc.validate(proof, 'POST', URL_UNDER_TEST),
    ).rejects.toThrow(/htm mismatch/);
  });

  it('rejects proofs with htu mismatch', async () => {
    const k = await buildKey('ES256');
    const proof = await signProof({
      privateKey: k.privateKey,
      publicJwk: k.publicJwk,
      alg: k.alg,
      htu: 'https://attacker.example.com/v1/oauth/token',
    });
    await expect(
      svc.validate(proof, 'POST', URL_UNDER_TEST),
    ).rejects.toThrow(/htu mismatch/);
  });

  it('rejects proofs older than the freshness window', async () => {
    const k = await buildKey('ES256');
    const proof = await signProof({
      privateKey: k.privateKey,
      publicJwk: k.publicJwk,
      alg: k.alg,
      iat: Math.floor(Date.now() / 1000) - 120, // 2 min old
    });
    await expect(
      svc.validate(proof, 'POST', URL_UNDER_TEST),
    ).rejects.toThrow(/iat outside freshness window/);
  });

  it('rejects replays — second use of the same jti fails', async () => {
    const k = await buildKey('ES256');
    const proof = await signProof({
      privateKey: k.privateKey,
      publicJwk: k.publicJwk,
      alg: k.alg,
      jti: 'fixed-jti-1',
    });

    await svc.validate(proof, 'POST', URL_UNDER_TEST);
    await expect(svc.validate(proof, 'POST', URL_UNDER_TEST)).rejects.toMatchObject({
      reason: 'replayed',
    });
  });

  it('the same jti under another key is a different proof', async () => {
    const a = await buildKey('ES256');
    const b = await buildKey('ES256');
    await svc.validate(
      await signProof({ privateKey: a.privateKey, publicJwk: a.publicJwk, alg: a.alg, jti: 'same' }),
      'POST',
      URL_UNDER_TEST,
    );
    await expect(
      svc.validate(
        await signProof({ privateKey: b.privateKey, publicJwk: b.publicJwk, alg: b.alg, jti: 'same' }),
        'POST',
        URL_UNDER_TEST,
      ),
    ).resolves.toMatchObject({ alg: 'ES256' });
  });

  it('rejects proofs signed by a different key than the embedded jwk', async () => {
    const realKey = await buildKey('ES256');
    const attackerKey = await buildKey('ES256');
    // Sign with attackerKey but advertise realKey's public jwk
    const proof = await new jose.SignJWT({
      htu: URL_UNDER_TEST,
      htm: 'POST',
      jti: 'x',
    })
      .setProtectedHeader({
        alg: 'ES256',
        typ: 'dpop+jwt',
        jwk: realKey.publicJwk,
      })
      .setIssuedAt()
      .sign(attackerKey.privateKey);

    await expect(svc.validate(proof, 'POST', URL_UNDER_TEST)).rejects.toMatchObject({
      reason: 'signature',
    });
  });

  it('htu comparison ignores port omission on https', async () => {
    const k = await buildKey('ES256');
    const proof = await signProof({
      privateKey: k.privateKey,
      publicJwk: k.publicJwk,
      alg: k.alg,
      htu: 'https://auth.inite.ai:443/v1/oauth/token',
    });
    const r = await svc.validate(proof, 'POST', URL_UNDER_TEST);
    expect(r.jkt).toBeTruthy();
  });
  it('every failure is a DpopProofError: a 400 whose message never contains the proof', async () => {
    const k = await buildKey('ES256');
    const proof = await signProof({ privateKey: k.privateKey, publicJwk: k.publicJwk, alg: k.alg, htm: 'GET' });
    const error = await svc.validate(proof, 'POST', URL_UNDER_TEST).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DpopProofError);
    expect((error as DpopProofError).getStatus()).toBe(400);
    expect((error as DpopProofError).message).toMatch(/^DPoP proof: /);
    expect((error as DpopProofError).message).not.toContain(proof.split('.')[2]);
  });

  it('rejects an iat in the future beyond the window', async () => {
    const k = await buildKey('ES256');
    const proof = await signProof({
      privateKey: k.privateKey,
      publicJwk: k.publicJwk,
      alg: k.alg,
      iat: Math.floor(Date.now() / 1000) + 300,
    });
    await expect(svc.validate(proof, 'POST', URL_UNDER_TEST)).rejects.toMatchObject({ reason: 'iat' });
  });

  it('rejects two DPoP header fields (joined by a comma) and an oversized value', async () => {
    const k = await buildKey('ES256');
    const proof = await signProof({ privateKey: k.privateKey, publicJwk: k.publicJwk, alg: k.alg });
    await expect(svc.validate(`${proof},${proof}`, 'POST', URL_UNDER_TEST)).rejects.toMatchObject({
      reason: 'malformed',
    });
    await expect(svc.validate('a'.repeat(5000), 'POST', URL_UNDER_TEST)).rejects.toMatchObject({
      reason: 'malformed',
    });
    expect(redis.setIfAbsent).not.toHaveBeenCalled();
  });

  it('rejects a symmetric key and RSA private members in the jwk header', async () => {
    const k = await buildKey('ES256');
    const sign = (jwk: jose.JWK) =>
      new jose.SignJWT({ htu: URL_UNDER_TEST, htm: 'POST', jti: 'x' })
        .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk })
        .setIssuedAt()
        .sign(k.privateKey);
    await expect(
      svc.validate(await sign({ kty: 'oct', k: 'c2VjcmV0' }), 'POST', URL_UNDER_TEST),
    ).rejects.toMatchObject({ reason: 'jwk' });
    await expect(
      svc.validate(await sign({ ...k.publicJwk, p: 'x' }), 'POST', URL_UNDER_TEST),
    ).rejects.toMatchObject({ reason: 'jwk' });
  });

  it('accepts the URL under any of the names the request is known by', async () => {
    const k = await buildKey('ES256');
    const proof = await signProof({ privateKey: k.privateKey, publicJwk: k.publicJwk, alg: k.alg });
    await expect(
      svc.validate(proof, 'POST', ['https://mtls.auth.inite.ai/v1/oauth/token', URL_UNDER_TEST]),
    ).resolves.toMatchObject({ alg: 'ES256' });
  });

  describe('at a protected resource (RFC 9449 §4.3 item 12)', () => {
    const RESOURCE = 'https://auth.inite.ai/v1/oauth/userinfo';
    const accessToken = 'header.payload.signature';
    const ath = createHash('sha256').update(accessToken).digest('base64url');

    it('accepts a proof whose ath is the hash of the token and whose key is the bound one', async () => {
      const k = await buildKey('ES256');
      const expectedJkt = await jose.calculateJwkThumbprint(k.publicJwk);
      const proof = await signProof({
        privateKey: k.privateKey, publicJwk: k.publicJwk, alg: k.alg, htm: 'GET', htu: RESOURCE, ath,
      });
      await expect(
        svc.validate(proof, 'GET', RESOURCE, { accessToken, expectedJkt }),
      ).resolves.toMatchObject({ jkt: expectedJkt });
    });

    it('rejects a proof without ath, or with the ath of another token', async () => {
      const k = await buildKey('ES256');
      const expectedJkt = await jose.calculateJwkThumbprint(k.publicJwk);
      const none = await signProof({
        privateKey: k.privateKey, publicJwk: k.publicJwk, alg: k.alg, htm: 'GET', htu: RESOURCE,
      });
      const other = await signProof({
        privateKey: k.privateKey, publicJwk: k.publicJwk, alg: k.alg, htm: 'GET', htu: RESOURCE,
        ath: createHash('sha256').update('another.access.token').digest('base64url'),
      });
      for (const proof of [none, other]) {
        await expect(
          svc.validate(proof, 'GET', RESOURCE, { accessToken, expectedJkt }),
        ).rejects.toMatchObject({ reason: 'ath' });
      }
    });

    it('rejects a valid proof from a key the token is not bound to', async () => {
      const bound = await buildKey('ES256');
      const other = await buildKey('ES256');
      const proof = await signProof({
        privateKey: other.privateKey, publicJwk: other.publicJwk, alg: other.alg, htm: 'GET', htu: RESOURCE, ath,
      });
      await expect(
        svc.validate(proof, 'GET', RESOURCE, {
          accessToken,
          expectedJkt: await jose.calculateJwkThumbprint(bound.publicJwk),
        }),
      ).rejects.toMatchObject({ reason: 'key_mismatch' });
      // A refused proof does not use up its jti.
      expect(redis.setIfAbsent).not.toHaveBeenCalled();
    });
  });
});
