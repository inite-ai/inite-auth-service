import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import {
  EMAIL_MISSING_REASON,
  REQUIRE_EMAIL_FOR_TOKENS,
  REQUIRE_EMAIL_SINCE,
  emailRequiredSince,
  heldWithoutEmail,
} from '../../auth/email-required';
import { refuseUnverifiedEmail } from '../../auth/verified-email';
import { settingDef } from '../../common/settings/settings.registry';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { PrismaService } from '../../prisma/prisma.service';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../../security-events/security-events.test-fixture';
import { ConsentService } from '../consent.service';
import { DeviceFlowService } from '../device-flow.service';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { OAuthService } from '../oauth.service';

/**
 * An account created without an e-mail address (first sign-in by wallet) is
 * a sign-in at this server only until it adds and verifies one: no
 * authorization code, consent, device approval or token pair. Accounts
 * created before the rule's line keep what they have, and so does an account
 * with a contact somebody proved another way: an organisation's SAML
 * connection, or a Telegram user a bot's signature proved.
 */
const SINCE = '2026-12-01T00:00:00.000Z';
const AFTER = new Date('2026-12-02T10:00:00.000Z');
const BEFORE = new Date('2026-11-30T10:00:00.000Z');

const NEW_WALLET_ACCOUNT = {
  email: null,
  emailVerified: false,
  passwordHash: null,
  createdAt: AFTER,
};
const OLD_WALLET_ACCOUNT = { ...NEW_WALLET_ACCOUNT, createdAt: BEFORE };
const ATTACHED = { ...NEW_WALLET_ACCOUNT, email: 'owner@example.com', emailVerified: true };

const ON = fakeSettings({ [REQUIRE_EMAIL_SINCE]: SINCE });
const OFF = fakeSettings({ [REQUIRE_EMAIL_SINCE]: SINCE, [REQUIRE_EMAIL_FOR_TOKENS]: 'false' });
const NO_LINE = fakeSettings({});

const DENIED = {
  status: 403,
  response: {
    error: 'access_denied',
    error_description: 'An e-mail address must be added and verified first',
  },
};
const NO_TOKEN = { ...DENIED, status: 400 };

/** The linked sign-ins of the account, by provider, as the `oauth_identities` rows name them. */
type Providers = readonly string[];
const WALLET_ONLY: Providers = [];
const SAML: Providers = ['saml:acme'];
const TELEGRAM: Providers = ['telegram'];
/** A provider that vouched for no address, and one whose name only begins like Telegram's. */
const NEITHER: Providers = ['github', 'telegram-lookalike'];

interface IdentityWhere {
  OR: Array<{ provider: string | { startsWith: string } }>;
}
/** `findFirst` as the database answers it: the first of the account's rows the filter matches. */
const identityLookup = (providers: Providers) =>
  jest.fn(async ({ where }: { where: IdentityWhere }) => {
    const found = providers.find((provider) =>
      where.OR.some((clause) =>
        typeof clause.provider === 'string'
          ? clause.provider === provider
          : provider.startsWith(clause.provider.startsWith),
      ),
    );
    return found ? { id: `identity-${found}` } : null;
  });

function prismaWith(user: Record<string, unknown> | null, providers: Providers = WALLET_ONLY) {
  return {
    user: { findUnique: jest.fn(async () => user) },
    oAuthIdentity: { findFirst: identityLookup(providers) },
    oAuthConsent: { findUnique: jest.fn(async () => null), upsert: jest.fn(), create: jest.fn() },
    oAuthClient: { findUnique: jest.fn(async () => null) },
    deviceAuthorization: {
      findUnique: jest.fn(async () => null),
      findFirst: jest.fn(async () => null),
    },
  };
}

let events: CapturedSecurityEvents;
beforeEach(() => (events = captureSecurityEvents()));
afterEach(() => events.restore());

