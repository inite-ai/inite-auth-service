import { StepUpService } from '../../oauth/step-up.service';
import { FederationService } from '../federation/federation.service';
import { sameState } from '../federation/federation-state-cookie';
import { OtpService } from '../otp/otp.service';
import { PasskeyNoticeService } from '../passkey-notice.service';
import { TelegramLinkService } from '../telegram/telegram-link.service';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { emailLookup } from '../../common/email-identity.test-fixture';

describe('step-up: two factors are two classes of factor', () => {
  const stepUp = new StepUpService();
  it.each([
    [['federated', 'saml'], false],
    [['magic-link', 'otp'], false],
    [['pwd'], false],
    [['pwd', 'otp'], true],
    [['federated', 'otp'], true],
    [['fido', 'mfa'], true],
  ])('%j satisfies acr_values=mfa: %s', (amr, expected) => {
    expect(stepUp.isSatisfied(amr, 'mfa')).toBe(expected);
  });

  it('an SMS step-up code is not sent to a number the caller supplies', async () => {
    const sms = { enabled: true, send: jest.fn(async () => true) };
    const prisma = { $queryRaw: emailLookup(), user: { findUnique: async () => ({ email: 'a@example.com', name: null }) } };
    const otp = new OtpService(prisma as never, {} as never, {} as never, {} as never, sms as never, {} as never, undefined, openMailBudget());
    await expect(otp.requestMfaCode('u1', 'sms', '+14155550123')).rejects.toThrow('no verified phone number');
    expect(sms.send).not.toHaveBeenCalled();
  });
});

describe('federation', () => {
  it('the callback state must be the one this browser started with', () => {
    expect(sameState('abc', 'abc')).toBe(true);
    expect(sameState(undefined, 'abc')).toBe(false);
    expect(sameState('abd', 'abc')).toBe(false);
    expect(sameState('abc', undefined)).toBe(false);
  });

  it('start hands the state back so the controller can bind it to the browser', async () => {
    const redis = { set: jest.fn(async () => undefined) };
    const providers = {
      resolveConfig: () => ({ id: 'google', clientId: 'c', scopes: ['openid'], usesPkce: true }),
      getEndpoints: async () => ({ authorizationEndpoint: 'https://idp.example/auth' }),
      redirectUri: () => 'https://auth.example/cb',
    };
    const federation = new FederationService({} as never, redis as never, {} as never, providers as never);
    const { url, state } = await federation.getAuthorizationUrl('google', { returnTo: '/', oauthParams: {} });
    expect(new URL(url).searchParams.get('state')).toBe(state);
    expect(state.length).toBeGreaterThanOrEqual(32);
  });

  it('an address the provider does not vouch for is not written as the account address', async () => {
    const identity = { createIdentity: jest.fn(async () => ({ id: 'n', did: 'd', email: null, name: null })) };
    const prisma = {
      oAuthIdentity: { findUnique: async () => null, create: jest.fn(async () => ({})) },
      $queryRaw: emailLookup(),
      user: { findUnique: async () => null, update: jest.fn() },
    };
    const federation = new FederationService(prisma as never, {} as never, identity as never, {} as never);
    const profile = { provider: 'oidc', subject: 's', email: 'x@example.com', emailVerified: false, displayName: 'X', avatarUrl: null, raw: {} };
    await federation.resolveUser(profile);
    expect(identity.createIdentity).toHaveBeenCalledWith(undefined, 'X');
    // It stays on the identity row.
    expect(prisma.oAuthIdentity.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ email: 'x@example.com', emailVerified: false }) }),
    );
  });
});

describe('a passkey added or removed is audited and mailed', () => {
  it.each(['added', 'removed'] as const)('%s', async (change) => {
    const audit = { record: jest.fn(async () => undefined) };
    const email = { sendPasskeyChanged: jest.fn(async () => true) };
    const prisma = { $queryRaw: emailLookup(), user: { findUnique: async () => ({ did: 'did:key:u', email: 'a@example.com', name: null }) } };
    await new PasskeyNoticeService(prisma as never, email as never, audit as never).changed('u1', change, 'pk1');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: `passkey.${change}`, sub: 'did:key:u', metadata: { userId: 'u1', passkeyId: 'pk1' } }),
    );
    expect(email.sendPasskeyChanged).toHaveBeenCalledWith({ email: 'a@example.com', name: undefined }, change);
  });
});

describe('Telegram import door', () => {
  it('does not attach a Telegram account to an admin or a disabled account, and is audited', async () => {
    const rows: Record<string, unknown> = {
      'did:key:admin': { id: 'a', metadata: { isSuperadmin: true }, disabledAt: null },
      'did:key:off': { id: 'o', metadata: null, disabledAt: new Date() },
      'did:key:user': { id: 'u', metadata: null, disabledAt: null },
    };
    const prisma = {
      $queryRaw: emailLookup(),
      user: { findUnique: async ({ where }: { where: { did: string } }) => rows[where.did] ?? null },
      oAuthIdentity: { findUnique: async () => null, create: jest.fn(async () => ({})) },
    };
    const audit = { record: jest.fn(async () => undefined) };
    const links = new TelegramLinkService(prisma as never, {} as never, audit as never);
    const { results } = await links.importLinks(
      Object.keys(rows).map((user, i) => ({ user, telegram_id: String(1000 + i) })),
      'product',
    );
    expect(results.map((r) => r.outcome)).toEqual(['no_user', 'no_user', 'created']);
    expect(prisma.oAuthIdentity.create).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ event: 'telegram.links_imported', clientId: 'product' }));
  });
});
