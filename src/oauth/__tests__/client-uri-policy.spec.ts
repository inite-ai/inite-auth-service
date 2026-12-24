import { BadRequestException } from '@nestjs/common';
import { AdminClientsService } from '../../admin/admin-clients.service';
import { clientUriViolation, displayUriOrNull, redirectUriProblem } from '../client-uri-policy';
import { OAuthClientRegistryService } from '../oauth-client-registry.service';

/**
 * A client's URIs are written by whoever registers it and end up in a
 * browser: the redirect URI as a navigation, the logo, policy and terms URIs
 * on the consent screen. None may be a script, data or file URI, on any
 * registration path, nor leave the server if an older row holds one.
 */
describe('a client never registers or shows a URI a browser would run', () => {
  const DANGEROUS = [
    'javascript:alert(1)//',
    'JAVASCRIPT:alert(1)',
    'data:text/html,x',
    'vbscript:x',
    'file:///etc/passwd',
    'blob:https://a.example/1',
  ];
  const BAD_REDIRECTS = [
    ...DANGEROUS,
    'http://evil.example/cb',
    'ftp://evil.example/cb',
    'evil.example/cb',
    'https://a.example/cb#frag',
    'https://a.example/cb#',
    'https://user:pw@a.example/cb',
    'cursor://callback',
    ' https://a.example/cb',
    '',
  ];

  it.each(BAD_REDIRECTS)('refuses %p as a redirect URI', (uri) => {
    expect(redirectUriProblem(uri)).not.toBeNull();
  });

  it.each(['https://a.example/cb', 'https://a.example/cb?x=1', 'http://127.0.0.1/callback', 'http://localhost:3000/cb', 'http://[::1]:8080/cb'])(
    'accepts %p as a redirect URI',
    (uri) => {
      expect(redirectUriProblem(uri)).toBeNull();
    },
  );

  it.each([...DANGEROUS, 'http://a.example/logo.png', 'http://127.0.0.1/logo.png'])(
    'refuses %p as a logo, policy or terms URI',
    (uri) => {
      expect(clientUriViolation({ logoUrl: uri })).not.toBeNull();
      expect(clientUriViolation({ privacyPolicyUrl: uri })).not.toBeNull();
      expect(clientUriViolation({ termsOfServiceUrl: uri })).not.toBeNull();
      expect(displayUriOrNull(uri)).toBeNull();
    },
  );

  it('lets an update clear a display field or leave it out', () => {
    expect(clientUriViolation({})).toBeNull();
    expect(clientUriViolation({ logoUrl: '', privacyPolicyUrl: null })).toBeNull();
  });

  describe('dynamic registration (RFC 7591)', () => {
    const prisma = {
      oAuthClient: { create: jest.fn(async ({ data }: { data: unknown }) => data), findFirst: jest.fn(async () => null) },
    };
    const registry = new OAuthClientRegistryService(prisma as never);
    beforeEach(() => prisma.oAuthClient.create.mockClear());

    it.each(BAD_REDIRECTS.filter(Boolean))('answers invalid_redirect_uri for %p', async (uri) => {
      await expect(
        registry.registerDynamicClient({ redirect_uris: [uri], token_endpoint_auth_method: 'none' }),
      ).rejects.toMatchObject({ response: { error: 'invalid_redirect_uri' } });
      expect(prisma.oAuthClient.create).not.toHaveBeenCalled();
    });

    it.each(['logo_uri', 'policy_uri', 'tos_uri'] as const)('answers invalid_client_metadata for a script %s', async (field) => {
      await expect(
        registry.registerDynamicClient({
          redirect_uris: ['https://a.example/cb'],
          token_endpoint_auth_method: 'none',
          [field]: 'javascript:alert(1)',
        }),
      ).rejects.toMatchObject({ response: { error: 'invalid_client_metadata' } });
      expect(prisma.oAuthClient.create).not.toHaveBeenCalled();
    });

    it('still registers an https client and a loopback native client', async () => {
      await registry.registerDynamicClient({
        redirect_uris: ['https://a.example/cb', 'http://127.0.0.1/callback'],
        token_endpoint_auth_method: 'none',
        logo_uri: 'https://a.example/logo.png',
      });
      expect(prisma.oAuthClient.create).toHaveBeenCalledTimes(1);
    });
  });

  it('client-info hands the consent screen nothing but https for an older row', async () => {
    const row = {
      clientId: 'old',
      name: 'Old',
      active: true,
      logoUrl: 'data:image/svg+xml,<svg onload=alert(1)>',
      privacyPolicyUrl: 'javascript:alert(1)',
      termsOfServiceUrl: 'https://old.example/terms',
    };
    const registry = new OAuthClientRegistryService({ oAuthClient: { findFirst: jest.fn(async () => row) } } as never);
    await expect(registry.getClientInfo('old')).resolves.toMatchObject({
      logoUrl: null,
      privacyPolicyUrl: null,
      termsOfServiceUrl: 'https://old.example/terms',
    });
  });

  describe('the admin API', () => {
    const prisma = { oAuthClient: { create: jest.fn(), update: jest.fn() } };
    const admin = new AdminClientsService(prisma as never);
    beforeEach(() => jest.clearAllMocks());

    it('creates no client with a script redirect URI', async () => {
      await expect(
        admin.createOAuthClient({ name: 'x', clientId: 'x', redirectUris: ['javascript:alert(1)//'] }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.oAuthClient.create).not.toHaveBeenCalled();
    });

    it.each([
      { redirectUris: ['data:text/html,x'] },
      { logoUrl: 'javascript:alert(1)' },
      { privacyPolicyUrl: 'vbscript:x' },
      { termsOfServiceUrl: 'file:///etc/passwd' },
    ])('updates no client to %p', async (change) => {
      await expect(admin.updateOAuthClient('x', change)).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.oAuthClient.update).not.toHaveBeenCalled();
    });
  });
});
