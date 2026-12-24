import { ConfigService } from '@nestjs/config';
import { HealthController } from '../health.controller';
import { fakeSettings } from '../settings/settings.test-fixture';

/**
 * RFC 9396 discovery: authorization_details_types_supported must appear in the
 * AS metadata only when RAR is enabled, and reflect the configured allow-list.
 */
describe('HealthController — RAR discovery metadata', () => {
  function controllerWith(env: Record<string, string>): HealthController {
    const config = {
      get: (k: string, d?: string) => env[k] ?? d,
    } as unknown as ConfigService;
    return new HealthController(
      config,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      fakeSettings(env),
    );
  }

  it('omits authorization_details_types_supported when RAR is off', () => {
    const meta = controllerWith({}).openidConfiguration() as Record<string, unknown>;
    expect(meta).not.toHaveProperty('authorization_details_types_supported');
  });

  it('advertises the default types when RAR is on', () => {
    const meta = controllerWith({ RAR_ENABLED: 'true' }).openidConfiguration() as Record<
      string,
      unknown
    >;
    expect(meta.authorization_details_types_supported).toEqual([
      'inite_mcp_resource',
      'payment_initiation',
      'inite_wallet',
    ]);
  });

  it('reflects a custom AUTHORIZATION_DETAILS_TYPES allow-list', () => {
    const meta = controllerWith({
      RAR_ENABLED: 'true',
      AUTHORIZATION_DETAILS_TYPES: 'custom_a, custom_b',
    }).openidConfiguration() as Record<string, unknown>;
    expect(meta.authorization_details_types_supported).toEqual(['custom_a', 'custom_b']);
  });

  // MCP 2026-07-28 clients look for both before they register or redeem a code.
  it('advertises client ID metadata documents and the RFC 9207 iss parameter', () => {
    const meta = controllerWith({ OIDC_ISSUER: 'https://auth-api.inite.test' }).oauthAuthorizationServer() as Record<string, unknown>;
    expect(meta.client_id_metadata_document_supported).toBe(true);
    expect(meta.authorization_response_iss_parameter_supported).toBe(true);
    expect(meta.issuer).toBe('https://auth-api.inite.test');
  });

  it('stops advertising client ID metadata documents when the switch is off', () => {
    const off = controllerWith({ CLIENT_ID_METADATA_DOCUMENTS_ENABLED: 'false' });
    expect((off.oauthAuthorizationServer() as Record<string, unknown>).client_id_metadata_document_supported).toBe(false);
    expect((off.openidConfiguration() as Record<string, unknown>).client_id_metadata_document_supported).toBe(false);
  });
});
