import type { Request, Response } from 'express';
import { HealthController } from '../../common/health.controller';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { decode, USERS, world } from '../../tokens/__tests__/token-claims.fixture';
import { AuthorizationDetailsService } from '../authorization-details.service';
import { AuthorizeRequestResolver } from '../authorize-request-resolver.service';
import { ConsentTicketService } from '../consent-ticket.service';
import type { AuthorizeQuery } from '../dto/oauth-requests';
import { OAuthConsentController } from '../oauth-consent.controller';
import { OAuthRequestController } from '../oauth-request.controller';
import { OAuthController } from '../oauth.controller';
import { OAuthService } from '../oauth.service';
import type { ParPayload } from '../par.service';
import { RequestObjectService } from '../request-object.service';
import { StepUpService } from '../step-up.service';
import { freshnessInMemory } from './auth-freshness.fixture';

/**
 * OIDC Core §3.1.2.1 `max_age` and `prompt=login`, and §2 `auth_time`.
 *
 * The property: a relying party that asked for a recent sign-in gets a code
 * only from a session that is one. The request crosses the browser between
 * GET /authorize, the sign-in pages and the consent endpoints, so the rule is
 * checked where the code is made (OAuthService.createAuthorizationCode, the
 * real one below) against what the server itself kept for the PKCE challenge,
 * not against what the page repeats.
 */
const FRONTEND = 'https://auth.inite.test';
const REDIRECT = 'https://rp.example/callback';
const T0 = Date.parse('2026-03-01T10:00:00.000Z');
const MINUTE = 60_000;

const CLIENT = {
  clientId: 'partner-app',
  name: 'Example App',
  firstParty: false,
  companyId: null,
  redirectUris: [REDIRECT],
  allowedScopes: ['openid', 'profile'],
};

const QUERY: AuthorizeQuery = {
  response_type: 'code',
  client_id: CLIENT.clientId,
  redirect_uri: REDIRECT,
  scope: 'openid',
  state: 'st-1',
  code_challenge: 'challenge-1',
  code_challenge_method: 'S256',
  nonce: 'n-1',
};

/** What the consent page posts: the carried parameters, never `prompt`. */
const ASK = {
  clientId: CLIENT.clientId,
  redirectUri: REDIRECT,
  scope: 'openid',
  state: 'st-1',
  codeChallenge: 'challenge-1',
  codeChallengeMethod: 'S256',
  nonce: 'n-1',
};

function ticketStore() {
  const store = new Map<string, string>();
  return {
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    getDel: jest.fn(async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    }),
  };
}

function setup(opts: { consentRequired?: boolean } = {}) {
  const codes: Array<Record<string, unknown>> = [];
  const prisma = {
    user: {
      findUnique: jest.fn(async () => ({
        id: 'u1',
        email: 'pat@example.test',
        emailVerified: true,
      })),
    },
    oAuthClient: { findUnique: jest.fn(async () => CLIENT) },
    authorizationCode: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => void codes.push(data)),
    },
  };
  const { freshness } = freshnessInMemory();
  const oauth = new OAuthService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    new AuthorizationDetailsService(fakeSettings({})),
    undefined,
    undefined,
    undefined,
    undefined,
    freshness,
  );
  const registry = {
    validateClient: jest.fn(async () => CLIENT),
    validateRedirectUri: jest.fn((c: typeof CLIENT, uri: string) => c.redirectUris.includes(uri)),
    validateGrantType: jest.fn(),
  };
  const par = { consume: jest.fn(async (): Promise<ParPayload | null> => null) };
  const consent = {
    isRequired: jest.fn(async () => opts.consentRequired ?? false),
    pending: jest.fn(async () => ({
      required: opts.consentRequired ?? false,
      newScopes: ['openid'],
      approvedScopes: [],
    })),
    record: jest.fn(),
  };
  const stepUp = new StepUpService();
  const authorize = new OAuthController(
    oauth,
    new AuthorizeRequestResolver(
      oauth,
      registry as never,
      par as never,
      { resolve: jest.fn() } as never,
    ),
    stepUp,
    consent as never,
    freshness,
  );
  const consentController = new OAuthConsentController(
    oauth,
    registry as never,
    consent as never,
    new ConsentTicketService(ticketStore() as never),
    stepUp,
    freshness,
  );
  return { authorize, consentController, codes, par, prisma };
}

