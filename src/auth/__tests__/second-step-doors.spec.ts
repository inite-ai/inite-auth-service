import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import type { Request, Response } from 'express';
import { AuthController } from '../auth.controller';
import { FederationController } from '../federation/federation.controller';
import { STATE_COOKIE } from '../federation/federation-state-cookie';
import { OtpController } from '../otp/otp.controller';
import { PasskeyController } from '../passkey.controller';
import { SamlController } from '../saml/saml.controller';
import { refuseWhereNoSecondStep } from '../session/first-factor';
import { fakeSecondStepGate } from '../session/first-factor.test-fixture';
import { fakeBrowser } from '../session/session.test-fixture';
import { TelegramAuthController } from '../telegram/telegram-auth.controller';
import { WalletAuthController } from '../wallet/wallet-auth.controller';
import { browserAuthentication } from './passkey-response.fixture';

/**
 * Every door that lets a person in by one factor, driven with an account
 * that has two-factor on: the door answers that the second step is owed,
 * hands out no token and no profile, and binds no session. The same door
 * with any other account signs it in as before.
 */
const user = { id: 'user-2fa', did: 'did:key:u', email: 'a@example.test', name: 'A' };
const signedIn = {
  user,
  accessToken: 'session.jwt',
  isNewUser: false,
  oauthParams: { clientId: 'app' },
};
const config = {
  get: (key: string, fallback?: string) =>
    key === 'SESSION_SECRET'
      ? 'secret'
      : key === 'FRONTEND_URL'
        ? 'https://auth.example.test'
        : fallback,
};
const authService = {
  loginWithPassword: jest.fn().mockResolvedValue(signedIn),
  verifyMagicLink: jest.fn().mockResolvedValue(signedIn),
  resetPassword: jest.fn().mockResolvedValue(signedIn),
  generateTokenForUser: jest.fn().mockReturnValue('session.jwt'),
  notifyNewDeviceIfNeeded: jest.fn().mockResolvedValue(undefined),
};
const auth = () => new AuthController(authService as never, config as never);

type Browser = ReturnType<typeof fakeBrowser>;
type Door = (browser: Browser) => Promise<unknown>;
const call = (browser: Browser) =>
  [browser.req as unknown as Request, browser.res as unknown as Response] as const;

/** JSON doors: what the handler returned, or what it wrote with `res.json`. */
const jsonDoors: Record<string, Door> = {
  password: (b) =>
    auth().loginWithPassword({ email: user.email, password: 'x' } as never, ...call(b)),
  'magic link': async (b) => {
    await auth().verifyMagicLink({ token: 't' } as never, ...call(b));
    return b.res.json.mock.calls[0]?.[0];
  },
  'password reset': (b) =>
    auth().resetPassword({ token: 't', password: 'N3w-long-passphrase!' } as never, ...call(b)),
  'email code': async (b) => {
    const otp = { verifyEmailLoginCode: jest.fn().mockResolvedValue({ user, isNewUser: false }) };
    await new OtpController(otp as never, authService as never, config as never).verifyLogin(
      { email: user.email, code: '123456' } as never,
      ...call(b),
    );
    return b.res.json.mock.calls[0]?.[0];
  },
  wallet: async (b) => {
    const wallet = { verifySiweLogin: jest.fn().mockResolvedValue({ user, isNewUser: false }) };
    await new WalletAuthController(wallet as never, authService as never, config as never).verify(
      { message: 'm', signature: 's' } as never,
      ...call(b),
    );
    return b.res.json.mock.calls[0]?.[0];
  },
  'passkey without user verification': (b) => {
    const passkeys = {
      verifyAuthenticationResponse: jest
        .fn()
        .mockResolvedValue({ verified: true, user, userVerified: false }),
    };
    return new PasskeyController(
      authService as never,
      passkeys as never,
      config as never,
    ).verifyAuthentication({ response: browserAuthentication() } as never, ...call(b));
  },
};

/** Redirect doors: where the browser was sent. */
const redirectDoors: Record<string, Door> = {
  'social sign-in': async (b) => {
    const federation = {
      handleCallback: jest
        .fn()
        .mockResolvedValue({
          user,
          isNewUser: false,
          returnTo: 'https://auth.example.test/login?client_id=app',
        }),
    };
    Object.assign(b.req, { cookies: { [STATE_COOKIE]: 'st' } });
    await new FederationController(federation as never, config as never).callback(
      'google',
      { code: 'c', state: 'st' },
      ...call(b),
    );
    return b.res.redirect.mock.calls[0]?.[0];
  },
  SAML: async (b) => {
    const connection = { slug: 'acme' };
    const store = { findEnabledBySlug: jest.fn().mockResolvedValue(connection) };
    const saml = {
      validate: jest.fn().mockResolvedValue({ profile: {}, requestId: 'request-1' }),
      toNormalizedProfile: jest.fn().mockReturnValue({}),
    };
    const accounts = { resolve: jest.fn().mockResolvedValue({ id: user.id }) };
    Object.assign(b.req, { cookies: { '__Host-inite.saml': 'request-1' } });
    await new SamlController(store as never, saml as never, accounts as never, config as never).acs(
      'acme',
      { SAMLResponse: 'x', RelayState: '/login?client_id=app' },
      ...call(b),
    );
    return b.res.redirect.mock.calls[0]?.[0];
  },
  'Telegram widget': async (b) => {
    const telegram = {
      completeWidget: jest.fn().mockResolvedValue({ user, oauthParams: { client_id: 'app' } }),
    };
    Object.assign(b.req, { cookies: {} });
    await new TelegramAuthController(telegram as never, {} as never, config as never).callback(
      {},
      ...call(b),
    );
    return b.res.redirect.mock.calls[0]?.[0];
  },
};

