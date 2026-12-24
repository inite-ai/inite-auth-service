import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import type { OAuthClient, User } from '@prisma/client';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { OAuthM2mService } from '../oauth-m2m.service';
import { TokenGrantService } from '../token-grant.service';
import { JwksService } from '../../common/jwks.service';
import { PrismaService } from '../../prisma/prisma.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';

type Claims = Record<string, unknown> & { exp: number; iat: number };

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);
const jwt = new JwtService({ secret: 'test-only-signing-secret-of-32-chars!' });
const config = {
  get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')),
} as unknown as ConfigService;
const operator = {
  id: 'u1',
  did: 'did:key:op',
  email: 'op@example.com',
  emailVerified: true,
  metadata: { roles: ['superadmin'] },
} as unknown as User;

function build(env: Record<string, string>) {
  const created: Array<Record<string, unknown>> = [];
  const prisma = {
    oAuthClient: { findUnique: jest.fn().mockResolvedValue({ clientId: 'inite-app', companyId: null, operatorClaims: true }) },
    refreshToken: {
      create: jest.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return data;
      }),
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  const issuer = new OAuthTokenIssuerService(
    prisma as unknown as PrismaService,
    jwt,
    config,
    fakeSettings(env),
  );
  const issue = async (authnContext?: { amr?: string[]; passkeyAt?: Date | null }) => {
    const tokens = await issuer.generateTokens({
      user: operator,
      clientId: 'console',
      scope: 'openid admin',
      authnContext,
    });
    return {
      tokens,
      access: jwt.decode<Claims>(tokens.accessToken),
      id: jwt.decode<Claims>(tokens.idToken),
    };
  };
  /** Rotate a stored refresh token whose passkey ceremony happened at `passkeyAuthAt`. */
  const rotate = async (passkeyAuthAt: Date | null) => {
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'rt1',
      clientId: 'console',
      userId: 'u1',
      scope: 'openid admin',
      revoked: false,
      expiresAt: new Date(Date.now() + 60_000),
      amr: ['fido'],
      passkeyAuthAt,
      authorizationDetails: null,
      resource: null,
      user: operator,
    });
    const tokens = await issuer.refreshAccessToken('raw-refresh-token', 'console');
    return { tokens, access: jwt.decode<Claims>(tokens.accessToken) };
  };
  return { issue, rotate, created };
}

const ON = { OPERATOR_REQUIRES_PASSKEY: 'true', JWT_ACCESS_TOKEN_EXPIRY: '1h' };

/**
 * Issue #363. `platform_role: "superadmin"` used to be in every token of an
 * operator account, whatever built the session. With the flag on it is issued
 * only on a passkey ceremony no older than OPERATOR_PASSKEY_MAX_AGE, in a
 * short-lived token that states `amr` and `auth_time`; otherwise the operator
 * gets an ordinary user's token.
 */
