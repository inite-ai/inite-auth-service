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
import { freshnessInMemory } from './auth-freshness.fixture';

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
    freshnessInMemory().freshness,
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

  describe('what the screen shows of a client it cannot vouch for', () => {
    const DOCUMENT_ID = 'https://tools.example/oauth/client.json';
    const logoUrl = 'https://cdn.brand.example/logo.png';
    const ask = (client: Record<string, unknown>, redirectUri: string, scope = ASK.scope) => {
      const clientId = client.clientId as string;
      // A self-registered client names the resource it wants (RFC 8707).
      const resource = /^(dcr_|https:)/.test(clientId) ? 'https://brain.inite.ai/mcp' : undefined;
      return setup({ client: { ...THIRD_PARTY, ...client } as typeof THIRD_PARTY }).controller.request(browser(), {
        ...ASK,
        clientId,
        redirectUri,
        scope,
        resource,
      });
    };

    it('no logo of a client this deployment did not register as its own: the browser fetches nothing from a host the client chose', async () => {
      for (const clientId of [DOCUMENT_ID, 'dcr_0123', 'partner-app']) {
        const answer = await ask({ clientId, logoUrl }, REDIRECT);
        expect(answer).toMatchObject({ client: { verified: false, logoUrl: null } });
        expect(JSON.stringify(answer)).not.toContain('cdn.brand.example');
      }
      // Marked first-party on its row all the same: a self-registered client is never vouched for.
      await expect(ask({ clientId: DOCUMENT_ID, logoUrl, firstParty: true }, REDIRECT)).resolves.toMatchObject({
        client: { verified: false, logoUrl: null },
      });
    });

    it('one of the deployment’s own applications shows its logo', async () => {
      await expect(ask({ clientId: 'inite-cli', logoUrl, firstParty: true, isPublic: true }, REDIRECT, 'openid brain:read')).resolves.toMatchObject({
        client: { verified: true, logoUrl, host: null },
        loopback_only: false,
      });
    });

    it('a client that named itself by URL is shown with the host of that URL, beside the name it chose', async () => {
      await expect(ask({ clientId: DOCUMENT_ID, name: 'Well Known Brand' }, REDIRECT)).resolves.toMatchObject({
        client: { name: 'Well Known Brand', verified: false, host: 'tools.example' },
        redirect_host: 'app.example',
      });
      await expect(ask({ clientId: 'partner-app' }, REDIRECT)).resolves.toMatchObject({ client: { host: null } });
    });

    it('says when every redirect of an unverified client is a loopback address', async () => {
      const LOCAL = 'http://127.0.0.1/callback';
      const loopback = [LOCAL, 'http://localhost/callback'];
      await expect(ask({ clientId: DOCUMENT_ID, redirectUris: loopback }, LOCAL)).resolves.toMatchObject({
        loopback_only: true,
        redirect_host: '127.0.0.1',
      });
      // One redirect that leaves the device: the note is not shown.
      await expect(ask({ clientId: DOCUMENT_ID, redirectUris: [...loopback, REDIRECT] }, REDIRECT)).resolves.toMatchObject({
        loopback_only: false,
      });
      await expect(ask({ clientId: DOCUMENT_ID }, REDIRECT)).resolves.toMatchObject({ loopback_only: false });
    });
  });

  it('asks and remembers for the resource the request names (RFC 8707), and for no other', async () => {
    const RESOURCE = 'https://brain.inite.ai/mcp';
    const { controller, prisma } = setup({ client: { ...THIRD_PARTY, allowedAudiences: [RESOURCE] } as typeof THIRD_PARTY });
    const resources = { findUnique: jest.fn(async () => null), upsert: jest.fn() };
    Object.assign(prisma, { oAuthConsentResource: resources });
    prisma.oAuthConsent.upsert.mockResolvedValue({ id: 'consent-1' } as never);

    const answer = (await controller.request(browser(), { ...ASK, resource: RESOURCE })) as { ticket: string };
    // The question was put for that resource.
    expect(prisma.oAuthConsent.findUnique).toHaveBeenLastCalledWith(
      expect.objectContaining({ select: { resources: { where: { resourceUri: RESOURCE }, select: { scopes: true } } } }),
    );
    await controller.decision(browser(), { ticket: answer.ticket, decision: 'approve' });
    expect(resources.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: { consentId: 'consent-1', resourceUri: RESOURCE, scopes: ['openid'] } }),
    );
    // The application's own row is made sure of and given no scope: nothing is approved for a request without a resource.
    expect(prisma.oAuthConsent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: { userId: 'u1', clientId: 'partner-app', scopes: [] } }),
    );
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