describe('who is held until an e-mail address is added', () => {
  it('is on unless an operator turns it off, and has no line until the server draws one', () => {
    expect(settingDef(REQUIRE_EMAIL_FOR_TOKENS)).toMatchObject({ type: 'flag', default: 'true' });
    expect(settingDef(REQUIRE_EMAIL_SINCE)?.default).toBeUndefined();
    expect(emailRequiredSince(NO_LINE)).toBeNull();
    expect(emailRequiredSince(ON)?.toISOString()).toBe(SINCE);
    expect(emailRequiredSince(OFF)).toBeNull();
    expect(emailRequiredSince(fakeSettings({ [REQUIRE_EMAIL_SINCE]: 'yesterday' }))).toBeNull();
  });

  it('does not change whether a wallet opens an account: that switch keeps its default', () => {
    expect(settingDef('WALLET_SIGNUP_ENABLED')?.default).toBe('true');
  });

  const held = (
    user: Record<string, unknown> | null,
    settings = ON,
    providers: Providers = WALLET_ONLY,
  ) => heldWithoutEmail(prismaWith(null, providers), settings, user && { id: 'u1', ...user });

  it('holds an account created without an address at or after the line', async () => {
    await expect(held(NEW_WALLET_ACCOUNT)).resolves.toBe(true);
    await expect(held({ ...NEW_WALLET_ACCOUNT, createdAt: new Date(SINCE) })).resolves.toBe(true);
  });

  it('holds it whatever else it signs in by, when that proves no contact', async () => {
    await expect(held(NEW_WALLET_ACCOUNT, ON, NEITHER)).resolves.toBe(true);
  });

  it.each([
    ['an account created before the line (it keeps what it has)', OLD_WALLET_ACCOUNT, ON, WALLET_ONLY],
    ['the same account once it has added and verified an address', ATTACHED, ON, WALLET_ONLY],
    ["an account an organisation's SAML connection signs in", NEW_WALLET_ACCOUNT, ON, SAML],
    ["an account of a Telegram user a bot's signature proved", NEW_WALLET_ACCOUNT, ON, TELEGRAM],
    ['anybody while the rule is off', NEW_WALLET_ACCOUNT, OFF, WALLET_ONLY],
    ['anybody while no line is drawn', NEW_WALLET_ACCOUNT, NO_LINE, WALLET_ONLY],
    ['an account whose creation time was not loaded', { email: null }, ON, WALLET_ONLY],
    ['nobody', null, ON, WALLET_ONLY],
  ])('does not hold %s', async (_who, user, settings, providers) => {
    await expect(held(user, settings, providers)).resolves.toBe(false);
  });

  it('asks about a SAML or Telegram identity only for an account it would hold', async () => {
    const prisma = prismaWith(null);
    await heldWithoutEmail(prisma, ON, { id: 'u1', ...OLD_WALLET_ACCOUNT });
    expect(prisma.oAuthIdentity.findFirst).not.toHaveBeenCalled();
    await heldWithoutEmail(prisma, ON, { id: 'u1', ...NEW_WALLET_ACCOUNT });
    expect(prisma.oAuthIdentity.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'u1',
        OR: [{ provider: { startsWith: 'saml:' } }, { provider: 'telegram' }],
      },
      select: { id: true },
    });
  });
});

