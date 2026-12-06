import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { OAuthClient } from '@prisma/client';
import { loadManifests } from '../../clients/load';
import { deriveClient } from '../../clients/manifest';
import { OAuthM2mService } from '../oauth-m2m.service';
import { JwksService } from '../../common/jwks.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { BRAIN_SCOPES, dcrSupportedScopes, supportedScopes } from '../oauth-scopes.registry';

/**
 * Brain 2.16.0's narrow scopes, so an operator's erasure or a tenant's
 * retention window no longer needs brain:admin:
 * - brain:retention opens only GET/PUT /v1/admin/retention;
 * - brain:forget opens only POST /v1/entities/:id/forget and
 *   /v1/users/:userId/forget.
 * Brain confines both to the token's own tenant, so each is as wide as the
 * client's companyId. Machine clients only, never a self-registered client.
 */
const NARROW = ['brain:retention', 'brain:forget'] as const;
const BRAIN = 'https://brain.inite.ai';

const manifests = loadManifests();
const manifest = (clientId: string) => {
  const m = manifests.find((x) => x.clientId === clientId);
  if (!m) throw new Error(`no manifest ${clientId}`);
  return m;
};

function m2m(): { service: OAuthM2mService; jwt: JwtService } {
  const jwt = new JwtService({ secret: 'test-only-signing-secret-of-32-chars!' });
  const config = { get: (_k: string, d?: string) => d ?? '' } as unknown as ConfigService;
  const service = new OAuthM2mService(
    jwt,
    config,
    { isRs256Enabled: () => false } as unknown as JwksService,
    fakeSettings({}),
  );
  return { service, jwt };
}

/** A token minted from the row the manifest derives, as production would. */
async function mint(clientId: string, scope?: string) {
  const client = { ...deriveClient(manifest(clientId)), active: true } as unknown as OAuthClient;
  const { service, jwt } = m2m();
  const issued = await service.issueClientCredentialsToken({
    client,
    requestedScope: scope,
    audience: BRAIN,
  });
  return {
    issued,
    claims: jwt.decode<{ sub: string; aud: string; scopes: string[] }>(issued.accessToken),
  };
}

describe('brain:retention and brain:forget', () => {
  it.each(NARROW)('%s is a brain scope the IdP advertises', (s) => {
    expect(BRAIN_SCOPES).toContain(s);
    expect(supportedScopes()).toContain(s);
  });

  it.each(NARROW)('%s is never open to dynamic registration', (s) => {
    expect(dcrSupportedScopes()).not.toContain(s);
  });

  it.each(NARROW)('%s is held only by machine clients', (s) => {
    const holders = manifests.filter((m) =>
      [...(m.scopes ?? []), ...(m.overrides?.scopes ?? [])].includes(s),
    );
    expect(holders.length).toBeGreaterThan(0);
    for (const m of holders)
      expect({ clientId: m.clientId, kind: m.kind }).toEqual({
        clientId: m.clientId,
        kind: 'machine',
      });
  });

  it('brain:forget is held by the operator client alone', () => {
    const holders = manifests
      .filter((m) => (m.scopes ?? []).includes('brain:forget'))
      .map((m) => m.clientId);
    expect(holders).toEqual(['inite-operator-brain']);
  });
});

describe('break3-brain', () => {
  it('sets its own tenant retention, keeps brain:erase, and holds neither forget nor admin', () => {
    const m = manifest('break3-brain');
    expect(m.kind).toBe('machine');
    expect(m.companyId).toBe('break3');
    expect(m.scopes).toEqual([
      'brain:read',
      'brain:write',
      'brain:read_pii',
      'brain:erase',
      'brain:retention',
    ]);
  });

  it('gets a token carrying brain:retention and no brain:forget or brain:admin', async () => {
    const { claims } = await mint('break3-brain');
    expect(claims.sub).toBe('break3');
    expect(claims.aud).toBe(BRAIN);
    expect(claims.scopes).toContain('brain:retention');
    expect(claims.scopes).toContain('brain:erase');
    expect(claims.scopes).not.toContain('brain:forget');
    expect(claims.scopes).not.toContain('brain:admin');
  });

  it.each(['brain:forget', 'brain:admin'])('is refused a token that asks for %s', async (s) => {
    await expect(mint('break3-brain', `brain:read ${s}`)).rejects.toThrow(/not allowed/);
  });
});

describe('inite-operator-brain', () => {
  it('is a machine client for INITE’s own tenant with exactly the two narrow scopes', () => {
    const m = manifest('inite-operator-brain');
    const initeai = manifest('initeai-brain');
    expect(m.kind).toBe('machine');
    expect(m.companyId).toBe(initeai.companyId);
    expect(m.companyId).toBe('co_admin');
    expect(m.audiences).toEqual([BRAIN]);
    expect(m.scopes).toEqual(['brain:retention', 'brain:forget']);
    // Its own secret: never the feed's BRAIN_AUTH_CLIENT_SECRET in the same repo.
    expect(m.secret?.name).not.toBe(initeai.secret?.name);
  });

  it('derives client_credentials only, confidential', () => {
    const d = deriveClient(manifest('inite-operator-brain'));
    expect(d.allowedGrants).toEqual(['client_credentials']);
    expect(d.allowedScopes).toEqual(['brain:retention', 'brain:forget']);
    expect(d.redirectUris).toEqual([]);
    expect(d.isPublic).toBe(false);
  });

  it('gets a token for co_admin carrying exactly retention and forget', async () => {
    const { claims } = await mint('inite-operator-brain');
    expect(claims.sub).toBe('co_admin');
    expect(claims.aud).toBe(BRAIN);
    expect([...claims.scopes].sort()).toEqual(['brain:forget', 'brain:retention']);
  });

  it.each(['brain:admin', 'brain:read', 'brain:erase'])(
    'is refused a token that asks for %s',
    async (s) => {
      await expect(mint('inite-operator-brain', `brain:forget ${s}`)).rejects.toThrow(
        /not allowed/,
      );
    },
  );
});