/** A browser session authenticated at `authAt`; none when it is left out. */
function browser(authAt?: number, sessionID = 's1'): Request {
  const session = authAt === undefined ? undefined : { userId: 'u1', amr: ['pwd'], authAt };
  return {
    sessionID,
    session,
    user: session ? { userId: 'u1' } : undefined,
    headers: { host: 'auth-api.inite.test' },
  } as unknown as Request;
}

async function go(controller: OAuthController, query: AuthorizeQuery, req: Request): Promise<URL> {
  const res = { redirect: jest.fn() };
  await controller.authorize(query, req, res as unknown as Response);
  expect(res.redirect).toHaveBeenCalledTimes(1);
  return new URL(res.redirect.mock.calls[0][0] as string);
}

const STALE = { status: 401, response: { error: 'insufficient_user_authentication' } };

describe('max_age and prompt=login at authorization', () => {
  const previousFrontend = process.env.FRONTEND_URL;
  beforeAll(() => {
    process.env.FRONTEND_URL = FRONTEND;
  });
  afterAll(() => {
    if (previousFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = previousFrontend;
  });
  beforeEach(() => jest.useFakeTimers().setSystemTime(T0));
  afterEach(() => jest.useRealTimers());

  describe('max_age', () => {
    it('a session older than max_age is sent to sign in, and the same request resumed afterwards gets the code', async () => {
      const { authorize, codes } = setup();
      const query = { ...QUERY, max_age: '300' };

      const first = await go(authorize, query, browser(T0 - 6 * MINUTE));
      expect(first.origin + first.pathname).toBe(`${FRONTEND}/login`);
      expect(first.searchParams.get('account')).toBe('login');
      expect(first.searchParams.get('max_age')).toBe('300');
      expect(first.searchParams.get('code_challenge')).toBe('challenge-1');
      expect(codes).toHaveLength(0);

      jest.setSystemTime(T0 + MINUTE);
      const signedInAt = T0 + MINUTE - 5000;
      const resumed = await go(authorize, query, browser(signedInAt));
      expect(resumed.origin + resumed.pathname).toBe(REDIRECT);
      expect(resumed.searchParams.get('code')).toBeTruthy();
      expect(resumed.searchParams.get('state')).toBe('st-1');
      expect(codes).toHaveLength(1);
      expect(codes[0]!.authTime).toEqual(new Date(signedInAt));
    });

    it('a session within max_age gets the code at once', async () => {
      const { authorize, codes } = setup();
      const answer = await go(authorize, { ...QUERY, max_age: '300' }, browser(T0 - 4 * MINUTE));
      expect(answer.searchParams.get('code')).toBeTruthy();
      expect(codes[0]!.authTime).toEqual(new Date(T0 - 4 * MINUTE));
    });

    it('max_age=0 asks for a sign-in even of a session authenticated a second ago, once', async () => {
      const { authorize, codes } = setup();
      const query = { ...QUERY, max_age: '0' };
      const first = await go(authorize, query, browser(T0 - 1000));
      expect(first.pathname).toBe('/login');
      expect(first.searchParams.get('account')).toBe('login');
      expect(first.searchParams.get('max_age')).toBe('0');
      expect(codes).toHaveLength(0);

      jest.setSystemTime(T0 + MINUTE);
      const resumed = await go(authorize, query, browser(T0 + 30_000));
      expect(resumed.searchParams.get('code')).toBeTruthy();
    });

    it('a small max_age is met by the sign-in it caused, however long the next step takes', async () => {
      const { authorize, consentController, codes } = setup();
      const query = { ...QUERY, max_age: '2' };
      expect((await go(authorize, query, browser(T0 - MINUTE))).pathname).toBe('/login');

      jest.setSystemTime(T0 + MINUTE);
      const signedIn = browser(T0 + 20_000);
      expect(await consentController.request(signedIn, { ...ASK, maxAge: '2' })).toMatchObject({
        required: false,
      });
      expect((await go(authorize, query, signedIn)).searchParams.get('code')).toBeTruthy();
      // The session the request found is still refused.
      await expect(consentController.request(browser(T0 - MINUTE), ASK)).rejects.toMatchObject(
        STALE,
      );
      expect(codes).toHaveLength(2);
    });

    it.each(['abc', '-1', '1.5', '1e3', ' '])(
      'max_age=%p is refused as invalid_request',
      async (value) => {
        const { authorize, codes } = setup();
        const res = { redirect: jest.fn() };
        await expect(
          authorize.authorize(
            { ...QUERY, max_age: value },
            browser(T0),
            res as unknown as Response,
          ),
        ).rejects.toMatchObject({ status: 400, response: { error: 'invalid_request' } });
        expect(res.redirect).not.toHaveBeenCalled();
        expect(codes).toHaveLength(0);
      },
    );

    it('a pushed request carries max_age (RFC 9126)', async () => {
      const { authorize, par, codes } = setup();
      par.consume.mockResolvedValue({
        clientId: CLIENT.clientId,
        redirectUri: REDIRECT,
        responseType: 'code',
        scope: 'openid',
        codeChallenge: 'challenge-1',
        codeChallengeMethod: 'S256',
        maxAge: '60',
      });
      const answer = await go(
        authorize,
        {
          response_type: 'code',
          client_id: CLIENT.clientId,
          request_uri: 'urn:ietf:params:oauth:request_uri:ref',
        },
        browser(T0 - 2 * MINUTE),
      );
      expect(answer.pathname).toBe('/login');
      expect(answer.searchParams.get('account')).toBe('login');
      expect(answer.searchParams.get('max_age')).toBe('60');
      expect(codes).toHaveLength(0);
    });

    it('the consent endpoint holds the resumed request to the max_age the page carries', async () => {
      const { consentController, codes } = setup();
      await expect(
        consentController.request(browser(T0 - 6 * MINUTE), { ...ASK, maxAge: '300' }),
      ).rejects.toMatchObject(STALE);
      expect(codes).toHaveLength(0);

      const answer = await consentController.request(browser(T0 - MINUTE), {
        ...ASK,
        maxAge: '300',
      });
      expect(answer).toMatchObject({ required: false });
      expect(codes[0]!.authTime).toEqual(new Date(T0 - MINUTE));
    });

    it('and to the max_age GET /authorize was asked when the page leaves it out', async () => {
      const { authorize, consentController, codes } = setup();
      await go(authorize, { ...QUERY, max_age: '300' }, browser(T0 - 6 * MINUTE));
      await expect(consentController.request(browser(T0 - 6 * MINUTE), ASK)).rejects.toMatchObject(
        STALE,
      );
      expect(codes).toHaveLength(0);
    });

    it('a consent approved after the session grew older than max_age issues no code', async () => {
      const { consentController, codes } = setup({ consentRequired: true });
      const session = browser(T0 - 4 * MINUTE);
      const asked = (await consentController.request(session, { ...ASK, maxAge: '300' })) as {
        ticket: string;
      };
      expect(typeof asked.ticket).toBe('string');

      jest.setSystemTime(T0 + 2 * MINUTE);
      await expect(
        consentController.decision(session, { ticket: asked.ticket, decision: 'approve' }),
      ).rejects.toMatchObject(STALE);
      expect(codes).toHaveLength(0);
    });
  });

  describe('prompt=none stays silent', () => {
    it('answers login_required when the session is older than max_age', async () => {
      const { authorize, codes } = setup();
      const answer = await go(
        authorize,
        { ...QUERY, prompt: 'none', max_age: '300' },
        browser(T0 - 6 * MINUTE),
      );
      expect(answer.origin + answer.pathname).toBe(REDIRECT);
      expect(answer.searchParams.get('error')).toBe('login_required');
      expect(answer.searchParams.get('state')).toBe('st-1');
      expect(codes).toHaveLength(0);
    });

    it('issues the code when the session is within max_age', async () => {
      const { authorize, codes } = setup();
      const answer = await go(
        authorize,
        { ...QUERY, prompt: 'none', max_age: '300' },
        browser(T0 - MINUTE),
      );
      expect(answer.searchParams.get('code')).toBeTruthy();
      expect(codes).toHaveLength(1);
    });

    it('answers login_required to max_age=0: it cannot ask anyone to sign in', async () => {
      const { authorize, codes } = setup();
      const answer = await go(
        authorize,
        { ...QUERY, prompt: 'none', max_age: '0' },
        browser(T0 - 1),
      );
      expect(answer.searchParams.get('error')).toBe('login_required');
      expect(codes).toHaveLength(0);
    });

    it('without max_age, single sign-on is as it was', async () => {
      const { authorize, codes } = setup();
      const answer = await go(
        authorize,
        { ...QUERY, prompt: 'none' },
        browser(T0 - 6 * 24 * 60 * MINUTE),
      );
      expect(answer.searchParams.get('code')).toBeTruthy();
      expect(codes).toHaveLength(1);
    });
  });

  describe('prompt=login', () => {
    it('a live session signs in again, and only the session authenticated after the request began gets the code', async () => {
      const { authorize, codes } = setup();
      const query = { ...QUERY, prompt: 'login' };

      const first = await go(authorize, query, browser(T0 - MINUTE));
      expect(first.pathname).toBe('/login');
      expect(first.searchParams.get('account')).toBe('login');
      expect(first.searchParams.has('prompt')).toBe(false);
      expect(codes).toHaveLength(0);

      jest.setSystemTime(T0 + MINUTE);
      // The same request comes back with the session it started with: asked again.
      const replayed = await go(authorize, query, browser(T0 - MINUTE));
      expect(replayed.pathname).toBe('/login');
      expect(codes).toHaveLength(0);

      // And with a session authenticated since: answered, without asking twice.
      const resumed = await go(authorize, query, browser(T0 + 30_000));
      expect(resumed.searchParams.get('code')).toBeTruthy();
      expect(codes).toHaveLength(1);
      expect(codes[0]!.authTime).toEqual(new Date(T0 + 30_000));
    });

    it('cannot be skipped by calling the consent endpoint with the old session', async () => {
      const { authorize, consentController, codes } = setup();
      await go(authorize, { ...QUERY, prompt: 'login' }, browser(T0 - MINUTE));

      jest.setSystemTime(T0 + MINUTE);
      // The page posts the carried parameters; `prompt` is not one of them.
      await expect(consentController.request(browser(T0 - MINUTE), ASK)).rejects.toMatchObject(
        STALE,
      );
      await expect(
        consentController.request(browser(T0 - MINUTE), {
          ...ASK,
          scope: 'openid profile',
          state: 'other',
        }),
      ).rejects.toMatchObject(STALE);
      expect(codes).toHaveLength(0);

      // The session that signed in after the request began goes through.
      const answer = await consentController.request(browser(T0 + 30_000), ASK);
      expect(answer).toMatchObject({ required: false });
      expect(codes).toHaveLength(1);
    });

    it('nor with a consent ticket obtained before the request began', async () => {
      const { authorize, consentController, codes } = setup({ consentRequired: true });
      const old = browser(T0 - MINUTE);
      const asked = (await consentController.request(old, ASK)) as { ticket: string };

      jest.setSystemTime(T0 + 1000);
      await go(authorize, { ...QUERY, prompt: 'login' }, old);
      await expect(
        consentController.decision(old, { ticket: asked.ticket, decision: 'approve' }),
      ).rejects.toMatchObject(STALE);
      expect(codes).toHaveLength(0);
    });

    it('nor at the code valve itself, whatever the caller passes', async () => {
      const { authorize, prisma, codes } = setup();
      await go(authorize, { ...QUERY, prompt: 'login' }, browser(T0 - MINUTE));
      const valve = (authorize as unknown as { oauthService: OAuthService }).oauthService;
      const input = {
        userId: 'u1',
        clientId: CLIENT.clientId,
        redirectUri: REDIRECT,
        scope: 'openid',
        codeChallenge: 'challenge-1',
        codeChallengeMethod: 'S256',
      };
      await expect(
        valve.createAuthorizationCode({ ...input, authAt: T0 - MINUTE }),
      ).rejects.toMatchObject(STALE);
      await expect(valve.createAuthorizationCode(input)).rejects.toMatchObject(STALE);
      expect(prisma.authorizationCode.create).not.toHaveBeenCalled();
      expect(codes).toHaveLength(0);
    });

    it('a caller with no session signs in once: the resumed request is not asked again', async () => {
      const { authorize, consentController, codes } = setup();
      const query = { ...QUERY, prompt: 'login' };
      const first = await go(authorize, query, browser());
      expect(first.pathname).toBe('/login');

      jest.setSystemTime(T0 + MINUTE);
      const signedIn = browser(T0 + 30_000);
      // A door that returns through /authorize with the prompt (social sign-in)...
      expect((await go(authorize, query, signedIn)).searchParams.get('code')).toBeTruthy();
      // ...and one that goes on to the consent page.
      expect(await consentController.request(signedIn, ASK)).toMatchObject({ required: false });
      expect(codes).toHaveLength(2);
    });

    it('does not reach another request: a different PKCE challenge is untouched', async () => {
      const { authorize, codes } = setup();
      await go(authorize, { ...QUERY, prompt: 'login' }, browser(T0 - MINUTE));
      const other = await go(
        authorize,
        { ...QUERY, code_challenge: 'challenge-2' },
        browser(T0 - MINUTE),
      );
      expect(other.searchParams.get('code')).toBeTruthy();
      expect(codes).toHaveLength(1);
    });

    it('prompt=select_account still asks which account after the sign-in prompt=login asked for', async () => {
      const { authorize } = setup();
      const query = { ...QUERY, prompt: 'login select_account' };
      expect((await go(authorize, query, browser(T0 - MINUTE))).searchParams.get('account')).toBe(
        'login',
      );
      jest.setSystemTime(T0 + MINUTE);
      expect((await go(authorize, query, browser(T0 + 30_000))).searchParams.get('account')).toBe(
        'select',
      );
    });
  });
});

describe('max_age where the request is pushed or signed', () => {
  function parController() {
    const push = jest.fn(async (_payload: ParPayload) => ({
      requestUri: 'urn:ietf:params:oauth:request_uri:ref',
      expiresIn: 60,
    }));
    const controller = new OAuthRequestController(
      {} as never,
      { push } as never,
      {} as never,
      { authenticate: jest.fn(async () => undefined), parAudiences: () => [] } as never,
      {} as never,
      {} as never,
    );
    return { controller, push };
  }

  it('PAR stores max_age, sent as a form string or a JSON number', async () => {
    for (const sent of ['300', 300]) {
      const { controller, push } = parController();
      await controller.pushAuthorization({ ...QUERY, max_age: sent });
      expect(push.mock.calls[0]![0]).toMatchObject({ maxAge: '300' });
    }
  });

  it('PAR refuses an invalid max_age and stores nothing', async () => {
    const { controller, push } = parController();
    await expect(controller.pushAuthorization({ ...QUERY, max_age: 'soon' })).rejects.toMatchObject(
      {
        status: 400,
        response: { error: 'invalid_request' },
      },
    );
    expect(push).not.toHaveBeenCalled();
  });

  it('a request object states max_age as a number', () => {
    const pick = (
      new RequestObjectService({} as never, {} as never) as unknown as {
        pickAuthorizeParams(p: Record<string, unknown>): Partial<AuthorizeQuery>;
      }
    ).pickAuthorizeParams.bind(null);
    expect(pick({ max_age: 600 })).toEqual({ max_age: 600 });
    expect(pick({ max_age: { seconds: 600 } })).toEqual({});
  });
});

describe('auth_time in the ID token', () => {
  const SIGNED_IN = new Date('2026-01-15T11:20:00.000Z');
  const AUTH_TIME = Math.floor(SIGNED_IN.getTime() / 1000);

  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-01-15T12:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  it('the code exchange hands the stored time of the sign-in to the issuer', async () => {
    const row = {
      code: 'c-1',
      userId: 'u1',
      user: { id: 'u1' },
      clientId: CLIENT.clientId,
      scope: 'openid',
      codeChallenge: null,
      resource: null,
      companyId: null,
      nonce: 'n-1',
      amr: ['pwd'],
      acrValues: null,
      passkeyAuthAt: null,
      authTime: SIGNED_IN,
      authorizationDetails: null,
      expiresAt: new Date(Date.now() + 60_000),
    };
    const prisma = {
      authorizationCode: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findUnique: jest.fn(async () => row),
      },
      refreshToken: { count: jest.fn(async () => 1) },
    };
    const generateTokens = jest.fn(
      async (_input: { authnContext?: { authTime?: Date | null } }) => ({}),
    );
    const service = new OAuthService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { generateTokens } as never,
      new AuthorizationDetailsService(fakeSettings({})),
    );
    await service.exchangeAuthorizationCode({
      code: 'c-1',
      clientId: CLIENT.clientId,
      redirectUri: REDIRECT,
    });
    expect(generateTokens.mock.calls[0]![0].authnContext).toMatchObject({ authTime: SIGNED_IN });
  });

  it('is the time of the sign-in, and stays that after a refresh', async () => {
    const first = world();
    const issued = await first.issuer.generateTokens({
      user: USERS.person,
      clientId: 'inite-estate',
      scope: 'openid profile offline_access',
      authnContext: { amr: ['pwd'], authTime: SIGNED_IN },
    });
    expect(decode(issued.idToken).claims.auth_time).toBe(AUTH_TIME);
    expect(decode(issued.accessToken).claims).not.toHaveProperty('auth_time');
    const stored = first.prisma.refreshToken.create.mock.calls[0]![0].data as Record<
      string,
      unknown
    >;
    expect(stored.authTime).toEqual(SIGNED_IN);

    // Forty minutes later the refresh token is redeemed.
    jest.setSystemTime(new Date('2026-01-15T12:40:00.000Z'));
    const later = world({
      storedRefreshToken: {
        ...stored,
        id: 'rt-1',
        user: USERS.person,
        createdAt: new Date('2026-01-15T12:00:00.000Z'),
      },
    });
    const refreshed = await later.issuer.refreshAccessToken('raw-refresh-token', 'inite-estate');
    const claims = decode(refreshed.idToken).claims;
    expect(claims.auth_time).toBe(AUTH_TIME);
    expect(claims.iat).toBeGreaterThan(AUTH_TIME + 4000);
    const rotated = later.prisma.refreshToken.create.mock.calls[0]![0].data as Record<
      string,
      unknown
    >;
    expect(rotated.authTime).toEqual(SIGNED_IN);
  });

  it('is left out when the time of the sign-in is not known', async () => {
    const w = world();
    const issued = await w.issuer.generateTokens({
      user: USERS.person,
      clientId: 'inite-estate',
      scope: 'openid',
      authnContext: { amr: ['pwd'] },
    });
    expect(decode(issued.idToken).claims).not.toHaveProperty('auth_time');

    const old = world({
      storedRefreshToken: {
        id: 'rt-1',
        clientId: 'inite-estate',
        userId: USERS.person.id,
        user: USERS.person,
        scope: 'openid offline_access',
        revoked: false,
        expiresAt: new Date('2026-01-16T12:00:00.000Z'),
        createdAt: new Date('2026-01-15T11:00:00.000Z'),
        familyStartedAt: new Date('2026-01-15T11:00:00.000Z'),
        amr: ['pwd'],
      },
    });
    const refreshed = await old.issuer.refreshAccessToken('raw-refresh-token', 'inite-estate');
    expect(decode(refreshed.idToken).claims).not.toHaveProperty('auth_time');
  });

  it('is advertised in discovery among the claims', () => {
    const config = { get: (_k: string, d?: string) => d };
    const health = new HealthController(
      config as never,
      {} as never,
      {} as never,
      fakeSettings({}),
    );
    const meta = health.openidConfiguration() as { claims_supported: string[] };
    expect(meta.claims_supported).toContain('auth_time');
  });
});