let gate: ReturnType<typeof fakeSecondStepGate>;
afterEach(() => gate.restore());

describe('a door whose first factor succeeded for an account with two-factor on', () => {
  beforeEach(() => {
    gate = fakeSecondStepGate([user.id]);
  });

  it.each(Object.keys(jsonDoors))(
    '%s: answers that the second step is owed, with no token and no profile',
    async (name) => {
      const browser = fakeBrowser();
      const answer = await jsonDoors[name]!(browser);
      expect(answer).toEqual({ mfa_required: true });
      expect(browser.req.session.userId).toBeUndefined();
      expect(browser.req.session.authAt).toBeUndefined();
      expect(gate.opened).toHaveLength(1);
      expect(gate.opened[0]).toMatchObject({ userId: user.id });
      expect(authService.notifyNewDeviceIfNeeded).not.toHaveBeenCalled();
    },
  );

  it.each(Object.keys(redirectDoors))(
    '%s: sends the browser to the second-step page, signed in as nobody',
    async (name) => {
      const browser = fakeBrowser();
      const to = await redirectDoors[name]!(browser);
      expect(to).toBe('https://auth.example.test/login/second-step');
      expect(browser.req.session.userId).toBeUndefined();
      expect(gate.opened[0]?.returnTo).toMatch(
        /^https:\/\/auth\.example\.test\/login(\?client_id=app)?$/,
      );
    },
  );

  it('keeps what the door knew about where the sign-in goes on', async () => {
    await jsonDoors['magic link']!(fakeBrowser());
    await jsonDoors['password reset']!(fakeBrowser());
    expect(gate.opened.map((f) => [f.door, f.amr, f.oauthParams])).toEqual([
      ['magic-link', ['magic-link'], { clientId: 'app' }],
      ['password-reset', ['magic-link'], { clientId: 'app' }],
    ]);
  });

  it('a door without a page of this server refuses, naming the hosted sign-in', async () => {
    const refused = refuseWhereNoSecondStep(user.id, ['federated']);
    await expect(refused).rejects.toMatchObject({
      status: 403,
      response: { error: 'second_factor_required' },
    });
    await expect(refuseWhereNoSecondStep('someone-else', ['federated'])).resolves.toBeUndefined();
  });
});

describe('the same doors for an account without two-factor', () => {
  beforeEach(() => {
    gate = fakeSecondStepGate();
    jest.clearAllMocks();
  });

  it.each(Object.keys(jsonDoors))('%s: signs in and hands out the token', async (name) => {
    const browser = fakeBrowser();
    const answer = await jsonDoors[name]!(browser);
    expect(answer).toMatchObject({ access_token: 'session.jwt', user: { id: user.id } });
    expect(browser.req.session.userId).toBe(user.id);
    expect(gate.opened).toEqual([]);
  });

  it.each(Object.keys(redirectDoors))('%s: binds the session and goes on', async (name) => {
    const browser = fakeBrowser();
    const to = await redirectDoors[name]!(browser);
    expect(String(to)).toContain('https://auth.example.test/login');
    expect(String(to)).not.toContain('second-step');
    expect(browser.req.session.userId).toBe(user.id);
  });
});

/**
 * The gate is one function. A door that bound a session itself would skip
 * it, so nothing under src/ binds one except through it.
 */
describe('no door binds a session past the gate', () => {
  const src = join(__dirname, '..', '..');
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
      return /\.ts$/.test(name) && !/\.(spec|test-fixture)\.ts$/.test(name) ? [path] : [];
    });
  const using = (pattern: RegExp) =>
    files(src)
      .filter((path) => pattern.test(readFileSync(path, 'utf8')))
      .map((path) => relative(src, path))
      .sort();

  it('establishSession is called by the gate, the completed second step and the two step-ups only', () => {
    expect(using(/\bestablishSession\(/)).toEqual([
      'auth/passkey-step-up.controller.ts',
      'auth/second-step/second-step.service.ts',
      'auth/session/establish-session.ts',
      'auth/session/first-factor.ts',
      'identity/two-factor-step-up.controller.ts',
    ]);
  });

  it('only establishSession writes the account into a session', () => {
    expect(using(/session\.userId\s*=[^=]/)).toEqual(['auth/session/establish-session.ts']);
  });
});
