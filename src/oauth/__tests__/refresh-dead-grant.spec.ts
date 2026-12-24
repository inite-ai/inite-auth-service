import { BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { PrismaService } from '../../prisma/prisma.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';

/**
 * RFC 6749 §5.2: a refresh token that can no longer be used is answered
 * with 400 `invalid_grant`. MCP clients (Claude among them) read that code
 * as "the sign-in is gone — ask the person to connect again"; a 401 read
 * as a transient fault and the client retried a dead token.
 */
describe('a dead refresh token answers invalid_grant', () => {
  let prisma: {
    oAuthClient: { findUnique: jest.Mock };
    refreshToken: { findUnique: jest.Mock; updateMany: jest.Mock; create: jest.Mock };
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
  };
  let issuer: OAuthTokenIssuerService;

  beforeEach(() => {
    prisma = {
      oAuthClient: { findUnique: jest.fn().mockResolvedValue({ companyId: null }) },
      refreshToken: {
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn(),
      },
      // The rotation claim runs in the transaction that inserts the child.
      $transaction: (fn) => fn(prisma),
    };
    const config = {
      get: (k: string, d?: string) =>
        k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? ''),
    } as unknown as ConfigService;
    issuer = new OAuthTokenIssuerService(
      prisma as unknown as PrismaService,
      { sign: () => 'signed.jwt' } as unknown as JwtService,
      config,
      fakeSettings({}),
    );
  });

  const row = (over: Record<string, unknown>) => ({
    id: 'rt1',
    clientId: 'claude',
    userId: 'u1',
    companyId: null,
    scope: 'brain:read',
    revoked: false,
    expiresAt: new Date(Date.now() + 60_000),
    user: { id: 'u1', did: 'did:key:abc' },
    ...over,
  });

  async function refused(): Promise<unknown> {
    try {
      await issuer.refreshAccessToken('raw', 'claude');
    } catch (e) {
      return e;
    }
    throw new Error('refresh unexpectedly succeeded');
  }

  const cases: Array<[string, () => void]> = [
    ['unknown', () => prisma.refreshToken.findUnique.mockResolvedValue(null)],
    [
      'issued to another client',
      () => prisma.refreshToken.findUnique.mockResolvedValue(row({ clientId: 'other' })),
    ],
    [
      'replayed after rotation',
      () => prisma.refreshToken.findUnique.mockResolvedValue(row({ revoked: true })),
    ],
    [
      'expired',
      () => prisma.refreshToken.findUnique.mockResolvedValue(row({ expiresAt: new Date(0) })),
    ],
    [
      'lost a concurrent rotation',
      () => {
        prisma.refreshToken.findUnique.mockResolvedValue(row({}));
        prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
      },
    ],
  ];

  it.each(cases)('%s', async (_name, arrange) => {
    arrange();
    const e = await refused();
    expect(e).toBeInstanceOf(BadRequestException);
    expect((e as BadRequestException).getResponse()).toMatchObject({ error: 'invalid_grant' });
  });

  it('a replay still revokes the whole family', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(row({ revoked: true }));
    await refused();
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1', clientId: 'claude', revoked: false } }),
    );
  });
});

/**
 * A demo token was accepted as an ordinary sign-in by Auth's own endpoints,
 * and so became refresh tokens of a demo persona. None of them is a grant:
 * not a live one, not a replayed one, and the issuer mints no pair for a
 * persona on any grant.
 */
describe('a demo persona holds no refreshable grant', () => {
  const persona = { id: 'u-demo', did: 'did:inite:manager', email: 'bruno@demo.invalid', metadata: { isDemo: true } };
  const prisma = {
    oAuthClient: { findUnique: jest.fn().mockResolvedValue({ companyId: null }) },
    membership: { findMany: jest.fn().mockResolvedValue([]) },
    refreshToken: {
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn(),
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  const sign = jest.fn().mockReturnValue('signed.jwt');
  const issuer = new OAuthTokenIssuerService(
    prisma as unknown as PrismaService,
    { sign } as unknown as JwtService,
    { get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')) } as unknown as ConfigService,
    fakeSettings({}),
  );
  const stored = (over: Record<string, unknown>) => ({
    id: 'rt-demo',
    clientId: 'some-app',
    userId: persona.id,
    companyId: null,
    scope: 'openid email offline_access',
    revoked: false,
    expiresAt: new Date(Date.now() + 60_000),
    user: persona,
    ...over,
  });

  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['a live refresh token', {}],
    ['a rotated one, replayed', { revoked: true, revokedAt: new Date() }],
    ['one of a persona known by address alone', { user: { ...persona, metadata: null } }],
  ])('%s is answered invalid_grant, and nothing is issued', async (_name, over) => {
    prisma.refreshToken.findUnique.mockResolvedValue(stored(over));
    await expect(issuer.refreshAccessToken('raw', 'some-app')).rejects.toMatchObject({
      response: { error: 'invalid_grant' },
    });
    expect(sign).not.toHaveBeenCalled();
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('the issuer mints no token pair for a persona, whatever the grant', async () => {
    await expect(
      issuer.generateTokens({ user: persona as never, clientId: 'some-app', scope: 'openid' }),
    ).rejects.toMatchObject({ response: { error: 'invalid_grant' } });
    expect(sign).not.toHaveBeenCalled();
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });
});
