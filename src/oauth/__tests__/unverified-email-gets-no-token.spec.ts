import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AuthController, SIGNUP_ANSWER } from '../../auth/auth.controller';
import { AuthService } from '../../auth/auth.service';
import { IdentityEmailService } from '../../identity/identity-email.service';
import {
  REQUIRE_VERIFIED_EMAIL,
  hasUnverifiedPasswordEmail,
  refuseUnverifiedEmail,
} from '../../auth/verified-email';
import { settingDef } from '../../common/settings/settings.registry';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { PrismaService } from '../../prisma/prisma.service';
import { ConsentService } from '../consent.service';
import { DeviceFlowService } from '../device-flow.service';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { OAuthService } from '../oauth.service';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { emailLookup } from '../../common/email-identity.test-fixture';

/**
 * A password sign-up proves nothing about the address typed. Until it is
 * verified the account is a sign-in at this server only: no authorization
 * code, consent, device approval or token pair (issue #361).
 */
const UNVERIFIED = { email: 'new@example.com', emailVerified: false, passwordHash: 'bcrypt-hash' };
const DENIED = {
  status: 403,
  response: { error: 'access_denied', error_description: 'The e-mail address must be verified first' },
};

const ON = fakeSettings({});
const OFF = fakeSettings({ [REQUIRE_VERIFIED_EMAIL]: 'false' });

function prismaWith(user: Record<string, unknown> | null) {
  return {
    $queryRaw: emailLookup(),
    user: { findUnique: jest.fn(async () => user) },
    oAuthConsent: { findUnique: jest.fn(async () => null), upsert: jest.fn(), create: jest.fn() },
    oAuthClient: { findUnique: jest.fn(async () => null) },
    deviceAuthorization: { findUnique: jest.fn(async () => null), findFirst: jest.fn(async () => null) },
    oAuthIdentity: { findFirst: jest.fn(async () => null) },
  };
}

describe('who is held until the e-mail is verified', () => {
  it('is on unless an operator turns it off', () => {
    expect(settingDef(REQUIRE_VERIFIED_EMAIL)).toMatchObject({ type: 'flag', default: 'true' });
    expect(ON.flag(REQUIRE_VERIFIED_EMAIL)).toBe(true);
  });

  it('holds a password account whose address is not verified', () => {
    expect(hasUnverifiedPasswordEmail(UNVERIFIED)).toBe(true);
  });

  it.each([
    ['a verified password account', { ...UNVERIFIED, emailVerified: true }],
    ['a wallet-only or Telegram-only account (no e-mail)', { email: null, emailVerified: false, passwordHash: null }],
    ['a federated account the provider did not vouch for (no password)', { email: 'f@example.com', emailVerified: false, passwordHash: null }],
    ['a provisioned or invited member (no password yet)', { email: 'm@example.com', emailVerified: false, passwordHash: null }],
    ['nobody', null],
  ])('does not hold %s', (_who, user) => {
    expect(hasUnverifiedPasswordEmail(user)).toBe(false);
  });

  it('fails closed when a caller has no settings to ask', async () => {
    await expect(refuseUnverifiedEmail(prismaWith(UNVERIFIED), undefined, 'u1')).rejects.toMatchObject(DENIED);
  });

  it('lets the account through when the operator turned the rule off', async () => {
    await expect(refuseUnverifiedEmail(prismaWith(UNVERIFIED), OFF, 'u1')).resolves.toBeUndefined();
  });
});

