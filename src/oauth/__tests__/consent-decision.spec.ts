import type { Request } from 'express';
import { ConsentService } from '../consent.service';
import { ConsentTicketService } from '../consent-ticket.service';
import { OAuthConsentController } from '../oauth-consent.controller';
import { OAuthClientInfoController } from '../oauth-client-info.controller';
import { OAuthConsentsController } from '../oauth-consents.controller';
import { OAuthIntrospectionController } from '../oauth-introspection.controller';
import { OAuthRevocationController } from '../oauth-revocation.controller';
import { OAuthSessionController } from '../oauth-session.controller';
import { OAuthUserinfoController } from '../oauth-userinfo.controller';
import { StepUpService } from '../step-up.service';

/** The controllers that share what used to be one: the property holds over all of them. */
const SESSION_SIDE_CONTROLLERS = [
  OAuthSessionController,
  OAuthUserinfoController,
  OAuthRevocationController,
  OAuthIntrospectionController,
  OAuthClientInfoController,
  OAuthConsentsController,
];

/**
 * The consent decision belongs to the server. The screen is shown only what
 * the server validated, a consent is recorded only from an explicit answer
 * that carries a single-use ticket this server issued to the same browser
 * session for the same client, redirect URI and scope, and the redirect the
 * page follows is built here from the registered URI.
 */
const REDIRECT = 'https://app.example/cb';
const THIRD_PARTY = {
  clientId: 'partner-app',
  name: 'Example App',
  firstParty: false,
  redirectUris: [REDIRECT],
  logoUrl: 'javascript:alert(1)',
  privacyPolicyUrl: 'https://app.example/privacy',
  termsOfServiceUrl: null,
};

function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    getDel: jest.fn(async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    }),
  };
}

function setup(opts: { consented?: string[]; client?: typeof THIRD_PARTY } = {}) {
  const client = opts.client ?? THIRD_PARTY;
  const consentRow = opts.consented ? { scopes: opts.consented } : null;
  const prisma = {
    user: { findUnique: jest.fn(async () => ({ id: 'u1', emailVerified: true })) },
    oAuthClient: { findUnique: jest.fn(async () => client) },
    oAuthConsent: { findUnique: jest.fn(async () => consentRow), upsert: jest.fn() },
  };
  const registry = {
    validateClient: jest.fn(async () => client),
    validateRedirectUri: jest.fn((c: typeof THIRD_PARTY, uri: string) => c.redirectUris.includes(uri)),
    validateGrantType: jest.fn(),
  };
  const oauth = {
    customerLaneOrg: jest.fn(async () => null),
    normalizeScope: jest.fn((scope: string) => scope.split(' ').filter((s) => s !== 'admin').join(' ')),
    createAuthorizationCode: jest.fn(async () => 'the-code'),
  };
  const redis = fakeRedis();
  const consent = new ConsentService(prisma as never);
  const stepUp = new StepUpService();
  const controller = new OAuthConsentController(
    oauth as never,
    registry as never,
    consent,
    new ConsentTicketService(redis as never),
    stepUp,
  );
  return { controller, prisma, oauth, redis, consent, registry, stepUp };
}

const browser = (sessionID = 's1', userId = 'u1', amr = ['pwd']) =>
  ({ sessionID, session: { userId, amr }, user: { userId } }) as unknown as Request;

const ASK = {
  clientId: 'partner-app',
  redirectUri: REDIRECT,
  scope: 'openid admin',
  state: 'st',
  codeChallenge: 'challenge',
  codeChallengeMethod: 'S256',
};

