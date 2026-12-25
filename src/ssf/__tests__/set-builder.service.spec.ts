import { ConfigService } from '@nestjs/config';
import { SetBuilderService } from '../set-builder.service';
import { JwksService } from '../../common/jwks.service';
import { CAEP_EVENTS } from '../caep-event-types';
import * as jose from 'jose';

describe('SetBuilderService', () => {
  let privatePem: string;
  let publicKey: jose.CryptoKey;

  beforeAll(async () => {
    const kp = await jose.generateKeyPair('RS256', { extractable: true });
    privatePem = await jose.exportPKCS8(kp.privateKey);
    publicKey = kp.publicKey;
  });

  function build(env: Record<string, string | undefined>): SetBuilderService {
    return new SetBuilderService({ get: (k: string, d?: string) => env[k] ?? d } as unknown as ConfigService);
  }

  it('signs a verifiable SET with the CAEP events claim', async () => {
    const svc = build({ JWT_PRIVATE_KEY: privatePem, JWT_ISSUER: 'https://auth.example.com' });
    const result = await svc.build({
      eventType: CAEP_EVENTS.sessionRevoked,
      subject: 'did:key:zabc',
      audience: ['https://rp.example.com'],
    });
    expect(result).not.toBeNull();

    const { payload, protectedHeader } = await jose.jwtVerify(result!.jwt, publicKey, {
      issuer: 'https://auth.example.com',
      audience: 'https://rp.example.com',
    });
    expect(protectedHeader.typ).toBe('secevent+jwt');
    expect(protectedHeader.kid).toBe('auth-rs256-key-1');
    expect(payload.jti).toBe(result!.jti);
    expect((payload.events as Record<string, unknown>)[CAEP_EVENTS.sessionRevoked]).toBeDefined();
    expect((payload.sub_id as { sub?: string }).sub).toBe('did:key:zabc');
  });

  it('names the key the JWKS publishes as active when the key id is configured', async () => {
    const env = {
      JWT_PRIVATE_KEY: privatePem,
      JWT_PUBLIC_KEY: await jose.exportSPKI(publicKey),
      JWT_ACTIVE_KID: 'auth-rs256-key-2',
      JWT_ISSUER: 'https://auth.example.com',
    };
    const config = { get: (k: string, d?: string) => env[k as keyof typeof env] ?? d } as unknown as ConfigService;
    const jwks = new JwksService(config);
    await jwks.onModuleInit();

    const result = await new SetBuilderService(config).build({
      eventType: CAEP_EVENTS.sessionRevoked,
      subject: 'did:key:zabc',
      audience: ['https://rp.example.com'],
    });

    // A receiver does what RFC 7517 says: picks the published key by `kid`.
    const { kid } = jose.decodeProtectedHeader(result!.jwt);
    expect(kid).toBe('auth-rs256-key-2');
    expect(kid).toBe(jwks.getActiveKid());
    const published = jwks.getJwks().keys.find((k) => k.kid === kid);
    expect(published).toBeDefined();
    await expect(
      jose.jwtVerify(result!.jwt, await jose.importJWK(published!, 'RS256')),
    ).resolves.toBeDefined();
  });

  it('returns null in HS256/dev mode (no private key)', async () => {
    const svc = build({});
    const result = await svc.build({ eventType: CAEP_EVENTS.sessionRevoked, subject: 's', audience: [] });
    expect(result).toBeNull();
  });
});