describe('an unverified password account authorizes nothing', () => {
  const oauth = (prisma: unknown) =>
    new OAuthService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { parse: () => undefined } as never,
      undefined,
      ON,
    );
  const code = { userId: 'u1', clientId: 'app', redirectUri: 'https://app.example/cb', scope: 'openid', codeChallenge: 'c', codeChallengeMethod: 'S256' };

  it('gets no authorization code', async () => {
    const prisma = prismaWith(UNVERIFIED);
    await expect(oauth(prisma).createAuthorizationCode(code as never)).rejects.toMatchObject(DENIED);
    // Refused before the client is even looked up: nothing is written.
    expect(prisma.oAuthClient.findUnique).not.toHaveBeenCalled();
  });

  it('records no consent', async () => {
    const prisma = prismaWith(UNVERIFIED);
    await expect(new ConsentService(prisma as never, ON).record({ userId: 'u1', clientId: 'app', scope: 'openid' })).rejects.toMatchObject(DENIED);
    expect(prisma.oAuthConsent.findUnique).not.toHaveBeenCalled();
  });

  it('approves no device', async () => {
    const prisma = prismaWith(UNVERIFIED);
    await expect(
      new DeviceFlowService(prisma as never, ON).approve({ userCode: 'ABCD-EFGH', userId: 'u1' }),
    ).rejects.toMatchObject(DENIED);
  });

  it.each([
    ['once verified', { ...UNVERIFIED, emailVerified: true }],
    ['with no e-mail at all', { email: null, emailVerified: false, passwordHash: null }],
    ['with no password', { email: 'm@example.com', emailVerified: false, passwordHash: null }],
  ])('passes the same valves %s', async (_when, user) => {
    const prisma = prismaWith(user);
    // Past the valve: the code path goes on to look the client up.
    await oauth(prisma).createAuthorizationCode(code as never).catch(() => undefined);
    expect(prisma.oAuthClient.findUnique).toHaveBeenCalled();
    await new ConsentService(prisma as never, ON).record({ userId: 'u1', clientId: 'app', scope: 'openid' }).catch(() => undefined);
    expect(prisma.oAuthConsent.findUnique).toHaveBeenCalled();
    // The device valve passes too: the answer is about the code, not the account.
    await expect(
      new DeviceFlowService(prisma as never, ON).approve({ userCode: 'ABCD-EFGH', userId: 'u1' }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('an unverified password account is issued no token pair', () => {
  function issuerWith(user: Record<string, unknown>, settings = ON) {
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
      settings,
    );
    return { issuer, prisma };
  }
  const NO_TOKEN = {
    status: 400,
    response: { error: 'access_denied', error_description: 'The e-mail address must be verified first' },
  };

  it('on a new grant', async () => {
    const { issuer, prisma } = issuerWith(UNVERIFIED);
    await expect(
      issuer.generateTokens({ user: { id: 'u1', did: 'did:key:abc', ...UNVERIFIED } as never, clientId: 'app', scope: 'openid' }),
    ).rejects.toMatchObject(NO_TOKEN);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('on a refresh token it was given before the rule', async () => {
    const { issuer, prisma } = issuerWith(UNVERIFIED);
    await expect(issuer.refreshAccessToken('raw', 'app')).rejects.toMatchObject(NO_TOKEN);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it.each([
    ['a verified password account', { ...UNVERIFIED, emailVerified: true }, ON],
    ['a wallet-only or Telegram-only account', { email: null, emailVerified: false, passwordHash: null }, ON],
    ['a federated, provisioned or invited account without a password', { email: 'm@example.com', emailVerified: false, passwordHash: null }, ON],
    ['anyone, with the rule turned off', UNVERIFIED, OFF],
  ])('still refreshes for %s', async (_who, user, settings) => {
    const { issuer } = issuerWith(user, settings);
    await expect(issuer.refreshAccessToken('raw', 'app')).resolves.toMatchObject({ accessToken: 'signed.jwt' });
  });
});

describe('the way to a verified address stays open', () => {
  const user = { id: 'u1', did: 'did:x', email: 'a@example.com', emailVerified: false, name: null };
  function build() {
    const prisma = {
      $queryRaw: emailLookup(),
      user: {
        findUnique: jest.fn(async () => null),
        findFirst: jest.fn(async () => ({ ...user, passwordResetExpires: new Date(Date.now() + 60_000) })),
        update: jest.fn(async () => user),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const service = new AuthService(
      prisma as never,
      { createIdentity: jest.fn(async () => user) } as never,
      {} as never,
      { sendWelcome: jest.fn(async () => true) } as never,
      { sign: () => 'session.jwt' } as never,
      { get: () => '' } as never,
      { assertNotBreached: jest.fn() } as never,
      {} as never,
      {} as never,
      { assertMayRegister: jest.fn(), countSignup: jest.fn() } as never,
      undefined,
      { endSessions: jest.fn(), proveEmail: jest.fn() } as never,
      openMailBudget(),
    );
    return { service, prisma };
  }

  it('a password sign-up is sent the verification link, and is answered without a token', async () => {
    const identityEmail = { sendVerificationBestEffort: jest.fn(async () => undefined) };
    const controller = new AuthController(build().service, { get: () => 'x' } as never, identityEmail as never);
    const result = await controller.registerWithPassword(
      { email: 'a@example.com', password: 'correct horse battery' } as never,
      {} as never,
      {} as never,
    );
    expect(identityEmail.sendVerificationBestEffort).toHaveBeenCalledWith('u1');
    // The answer is the same for a new and a taken address, so it carries
    // no token; the account signs in here with its password to resend.
    expect(result).toEqual(SIGNUP_ANSWER);
  });

  it('a failed verification mail does not fail the sign-up', async () => {
    const service = new IdentityEmailService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, openMailBudget(), {} as never);
    jest.spyOn(service, 'resendEmailVerification').mockRejectedValue(new Error('smtp down'));
    await expect(service.sendVerificationBestEffort('u1')).resolves.toBeUndefined();
  });

  it('a password reset by the mailed link verifies the address', async () => {
    const { service, prisma } = build();
    await service.resetPassword('token', 'N3w-long-passphrase!');
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ emailVerified: true }) }),
    );
  });
});