describe('the consent decision is made by the server', () => {
  it('shows nothing and issues no ticket for a redirect URI the client did not register', async () => {
    const { controller, redis } = setup();
    await expect(
      controller.request(browser(), { ...ASK, redirectUri: 'javascript:alert(document.domain)//' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      controller.request(browser(), { ...ASK, redirectUri: 'https://evil.example/cb' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('tells the screen what the server knows: scope it would grant, an unverified mark, the redirect host, https links only', async () => {
    const { controller } = setup();
    const answer = await controller.request(browser(), ASK);
    expect(answer).toMatchObject({
      required: true,
      scope: 'openid',
      redirect_host: 'app.example',
      client: { name: 'Example App', verified: false, logoUrl: null, privacyPolicyUrl: 'https://app.example/privacy' },
    });
    expect(typeof (answer as { ticket: string }).ticket).toBe('string');
  });

  it('records a consent and returns the code redirect only for an approval that carries the ticket', async () => {
    const { controller, prisma, oauth } = setup();
    const { ticket } = (await controller.request(browser(), ASK)) as { ticket: string };
    const { redirect_to } = await controller.decision(browser(), { ticket, decision: 'approve' });
    const url = new URL(redirect_to);
    expect(url.origin + url.pathname).toBe(REDIRECT);
    expect(url.searchParams.get('code')).toBe('the-code');
    expect(url.searchParams.get('state')).toBe('st');
    expect(url.searchParams.get('iss')).toBeTruthy();
    // What was shown is what is granted and remembered: the ticket's scope.
    expect(oauth.createAuthorizationCode).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', clientId: 'partner-app', redirectUri: REDIRECT, scope: 'openid', amr: ['pwd'] }),
    );
    expect(prisma.oAuthConsent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: { userId: 'u1', clientId: 'partner-app', scopes: ['openid'] } }),
    );
  });

  it('refuses a decision without a ticket this server issued, and records nothing', async () => {
    const { controller, prisma, oauth } = setup();
    await expect(
      controller.decision(browser(), { ticket: 'x'.repeat(43), decision: 'approve' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(oauth.createAuthorizationCode).not.toHaveBeenCalled();
    expect(prisma.oAuthConsent.upsert).not.toHaveBeenCalled();
  });

  it('spends a ticket on its first answer', async () => {
    const { controller, oauth } = setup();
    const { ticket } = (await controller.request(browser(), ASK)) as { ticket: string };
    await controller.decision(browser(), { ticket, decision: 'approve' });
    await expect(controller.decision(browser(), { ticket, decision: 'approve' })).rejects.toMatchObject({ status: 400 });
    expect(oauth.createAuthorizationCode).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another browser session', browser('s2', 'u1')],
    ['another account', browser('s1', 'u2')],
  ])('refuses a ticket presented by %s, and spends it', async (_who, other) => {
    const { controller, prisma, oauth } = setup();
    const { ticket } = (await controller.request(browser(), ASK)) as { ticket: string };
    await expect(controller.decision(other, { ticket, decision: 'approve' })).rejects.toMatchObject({ status: 400 });
    await expect(controller.decision(browser(), { ticket, decision: 'approve' })).rejects.toMatchObject({ status: 400 });
    expect(oauth.createAuthorizationCode).not.toHaveBeenCalled();
    expect(prisma.oAuthConsent.upsert).not.toHaveBeenCalled();
  });

  it('needs the browser session: a bearer token alone, or one for another account, holds no ticket', async () => {
    const { controller, redis } = setup();
    const tokenOnly = { sessionID: 's1', session: {}, user: { userId: 'u1' } } as unknown as Request;
    const mismatch = { sessionID: 's1', session: { userId: 'u2' }, user: { userId: 'u1' } } as unknown as Request;
    await expect(controller.request(tokenOnly, ASK)).rejects.toMatchObject({ status: 401 });
    await expect(controller.request(mismatch, ASK)).rejects.toMatchObject({ status: 401 });
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('a refusal goes back to the registered redirect URI with access_denied, and records nothing', async () => {
    const { controller, prisma, oauth } = setup();
    const { ticket } = (await controller.request(browser(), ASK)) as { ticket: string };
    const { redirect_to } = await controller.decision(browser(), { ticket, decision: 'deny' });
    const url = new URL(redirect_to);
    expect(url.origin + url.pathname).toBe(REDIRECT);
    expect(url.searchParams.get('error')).toBe('access_denied');
    expect(url.searchParams.get('state')).toBe('st');
    expect(oauth.createAuthorizationCode).not.toHaveBeenCalled();
    expect(prisma.oAuthConsent.upsert).not.toHaveBeenCalled();
  });

  it('answers at once, with no ticket, when there is nothing to ask', async () => {
    const { controller, redis, prisma } = setup({ consented: ['openid'] });
    const answer = await controller.request(browser(), ASK);
    expect(answer).toMatchObject({ required: false });
    expect(new URL((answer as { redirect_to: string }).redirect_to).searchParams.get('code')).toBe('the-code');
    expect(redis.set).not.toHaveBeenCalled();
    expect(prisma.oAuthConsent.upsert).not.toHaveBeenCalled();
  });

  it('asks for a passkey before showing a wallet request, whatever page the flow entered through', async () => {
    const { controller, redis } = setup();
    await expect(
      controller.request(browser(), { ...ASK, scope: 'openid wallet:pay' }),
    ).rejects.toMatchObject({ response: { error: 'insufficient_user_authentication' } });
    expect(redis.set).not.toHaveBeenCalled();
    // With a passkey session the screen is shown, and it carries the limits' grant.
    const answer = await controller.request(browser('s1', 'u1', ['fido']), { ...ASK, scope: 'openid wallet:pay' });
    expect(JSON.parse((answer as { authorization_details: string }).authorization_details)).toEqual([
      { type: 'inite_wallet' },
    ]);
  });
});

describe('the consent endpoints are the only way from a consent screen to a code', () => {
  // The routes the login UI used before the ticket flow (`POST create-code`,
  // `GET consent-check`) took the request from the page. Nothing first-party
  // calls them any more, and they are gone.
  it('the session controller has no route that makes a code or answers whether to ask', () => {
    const routes = SESSION_SIDE_CONTROLLERS.flatMap((ctrl) =>
      Object.getOwnPropertyNames(ctrl.prototype).map(
        (name) => Reflect.getMetadata('path', (ctrl.prototype as never)[name]) as unknown,
      ),
    ).filter((path): path is string => typeof path === 'string');
    expect(routes).toContain('consents');
    expect(routes).not.toContain('create-code');
    expect(routes).not.toContain('consent-check');
    for (const ctrl of SESSION_SIDE_CONTROLLERS) {
      const proto = ctrl.prototype as unknown as Record<string, unknown>;
      expect(proto.createCode).toBeUndefined();
      expect(proto.consentCheck).toBeUndefined();
    }
  });
});