describe('the operator claim needs a recent passkey (user grants)', () => {
  it('flag off (default): a password session still gets the claim, and no new claims', async () => {
    const { access, tokens } = await build({ JWT_ACCESS_TOKEN_EXPIRY: '1h' }).issue({
      amr: ['pwd'],
    });
    expect(access.platform_role).toBe('superadmin');
    expect(access.auth_time).toBeUndefined();
    expect(access.amr).toBeUndefined();
    expect(tokens.expiresIn).toBe(3600);
    expect(tokens.scope).toBe('openid admin');
  });

  it('flag on, password session: an ordinary user token, nothing else broken', async () => {
    const { access, id, tokens } = await build(ON).issue({ amr: ['pwd'] });
    expect(access.platform_role).toBeUndefined();
    expect(id.platform_role).toBeUndefined();
    expect(access.roles).toEqual(['user']);
    expect(tokens.scope).toBe('openid'); // the platform `admin` scope is an operator's
    expect(access.sub).toBe('did:key:op');
    expect(tokens.expiresIn).toBe(3600); // the usual lifetime
    expect(access.auth_time).toBeUndefined();
  });

  it('flag on, no authentication context at all (an old grant): no claim', async () => {
    const { access } = await build(ON).issue(undefined);
    expect(access.platform_role).toBeUndefined();
  });

  it('flag on, fresh passkey: the claim, amr and auth_time, in a short-lived token', async () => {
    const at = ago(120);
    const { access, id, tokens } = await build(ON).issue({ amr: ['fido', 'mfa'], passkeyAt: at });
    expect(access.platform_role).toBe('superadmin');
    expect(id.platform_role).toBe('superadmin');
    expect(access.roles).toEqual(['superadmin']);
    expect(tokens.scope).toBe('openid admin');
    expect(access.amr).toEqual(['fido', 'mfa']);
    expect(access.auth_time).toBe(Math.floor(at.getTime() / 1000));
    expect(id.auth_time).toBe(access.auth_time);
    expect(tokens.expiresIn).toBe(600);
    expect(access.exp - access.iat).toBe(600);
  });

  it('flag on: OPERATOR_TOKEN_TTL never lengthens a shorter usual lifetime', async () => {
    const { tokens } = await build({
      ...ON,
      JWT_ACCESS_TOKEN_EXPIRY: '5m',
      OPERATOR_TOKEN_TTL: '30m',
    }).issue({
      passkeyAt: ago(1),
    });
    expect(tokens.expiresIn).toBe(300);
  });

  it('flag on, passkey older than the age: no claim', async () => {
    const { access, tokens } = await build(ON).issue({
      amr: ['fido'],
      passkeyAt: ago(12 * 3600 + 5),
    });
    expect(access.platform_role).toBeUndefined();
    expect(tokens.scope).toBe('openid');
  });

  it('the refresh token carries the ceremony time, so rotation can re-read it', async () => {
    const at = ago(30);
    const { issue, created } = build(ON);
    await issue({ amr: ['fido'], passkeyAt: at });
    expect(created[0]!.passkeyAuthAt).toEqual(at);
    await issue({ amr: ['pwd'] });
    expect(created[1]!.passkeyAuthAt).toBeNull();
  });

  it('a refresh keeps the claim while the passkey is fresh', async () => {
    const { rotate, created } = build(ON);
    const at = ago(3600);
    const { access, tokens } = await rotate(at);
    expect(access.platform_role).toBe('superadmin');
    expect(tokens.expiresIn).toBe(600);
    expect(created[0]!.passkeyAuthAt).toEqual(at); // not renewed by the refresh
  });

  it('a refresh drops the claim once the passkey has aged out', async () => {
    const { access, tokens } = await build(ON).rotate(ago(13 * 3600));
    expect(access.platform_role).toBeUndefined();
    expect(access.roles).toEqual(['user']);
    expect(tokens.scope).toBe('openid');
  });

  it('a refresh of a grant that never had a passkey has no claim', async () => {
    const { access } = await build(ON).rotate(null);
    expect(access.platform_role).toBeUndefined();
  });
});

