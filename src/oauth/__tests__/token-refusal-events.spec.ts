import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { REQUIRE_EMAIL_SINCE } from '../../auth/email-required';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../../security-events/security-events.test-fixture';
import { DeviceFlowService } from '../device-flow.service';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { OAuthService } from '../oauth.service';
import { PkceService } from '../pkce.service';
import { TokenGrantService } from '../token-grant.service';
import { TokenController } from '../token.controller';

/**
 * A grant a person stands behind (authorization_code, refresh_token,
 * device_code) that the token endpoint refuses is one `token.refused` event:
 * the reason the server knows, the client that authenticated, the grant, and
 * the account once the server got far enough to know whose grant it was. The
 * answer the client reads is what it was before.
 */
const CLIENT = 'app';
const USER = 'u1';
const REDIRECT = 'https://app.example/cb';
const VERIFIER = 'v'.repeat(43);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const DEVICE = 'urn:ietf:params:oauth:grant-type:device_code';
const SINCE = '2026-12-01T00:00:00.000Z';

const person = (over: Record<string, unknown> = {}) => ({
  id: USER,
  did: 'did:key:abc',
  email: 'a@example.com',
  emailVerified: true,
  passwordHash: null,
  disabledAt: null,
  lockoutUntil: null,
  failedLoginCount: 0,
  metadata: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  ...over,
});

const HELD: Array<[string, Record<string, unknown>, string, unknown]> = [
  [
    'a disabled account',
    { disabledAt: new Date() },
    'account_disabled',
    { error: 'invalid_grant', error_description: 'The grant is no longer valid' },
  ],
  [
    'a demo persona',
    { metadata: { isDemo: true } },
    'demo_account',
    { error: 'invalid_grant', error_description: 'A demo account holds no grant' },
  ],
  [
    'a password account with an unverified address',
    { emailVerified: false, passwordHash: 'hash' },
    'email_unverified',
    { error: 'access_denied', error_description: 'The e-mail address must be verified first' },
  ],
];

function build() {
  const prisma = {
    authorizationCode: {
      updateMany: jest.fn(async () => ({ count: 1 })),
      findUnique: jest.fn(),
    },
    refreshToken: {
      findUnique: jest.fn(),
      findFirst: jest.fn(async () => null),
      updateMany: jest.fn(async () => ({ count: 1 })),
      count: jest.fn(async () => 0),
      create: jest.fn(async () => ({})),
    },
    deviceAuthorization: {
      findUnique: jest.fn(),
      update: jest.fn(async () => ({})),
      deleteMany: jest.fn(async () => ({ count: 1 })),
      delete: jest.fn(async () => ({})),
    },
    oAuthClient: { findUnique: jest.fn(async () => ({ companyId: null, name: 'App' })) },
    membership: { findMany: jest.fn(async () => []) },
    oAuthIdentity: { findFirst: jest.fn(async () => null) },
    oAuthAuditLog: { create: jest.fn(async () => ({})) },
    user: { findUnique: jest.fn() },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  const settings = fakeSettings({ [REQUIRE_EMAIL_SINCE]: SINCE });
  const config = {
    get: (k: string, d?: string) => (k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? '')),
  } as unknown as ConfigService;
  const audit = new OAuthAuditService(prisma as never);
  const metrics = {
    tokenLatency: { startTimer: () => jest.fn() },
    tokenFailures: { inc: jest.fn() },
    tokensIssued: { inc: jest.fn() },
  };
  const issuer = new OAuthTokenIssuerService(
    prisma as never,
    { sign: () => 'signed.jwt' } as unknown as JwtService,
    config,
    settings,
    undefined,
    undefined,
    undefined,
    audit,
  );
  const oauth = new OAuthService(
    prisma as never,
    config,
    new PkceService(),
    {} as never,
    { sendOAuthConsentGranted: jest.fn(async () => undefined) } as never,
    issuer,
    { parse: () => undefined } as never,
    undefined,
    settings,
  );
  const grants = new TokenGrantService(
    oauth,
    audit,
    metrics as never,
    { tokenRequestProof: jest.fn(async () => ({ honoured: false })) } as never,
    new DeviceFlowService(prisma as never, settings),
    issuer,
    {} as never,
    {} as never,
  );
  const client = { clientId: CLIENT, allowedScopes: ['openid'], isPublic: true };
  const controller = new TokenController(
    { validateGrantType: jest.fn() } as never,
    audit,
    metrics as never,
    grants,
    { authenticate: jest.fn(async () => client), tokenAudiences: () => [] } as never,
  );
  const ask = async (body: Record<string, unknown>): Promise<unknown> => {
    const req = { body, headers: {}, ip: '203.0.113.9' };
    try {
      return await controller.token({ client_id: CLIENT, ...body } as never, req as never);
    } catch (e) {
      return e;
    }
  };
  return { prisma, metrics, ask };
}

const body = (answer: unknown): unknown =>
  (answer as { getResponse?: () => unknown }).getResponse?.() ?? answer;