describe('an account without an address authorizes nothing', () => {
  const oauth = (prisma: unknown, settings = ON) =>
    new OAuthService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { parse: () => undefined } as never,
      undefined,
      settings,
    );
  const code = {
    userId: 'u1',
    clientId: 'app',
    redirectUri: 'https://app.example/cb',
    scope: 'openid',
    codeChallenge: 'c',
    codeChallengeMethod: 'S256',
  };

  it('gets no authorization code, and the refusal is recorded under its own reason', async () => {
    const prisma = prismaWith(NEW_WALLET_ACCOUNT);
    await expect(oauth(prisma).createAuthorizationCode(code as never)).rejects.toMatchObject(
      DENIED,
    );
    expect(prisma.oAuthClient.findUnique).not.toHaveBeenCalled();
    expect(events.records).toEqual([
      expect.objectContaining({
        event: 'token.refused',
        reason: EMAIL_MISSING_REASON,
        subjectUserId: 'u1',
      }),
    ]);
  });

  it('records no consent', async () => {
    const prisma = prismaWith(NEW_WALLET_ACCOUNT);
    await expect(
      new ConsentService(prisma as never, ON).record({ userId: 'u1', clientId: 'app', scope: 'openid' }),
    ).rejects.toMatchObject(DENIED);
    expect(prisma.oAuthConsent.findUnique).not.toHaveBeenCalled();
  });

  it('approves no device', async () => {
    await expect(
      new DeviceFlowService(prismaWith(NEW_WALLET_ACCOUNT) as never, ON).approve({
        userCode: 'ABCD-EFGH',
        userId: 'u1',
      }),
    ).rejects.toMatchObject(DENIED);
  });

  it('is still held with the older rule for password accounts turned off', async () => {
    const both = fakeSettings({ [REQUIRE_EMAIL_SINCE]: SINCE, REQUIRE_VERIFIED_EMAIL: 'false' });
    await expect(
      refuseUnverifiedEmail(prismaWith(NEW_WALLET_ACCOUNT), both, 'u1'),
    ).rejects.toMatchObject(DENIED);
  });

  it.each([
    ['created before the line', OLD_WALLET_ACCOUNT, ON, WALLET_ONLY],
    ['once the address is added and verified', ATTACHED, ON, WALLET_ONLY],
    ['with the rule turned off', NEW_WALLET_ACCOUNT, OFF, WALLET_ONLY],
    ['before the server has drawn the line', NEW_WALLET_ACCOUNT, NO_LINE, WALLET_ONLY],
    ['when it is a Telegram user a bot proved', NEW_WALLET_ACCOUNT, ON, TELEGRAM],
  ])('passes the same valves %s', async (_when, user, settings, providers) => {
    const prisma = prismaWith(user, providers);
    await oauth(prisma, settings)
      .createAuthorizationCode(code as never)
      .catch(() => undefined);
    expect(prisma.oAuthClient.findUnique).toHaveBeenCalled();
    await new ConsentService(prisma as never, settings)
      .record({ userId: 'u1', clientId: 'app', scope: 'openid' })
      .catch(() => undefined);
    expect(prisma.oAuthConsent.findUnique).toHaveBeenCalled();
    await expect(
      new DeviceFlowService(prisma as never, settings).approve({
        userCode: 'ABCD-EFGH',
        userId: 'u1',
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(events.records).toEqual([]);
  });
});

describe('an account without an address is issued no token pair', () => {
  function issuerWith(
    user: Record<string, unknown>,
    settings = ON,
    providers: Providers = WALLET_ONLY,
  ) {
    const prisma = {
      oAuthClient: { findUnique: jest.fn().mockResolvedValue({ companyId: null }) },
      oAuthIdentity: { findFirst: identityLookup(providers) },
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
      membership: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    };
    const config = {
      get: (k: string, d?: string) =>
        k === 'REFRESH_TOKEN_HMAC_SECRET' ? 'test-secret' : (d ?? ''),
    } as unknown as ConfigService;
    const issuer = new OAuthTokenIssuerService(
      prisma as unknown as PrismaService,
      { sign: () => 'signed.jwt' } as unknown as JwtService,
      config,
      settings,
    );
    return { issuer, prisma };
  }

  it('on a new grant', async () => {
    const { issuer, prisma } = issuerWith(NEW_WALLET_ACCOUNT);
    await expect(
      issuer.generateTokens({
        user: { id: 'u1', did: 'did:key:abc', ...NEW_WALLET_ACCOUNT } as never,
        clientId: 'app',
        scope: 'openid',
      }),
    ).rejects.toMatchObject(NO_TOKEN);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    expect(events.records).toEqual([
      expect.objectContaining({
        event: 'token.refused',
        reason: EMAIL_MISSING_REASON,
        subjectUserId: 'u1',
      }),
    ]);
  });

  it('on a refresh token it holds', async () => {
    const { issuer, prisma } = issuerWith(NEW_WALLET_ACCOUNT);
    await expect(issuer.refreshAccessToken('raw', 'app')).rejects.toMatchObject(NO_TOKEN);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it.each([
    [
      'an account created before the line, on the refresh token it already holds',
      OLD_WALLET_ACCOUNT,
      ON,
      WALLET_ONLY,
    ],
    ['the account once its address is added and verified', ATTACHED, ON, WALLET_ONLY],
    ["an account an organisation's SAML connection signs in", NEW_WALLET_ACCOUNT, ON, SAML],
    ["an account of a Telegram user a bot's signature proved", NEW_WALLET_ACCOUNT, ON, TELEGRAM],
    ['anyone, with the rule turned off', NEW_WALLET_ACCOUNT, OFF, WALLET_ONLY],
    ['anyone, before the line is drawn', NEW_WALLET_ACCOUNT, NO_LINE, WALLET_ONLY],
  ])('still refreshes for %s', async (_who, user, settings, providers) => {
    const { issuer } = issuerWith(user, settings, providers);
    await expect(issuer.refreshAccessToken('raw', 'app')).resolves.toMatchObject({
      accessToken: 'signed.jwt',
    });
  });

  it('issues a new grant to a Telegram account with no address, and records no refusal', async () => {
    const { issuer, prisma } = issuerWith(NEW_WALLET_ACCOUNT, ON, TELEGRAM);
    await expect(
      issuer.generateTokens({
        user: { id: 'u1', did: 'did:key:abc', ...NEW_WALLET_ACCOUNT } as never,
        clientId: 'app',
        scope: 'openid',
      }),
    ).resolves.toMatchObject({ accessToken: 'signed.jwt' });
    expect(prisma.refreshToken.create).toHaveBeenCalled();
    expect(events.records.filter((e) => e.event === 'token.refused')).toEqual([]);
  });
});