describe('the operator claim needs a recent passkey (RFC 8693 exchange)', () => {
  const client = {
    clientId: 'agent',
    allowedScopes: ['openid', 'admin'],
    allowedAudiences: [],
    companyId: null,
    active: true,
  } as unknown as OAuthClient;

  async function exchange(env: Record<string, string>, extra: Record<string, unknown>) {
    const service = new OAuthM2mService(
      jwt,
      config,
      { isRs256Enabled: () => false } as unknown as JwksService,
      fakeSettings(env),
    );
    const subjectToken = jwt.sign(
      {
        sub: 'did:key:op',
        userId: 'u1',
        scope: 'openid admin',
        roles: ['superadmin', 'partner'],
        platform_role: 'superadmin',
        client_id: client.clientId,
        ...extra,
      },
      { expiresIn: 600 },
    );
    const issued = await service.exchangeToken({
      client,
      subjectToken,
      subjectTokenType: 'urn:ietf:params:oauth:token-type:access_token',
    } as never);
    return { issued, claims: jwt.decode<Claims>(issued.accessToken) };
  }

  it('flag off: the claim crosses as before', async () => {
    const { claims } = await exchange({}, {});
    expect(claims.platform_role).toBe('superadmin');
  });

  it('flag on, subject without a passkey ceremony: no claim, no platform role or scope', async () => {
    const { claims, issued } = await exchange(ON, {});
    expect(claims.platform_role).toBeUndefined();
    expect(claims.roles).toEqual(['partner']);
    expect(issued.scope).toBe('openid');
    expect(claims.act).toEqual({ sub: 'agent' });
  });

  it('flag on, subject with an aged passkey ceremony: no claim', async () => {
    const { claims } = await exchange(ON, {
      amr: ['fido'],
      auth_time: Math.floor(ago(13 * 3600).getTime() / 1000),
    });
    expect(claims.platform_role).toBeUndefined();
  });

  it('flag on, subject with a fresh passkey ceremony: the claim with amr and auth_time, short-lived', async () => {
    const authTime = Math.floor(ago(60).getTime() / 1000);
    const { claims, issued } = await exchange(
      { ...ON, JWT_M2M_ACCESS_TOKEN_EXPIRY: '1h', OPERATOR_TOKEN_TTL: '2m' },
      { amr: ['fido'], auth_time: authTime },
    );
    expect(claims.platform_role).toBe('superadmin');
    expect(claims.amr).toEqual(['fido']);
    expect(claims.auth_time).toBe(authTime);
    expect(issued.scope).toBe('openid admin');
    expect(issued.expiresIn).toBe(120);
  });
});

describe('the operator claim needs a recent passkey (device flow)', () => {
  /** The real grant with the real issuer; only the approved row is given. */
  async function deviceGrant(passkeyAuthAt: Date | null) {
    const prisma = {
      oAuthClient: { findUnique: jest.fn().mockResolvedValue({ clientId: 'inite-app', companyId: null, operatorClaims: true }) },
      refreshToken: { create: jest.fn().mockResolvedValue({}) },
    };
    const issuer = new OAuthTokenIssuerService(
      prisma as unknown as PrismaService,
      jwt,
      config,
      fakeSettings(ON),
    );
    const grants = new TokenGrantService(
      { findUserById: jest.fn().mockResolvedValue(operator) } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      { tokensIssued: { inc: jest.fn() } } as never,
      { tokenRequestProof: jest.fn().mockResolvedValue({ honoured: true }) } as never,
      {
        pollForApproval: jest
          .fn()
          .mockResolvedValue({
            userId: 'u1',
            scope: 'openid admin',
            resource: null,
            passkeyAuthAt,
          }),
      } as never,
      issuer,
      undefined as never,
      undefined as never,
    );
    const response = await grants.grantDeviceCode({
      req: { body: { device_code: 'dc' } },
      body: { client_id: 'cli' },
      client: { clientId: 'cli', allowedScopes: ['openid', 'admin'] },
      ctx: {},
    } as never);
    return jwt.decode<Claims>(response.access_token);
  }

  it('a device approved from a password session gets an ordinary user token', async () => {
    expect((await deviceGrant(null)).platform_role).toBeUndefined();
  });

  it('a device approved from a fresh passkey session gets the claim, with amr and auth_time', async () => {
    const at = ago(90);
    const claims = await deviceGrant(at);
    expect(claims.platform_role).toBe('superadmin');
    expect(claims.amr).toEqual(['fido']);
    expect(claims.auth_time).toBe(Math.floor(at.getTime() / 1000));
    expect(claims.exp - claims.iat).toBe(600);
  });

  it('a device approved from a passkey session that has aged out gets no claim', async () => {
    expect((await deviceGrant(ago(13 * 3600))).platform_role).toBeUndefined();
  });
});
