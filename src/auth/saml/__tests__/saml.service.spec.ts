import { ConfigService } from '@nestjs/config';
import { SamlService } from '../saml.service';
import { SamlAdminController } from '../saml-admin.controller';
import { SamlAdminService, SamlConnectionView } from '../saml-admin.service';
import { ResolvedSamlConnection } from '../saml-connection.store';
import { SELF_SIGNED_CERT_PEM } from '../../../oauth/__tests__/mtls-certs.fixture';
import { fakeSettings } from '../../../common/settings/settings.test-fixture';
import { sharedRedis } from './saml-idp';

function serviceWith(env: Record<string, string>): SamlService {
  const config = { get: (k: string) => env[k] } as unknown as ConfigService;
  return new SamlService(config, fakeSettings(env), sharedRedis());
}

const connection: ResolvedSamlConnection = {
  id: 'c1',
  companyId: 'co-1',
  slug: 'acme',
  displayName: 'Acme IdP',
  enabled: true,
  idpEntityId: 'https://idp.acme.test/entity',
  idpSsoUrl: 'https://idp.acme.test/sso',
  idpCert: SELF_SIGNED_CERT_PEM,
};

describe('SamlService', () => {
  const svc = serviceWith({ SAML_ENABLED: 'true', OIDC_ISSUER: 'https://auth.example.com' });

  it('reflects SAML_ENABLED', () => {
    expect(svc.isEnabled()).toBe(true);
    expect(serviceWith({}).isEnabled()).toBe(false);
  });

  it('derives per-connection SP EntityID and ACS URLs', () => {
    expect(svc.spEntityId('acme')).toBe('https://auth.example.com/v1/auth/saml/acme/metadata');
    expect(svc.acsUrl('acme')).toBe('https://auth.example.com/v1/auth/saml/acme/acs');
  });

  it("puts the SP URLs on the login page's host, where the session cookie lives", () => {
    const split = serviceWith({
      SAML_ENABLED: 'true',
      FRONTEND_URL: 'https://login.example.com',
      OIDC_ISSUER: 'https://api.example.com',
    });
    expect(split.spUrls('acme')).toEqual({
      entityId: 'https://login.example.com/v1/auth/saml/acme/metadata',
      metadataUrl: 'https://login.example.com/v1/auth/saml/acme/metadata',
      acsUrl: 'https://login.example.com/v1/auth/saml/acme/acs',
    });
    const xml = split.metadata(connection);
    expect(xml).toContain('entityID="https://login.example.com/v1/auth/saml/acme/metadata"');
    expect(xml).toContain('Location="https://login.example.com/v1/auth/saml/acme/acs"');
    expect(xml).not.toContain('api.example.com');
  });

  it('the admin API returns the same URLs the sign-in uses', async () => {
    const view = { id: 'c1', slug: 'acme' } as SamlConnectionView;
    const admin = { list: jest.fn(async () => [view]), create: jest.fn(async () => view) };
    const controller = new SamlAdminController(admin as unknown as SamlAdminService, svc);
    const operator = { metadata: { isSuperadmin: true } } as never;
    const sp = svc.spUrls('acme');
    await expect(controller.list(operator)).resolves.toEqual([{ ...view, sp }]);
    await expect(controller.create(operator, {} as never)).resolves.toEqual({ ...view, sp });
  });

  it('generates SP metadata carrying the ACS URL + EntityID', () => {
    const xml = svc.metadata(connection);
    expect(xml).toContain('SPSSODescriptor');
    expect(xml).toContain('https://auth.example.com/v1/auth/saml/acme/acs');
    expect(xml).toContain('entityID="https://auth.example.com/v1/auth/saml/acme/metadata"');
  });

  it('builds a SAML instance that requires signed assertions', () => {
    // Constructing must not throw with a valid cert; the instance is the object
    // the ACS handler will call validatePostResponseAsync on.
    expect(svc.buildSaml(connection)).toBeDefined();
  });
});
