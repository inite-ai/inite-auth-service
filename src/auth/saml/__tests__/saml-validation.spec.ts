import { ConfigService } from '@nestjs/config';
import { SamlService } from '../saml.service';
import { RedisService } from '../../../common/redis.service';
import { fakeSettings } from '../../../common/settings/settings.test-fixture';
import { BASE, connection, samlResponse, sharedRedis } from './saml-idp';

/**
 * SAML assertion validation: the security core. The responses are signed at
 * test time by a key made for the run (saml-idp.ts), each for a request the
 * service under test sent, so what is refused is refused for the reason the
 * test names and not for a missing InResponseTo.
 */
function serviceOn(redis: RedisService): SamlService {
  const env: Record<string, string> = { SAML_ENABLED: 'true', OIDC_ISSUER: BASE };
  const config = { get: (k: string) => env[k] } as unknown as ConfigService;
  return new SamlService(config, fakeSettings(env), redis);
}

const trusted = connection();

async function started(svc: SamlService, conn = trusted): Promise<string> {
  return (await svc.authorizeUrl(conn, '/')).requestId;
}

describe('SamlService: assertion validation', () => {
  let svc: SamlService;
  beforeEach(() => {
    svc = serviceOn(sharedRedis());
  });

  it('accepts a validly IdP-signed answer to its own request', async () => {
    const id = await started(svc);
    const { profile, requestId } = await svc.validate(trusted, samlResponse({ inResponseTo: id }));
    expect(profile.nameID).toBe('alice@acme.test');
    expect(requestId).toBe(id);
  });

  it('maps the assertion to a NormalizedProfile (verified email, per-connection provider)', async () => {
    const { profile } = await svc.validate(
      trusted,
      samlResponse({ inResponseTo: await started(svc) }),
    );
    expect(svc.toNormalizedProfile(trusted, profile)).toMatchObject({
      provider: 'saml:acme',
      subject: 'alice@acme.test',
      email: 'alice@acme.test',
      emailVerified: true,
      displayName: 'Alice Acme',
    });
  });

  it('rejects a signature-wrapping (XSW) response', async () => {
    const response = samlResponse({ inResponseTo: await started(svc), wrapped: true });
    await expect(svc.validate(trusted, response)).rejects.toThrow('multiple assertions');
  });

  it('rejects an unsigned assertion (wantAssertionsSigned)', async () => {
    const response = samlResponse({ inResponseTo: await started(svc), signed: false });
    await expect(svc.validate(trusted, response)).rejects.toThrow('Invalid signature');
  });

  it('rejects an assertion signed by a key the connection does not trust', async () => {
    const response = samlResponse({ inResponseTo: await started(svc), signed: 'stranger' });
    await expect(svc.validate(trusted, response)).rejects.toThrow('Invalid signature');
  });

  it('rejects a malformed SAMLResponse', async () => {
    await expect(svc.validate(trusted, 'not-valid-base64-xml')).rejects.toThrow();
  });
});

/**
 * A response is an answer to a request this server sent, whichever instance
 * sent it; nothing else signs anybody in.
 */
describe('SamlService: only an answer to its own request, once', () => {
  it('a request started on one instance is answered on another that shares the store', async () => {
    const redis = sharedRedis();
    const [a, b] = [serviceOn(redis), serviceOn(redis)];
    const id = await started(a);
    const { profile } = await b.validate(trusted, samlResponse({ inResponseTo: id }));
    expect(profile.nameID).toBe('alice@acme.test');
  });

  it('an instance that does not share the store refuses the answer', async () => {
    const id = await started(serviceOn(sharedRedis()));
    await expect(
      serviceOn(sharedRedis()).validate(trusted, samlResponse({ inResponseTo: id })),
    ).rejects.toThrow('InResponseTo is not valid');
  });

  it('an unsolicited (IdP-initiated) response is refused, however well signed', async () => {
    const svc = serviceOn(sharedRedis());
    await started(svc);
    await expect(svc.validate(trusted, samlResponse())).rejects.toThrow('InResponseTo is missing');
  });

  it('a response naming a request nobody sent is refused', async () => {
    const svc = serviceOn(sharedRedis());
    await expect(svc.validate(trusted, samlResponse({ inResponseTo: '_made_up' }))).rejects.toThrow(
      'InResponseTo is not valid',
    );
  });

  it("a request of one connection is not answered through another's", async () => {
    const svc = serviceOn(sharedRedis());
    const id = await started(svc, connection({ id: 'c2' }));
    await expect(svc.validate(trusted, samlResponse({ inResponseTo: id }))).rejects.toThrow(
      'InResponseTo is not valid',
    );
  });

  it('the same response presented twice is refused the second time', async () => {
    const redis = sharedRedis();
    const [a, b] = [serviceOn(redis), serviceOn(redis)];
    const response = samlResponse({ inResponseTo: await started(a) });
    await a.validate(trusted, response);
    await expect(b.validate(trusted, response)).rejects.toThrow('InResponseTo is not valid');
  });

  it('an assertion id seen before is refused even in an answer to a fresh request', async () => {
    const redis = sharedRedis();
    const [a, b] = [serviceOn(redis), serviceOn(redis)];
    await a.validate(
      trusted,
      samlResponse({ inResponseTo: await started(a), assertionId: '_same' }),
    );
    const again = samlResponse({ inResponseTo: await started(b), assertionId: '_same' });
    await expect(b.validate(trusted, again)).rejects.toThrow('already used');
  });

  it('of two instances given the same response at once, one accepts it', async () => {
    const redis = sharedRedis();
    const response = samlResponse({ inResponseTo: await started(serviceOn(redis)) });
    const results = await Promise.allSettled([
      serviceOn(redis).validate(trusted, response),
      serviceOn(redis).validate(trusted, response),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
});