describe('a refused user grant is one token.refused event', () => {
  let events: CapturedSecurityEvents;
  beforeEach(() => {
    events = captureSecurityEvents();
  });
  afterEach(() => events.restore());

  const refusals = () => events.records.filter((r) => r.outcome !== 'success');

  describe('authorization_code', () => {
    const redeem = {
      grant_type: 'authorization_code',
      code: 'c',
      redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
    };
    const stored = (over: Record<string, unknown> = {}) => ({
      code: 'c',
      userId: USER,
      clientId: CLIENT,
      redirectUri: REDIRECT,
      scope: 'openid',
      used: false,
      expiresAt: new Date(Date.now() + 60_000),
      codeChallenge: CHALLENGE,
      codeChallengeMethod: 'S256',
      resource: null,
      companyId: null,
      nonce: null,
      amr: [],
      acrValues: null,
      passkeyAuthAt: null,
      authorizationDetails: null,
      user: person(),
      ...over,
    });
    const notClaimed = (row: Record<string, unknown> | null) => {
      const t = build();
      t.prisma.authorizationCode.updateMany.mockResolvedValue({ count: 0 });
      t.prisma.authorizationCode.findUnique.mockResolvedValue(row);
      return t;
    };
    const SAME_ANSWER = { message: 'Invalid or expired authorization code' };

    it('a code nobody issued: invalid_grant, by the client, with no account', async () => {
      const t = notClaimed(null);
      expect(body(await t.ask(redeem))).toMatchObject(SAME_ANSWER);
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason: 'invalid_grant',
          clientId: CLIENT,
          subjectUserId: null,
          actorKind: 'machine',
          actorClientId: CLIENT,
          details: { grant: 'authorization_code' },
        }),
      ]);
      expect(t.metrics.tokenFailures.inc).toHaveBeenCalledWith({
        grant_type: 'authorization_code',
        reason: 'invalid_grant',
      });
    });

    it('a code that was already redeemed: code_replay, the account, and the family revoked', async () => {
      const t = notClaimed(stored({ used: true }));
      expect(body(await t.ask(redeem))).toMatchObject(SAME_ANSWER);
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason: 'code_replay',
          clientId: CLIENT,
          subjectUserId: USER,
          actorKind: 'person',
          actorUserId: USER,
          actorClientId: CLIENT,
          details: { grant: 'authorization_code', familyRevoked: true, accessTokensEnded: false },
        }),
      ]);
      expect(t.prisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: USER, clientId: CLIENT, revoked: false } }),
      );
    });

    it.each([
      ['issued to another client', { clientId: 'other' }, 'client_mismatch'],
      [
        'issued for another redirect address',
        { redirectUri: 'https://app.example/other' },
        'redirect_mismatch',
      ],
      ['past its ten minutes', { expiresAt: new Date(Date.now() - 1000) }, 'code_expired'],
    ])('a code %s: %s, and nothing is revoked', async (_name, over, reason) => {
      const t = notClaimed(stored(over));
      expect(body(await t.ask(redeem))).toMatchObject(SAME_ANSWER);
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason,
          subjectUserId: USER,
          clientId: CLIENT,
        }),
      ]);
      expect(t.prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('a verifier that does not match the challenge: pkce_mismatch', async () => {
      const t = build();
      t.prisma.authorizationCode.findUnique.mockResolvedValue(stored());
      const answer = await t.ask({ ...redeem, code_verifier: 'w'.repeat(43) });
      expect(body(answer)).toMatchObject({ message: 'Invalid code verifier' });
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason: 'pkce_mismatch',
          subjectUserId: USER,
          details: { grant: 'authorization_code' },
        }),
      ]);
      expect(t.prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it.each(HELD)('the code of %s: %s', async (_name, over, reason, answer) => {
      const t = build();
      t.prisma.authorizationCode.findUnique.mockResolvedValue(stored({ user: person(over) }));
      expect(body(await t.ask(redeem))).toEqual(answer);
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason,
          clientId: CLIENT,
          subjectUserId: USER,
          actorKind: 'person',
          details: { grant: 'authorization_code' },
        }),
      ]);
      expect(t.prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('the code of an account held until it adds an address: the one event the hold writes', async () => {
      const t = build();
      const held = person({
        email: null,
        emailVerified: false,
        createdAt: new Date('2026-12-02T00:00:00Z'),
      });
      t.prisma.authorizationCode.findUnique.mockResolvedValue(stored({ user: held }));
      expect(body(await t.ask(redeem))).toMatchObject({ error: 'access_denied' });
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason: 'email_missing',
          subjectUserId: USER,
        }),
      ]);
    });

    it('a request without its code: invalid_request', async () => {
      const t = build();
      expect(body(await t.ask({ grant_type: 'authorization_code' }))).toMatchObject({
        message: 'code is required',
      });
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason: 'invalid_request',
          clientId: CLIENT,
        }),
      ]);
    });

    it('a redeemed code writes no refusal', async () => {
      const t = build();
      t.prisma.authorizationCode.findUnique.mockResolvedValue(stored());
      expect(await t.ask(redeem)).toMatchObject({ access_token: 'signed.jwt' });
      expect(refusals()).toEqual([]);
      expect(t.metrics.tokenFailures.inc).not.toHaveBeenCalled();
    });
  });

  describe('refresh_token', () => {
    const refresh = { grant_type: 'refresh_token', refresh_token: 'raw' };
    const stored = (over: Record<string, unknown> = {}) => ({
      id: 'rt1',
      clientId: CLIENT,
      userId: USER,
      companyId: null,
      scope: 'openid',
      resource: null,
      dpopJkt: null,
      revoked: false,
      revokedAt: null,
      graceReplay: null,
      graceReplayUntil: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: person(),
      ...over,
    });
    const holding = (row: Record<string, unknown> | null) => {
      const t = build();
      t.prisma.refreshToken.findUnique.mockResolvedValue(row);
      return t;
    };

    it('a token nobody issued: invalid_grant, with no account', async () => {
      const t = holding(null);
      expect(body(await t.ask(refresh))).toEqual({
        error: 'invalid_grant',
        error_description: 'Invalid refresh token',
      });
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason: 'invalid_grant',
          clientId: CLIENT,
          subjectUserId: null,
          details: { grant: 'refresh_token' },
        }),
      ]);
    });

    it.each([
      [
        'issued to another client',
        { clientId: 'other' },
        'client_mismatch',
        'Invalid refresh token',
      ],
      ['past its lifetime', { expiresAt: new Date(0) }, 'token_expired', 'Refresh token expired'],
    ])('a token %s: %s, and the account', async (_name, over, reason, description) => {
      const t = holding(stored(over));
      expect(body(await t.ask(refresh))).toEqual({
        error: 'invalid_grant',
        error_description: description,
      });
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason,
          subjectUserId: USER,
          clientId: CLIENT,
        }),
      ]);
    });

    it('a rotation another request won: refresh_rotated', async () => {
      const t = holding(stored());
      t.prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
      expect(body(await t.ask(refresh))).toEqual({
        error: 'invalid_grant',
        error_description: 'Refresh token already rotated',
      });
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason: 'refresh_rotated',
          subjectUserId: USER,
        }),
      ]);
    });

    it('a rotated token presented again: token.refresh.reuse_detected alone', async () => {
      const t = holding(stored({ revoked: true, revokedAt: new Date(Date.now() - 3_600_000) }));
      expect(body(await t.ask(refresh))).toEqual({
        error: 'invalid_grant',
        error_description: 'Refresh token revoked',
      });
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refresh.reuse_detected',
          reason: 'refresh_reuse',
          subjectUserId: USER,
          clientId: CLIENT,
        }),
      ]);
    });

    it.each(HELD)('the token of %s: %s', async (_name, over, reason, answer) => {
      const t = holding(stored({ user: person(over) }));
      expect(body(await t.ask(refresh))).toEqual(answer);
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason,
          subjectUserId: USER,
          details: { grant: 'refresh_token' },
        }),
      ]);
    });
  });

  describe('device_code', () => {
    const poll = { grant_type: DEVICE, device_code: 'd' };
    const stored = (over: Record<string, unknown> = {}) => ({
      id: 'da1',
      clientId: CLIENT,
      userId: null,
      status: 'pending',
      scope: 'openid',
      resource: null,
      interval: 5,
      lastPolledAt: null,
      passkeyAuthAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      ...over,
    });
    const holding = (row: Record<string, unknown> | null) => {
      const t = build();
      t.prisma.deviceAuthorization.findUnique.mockResolvedValue(row);
      return t;
    };

    it.each([
      ['a device code nobody issued', null, 'invalid_grant'],
      ['a device code of another client', stored({ clientId: 'other' }), 'invalid_grant'],
      ['a device code past its lifetime', stored({ expiresAt: new Date(0) }), 'expired_token'],
      ['a device code the person refused', stored({ status: 'denied' }), 'access_denied'],
    ])('%s: %s', async (_name, row, reason) => {
      const t = holding(row);
      expect(body(await t.ask(poll))).toEqual({ error: reason });
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason,
          clientId: CLIENT,
          details: { grant: 'device_code' },
        }),
      ]);
    });

    it.each([
      ['before the person decided', stored(), 'authorization_pending'],
      ['too fast', stored({ lastPolledAt: new Date() }), 'slow_down'],
    ])('a poll %s is answered %s and is not a refusal', async (_name, row, answer) => {
      const t = holding(row);
      expect(body(await t.ask(poll))).toEqual({ error: answer });
      expect(events.records).toEqual([]);
      expect(t.metrics.tokenFailures.inc).not.toHaveBeenCalled();
    });

    it.each(HELD)('a device approved by %s: %s', async (_name, over, reason, answer) => {
      const t = holding(stored({ status: 'approved', userId: USER }));
      t.prisma.user.findUnique.mockResolvedValue(person(over));
      expect(body(await t.ask(poll))).toEqual(answer);
      expect(refusals()).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          reason,
          subjectUserId: USER,
          details: { grant: 'device_code' },
        }),
      ]);
    });
  });
});
