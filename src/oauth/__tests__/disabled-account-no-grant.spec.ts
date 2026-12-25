import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiKeysService } from '../api-keys.service';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { refuseGrantFor } from '../grant-valves';

/**
 * Nothing a disabled account holds is a grant: no token pair on a new grant
 * (code, device), none on a refresh token it was given before it was
 * disabled — the pair the reuse grace kept included — no authorization code,
 * and an API key issued for it introspects as inactive.
 */
const VERIFIED = { email: 'a@example.com', emailVerified: true, failedLoginCount: 0 };
const DISABLED: Array<[string, Record<string, unknown>]> = [
  ['the disabledAt column', { ...VERIFIED, disabledAt: new Date(), passwordHash: null, lockoutUntil: null }],
  ['the hand-written ban marker', { ...VERIFIED, disabledAt: null, passwordHash: '!banned-x', lockoutUntil: null }],
  ['a far-future lock', { ...VERIFIED, disabledAt: null, passwordHash: null, lockoutUntil: new Date('2099-01-01') }],
];
const ACTIVE = { ...VERIFIED, disabledAt: null, passwordHash: null, lockoutUntil: null };
const NO_GRANT = {
  status: 400,
  response: { error: 'invalid_grant', error_description: 'The grant is no longer valid' },
};

function issuerWith(user: Record<string, unknown>, token: Record<string, unknown> = {}) {
  const prisma = {
    oAuthClient: { findUnique: jest.fn().mockResolvedValue({ companyId: null }) },
    refreshToken: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'rt1',
        clientId: 'app',
        userId: 'u1',
        companyId: null,
        scope: 'openid',
        revoked: false,
        expiresAt: new Date(Date.now() + 60_000),
        user: { id: 'u1', did: 'did:key:abc', ...user },
        ...token,
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn(),
    },
    membership: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  const config = {
    get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')),
  } as unknown as ConfigService;
  const issuer = new OAuthTokenIssuerService(
    prisma as unknown as PrismaService,
    { sign: () => 'signed.jwt' } as unknown as JwtService,
    config,
    fakeSettings({}),
  );
  return { issuer, prisma };
}

function keysFor(user: Record<string, unknown>) {
  const key = {
    id: 'k1',
    revoked: false,
    expiresAt: null,
    audience: 'api',
    scopes: ['read'],
    policyNames: [],
    organizationId: 'o1',
    createdAt: new Date(),
    organization: { companyId: 'acme' },
    user: { did: 'did:key:abc', ...user },
  };
  const prisma = { apiKey: { findUnique: jest.fn(async () => key), update: jest.fn(async () => key) } };
  return new ApiKeysService(prisma as never);
}

describe.each(DISABLED)('an account disabled by %s', (_marker, user) => {
  it('is issued no token pair on a new grant', async () => {
    const { issuer, prisma } = issuerWith(user);
    await expect(
      issuer.generateTokens({ user: { id: 'u1', did: 'did:key:abc', ...user } as never, clientId: 'app', scope: 'openid' }),
    ).rejects.toMatchObject(NO_GRANT);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('cannot refresh', async () => {
    const { issuer, prisma } = issuerWith(user);
    await expect(issuer.refreshAccessToken('raw', 'app')).rejects.toMatchObject(NO_GRANT);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('is not handed the pair the reuse grace kept for a rotated token', async () => {
    const { issuer } = issuerWith(user, {
      revoked: true,
      graceReplay: 'kept',
      graceReplayUntil: new Date(Date.now() + 30_000),
    });
    await expect(issuer.refreshAccessToken('raw', 'app')).rejects.toMatchObject(NO_GRANT);
  });

  it('gets no authorization code, consent or device approval', async () => {
    const prisma = { user: { findUnique: jest.fn(async () => user) } };
    await expect(refuseGrantFor(prisma as never, fakeSettings({}), 'u1')).rejects.toThrow('Invalid credentials');
  });

  it('has its API keys introspect as inactive', async () => {
    await expect(keysFor(user).introspectionClaims('ik_whatever')).resolves.toBeNull();
  });
});

describe('an active account', () => {
  it('still refreshes', async () => {
    const { issuer } = issuerWith(ACTIVE);
    await expect(issuer.refreshAccessToken('raw', 'app')).resolves.toMatchObject({ accessToken: 'signed.jwt' });
  });

  it('keeps its API keys', async () => {
    await expect(keysFor(ACTIVE).introspectionClaims('ik_whatever')).resolves.toMatchObject({ sub: 'did:key:abc' });
  });
});
