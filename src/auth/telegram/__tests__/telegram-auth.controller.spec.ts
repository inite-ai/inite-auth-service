import { Request, Response } from 'express';
import { TelegramAuthController } from '../telegram-auth.controller';
import { TelegramWebAppService } from '../telegram-webapp.service';
import { fakeConfig, makeTelegram } from './telegram-harness';
import { BOT_A_TOKEN, NOW, signWidget, widgetFields } from './telegram-fixtures';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { FederationService } from '../../federation/federation.service';
import { refusal } from '../../../common/problem/refusal';
import * as emit from '../../../security-events/emit';
import { fakeSecondStepGate } from '../../session/first-factor.test-fixture';

let secondStep: ReturnType<typeof fakeSecondStepGate>;
beforeEach(() => {
  secondStep = fakeSecondStepGate();
});
afterEach(() => secondStep.restore());

const ENV = {
  FRONTEND_URL: 'https://auth.example',
  // The API's own host, where other federation callbacks land; the widget's
  // callback must not (see the login-host tests below).
  FEDERATION_REDIRECT_BASE: 'https://auth-api.example',
  SESSION_SECRET: 'test-session-secret',
};

function fakeRes() {
  return {
    cookie: jest.fn(),
    clearCookie: jest.fn(),
    redirect: jest.fn(),
  };
}

function fakeReq(cookies: Record<string, string>) {
  const session = {
    id: 'sid-1',
    userId: undefined as string | undefined,
    amr: undefined as string[] | undefined,
    regenerate: (cb: (e?: unknown) => void) => cb(),
    save: (cb: (e?: unknown) => void) => cb(),
  };
  return { cookies, session };
}

beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000));
afterEach(() => jest.restoreAllMocks());

/**
 * The widget round-trip ends where a Google sign-in does: a first-party
 * session and /login with the authorize params, which resumes /authorize.
 */
describe('Telegram widget endpoints', () => {
  function make() {
    const tg = makeTelegram();
    const controller = new TelegramAuthController(
      tg.service,
      {} as TelegramWebAppService,
      fakeConfig(ENV),
    );
    return { controller, tg };
  }

  it('start hands the widget its bot and a callback carrying the state cookie value', async () => {
    const { controller } = make();
    const res = fakeRes();
    const out = await controller.start(
      { bot: 'shop', client_id: 'inite-shop', redirect_uri: 'https://shop.example/cb' },
      res as unknown as Response,
    );
    const state = res.cookie.mock.calls[0][1] as string;
    expect(res.cookie).toHaveBeenCalledWith(
      'inite.tg_state',
      state,
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'lax' }),
    );
    expect(out.bot_username).toBe('inite_shop_bot');
    expect(new URL(out.auth_url).searchParams.get('tg_state')).toBe(state);
    expect(JSON.stringify(out)).not.toContain(BOT_A_TOKEN);
  });

  it('callback sets the session and resumes the authorize flow at /login', async () => {
    const { controller } = make();
    const startRes = fakeRes();
    await controller.start(
      { bot: 'shop', client_id: 'inite-shop', state: 'rp-state' },
      startRes as unknown as Response,
    );
    const state = startRes.cookie.mock.calls[0][1] as string;
    const req = fakeReq({ 'inite.tg_state': state });
    const res = fakeRes();

    await controller.callback(
      { ...signWidget(widgetFields(), BOT_A_TOKEN), tg_state: state },
      req as unknown as Request,
      res as unknown as Response,
    );

    expect(req.session.userId).toBe('u1');
    expect(req.session.amr).toEqual(['federated']);
    expect(res.cookie).toHaveBeenCalledWith('__Host-inite.sid', expect.any(String), expect.any(Object));
    const to = new URL(res.redirect.mock.calls[0][0] as string);
    expect(to.pathname).toBe('/login');
    expect(to.searchParams.get('client_id')).toBe('inite-shop');
    expect(to.searchParams.get('state')).toBe('rp-state');
  });

  it('callback with a bad payload sets no session and lands on /login with an error', async () => {
    const { controller } = make();
    const req = fakeReq({ 'inite.tg_state': 'x' });
    const res = fakeRes();
    await controller.callback(
      { ...widgetFields(), hash: 'f'.repeat(64), tg_state: 'x' },
      req as unknown as Request,
      res as unknown as Response,
    );
    expect(req.session.userId).toBeUndefined();
    expect(res.redirect).toHaveBeenCalledWith(
      'https://auth.example/login?federation_error=telegram_failed',
    );
  });
});

/**
 * The widget's callback is a top-level navigation: a refusal shown as JSON
 * leaves the person on a dead page. Every refusal lands on the login page,
 * with the request they were in the middle of, so the page still offers the
 * ways in (the Telegram button needs `client_id`).
 */
describe('a refused Telegram widget callback lands on the login page', () => {
  let events: jest.SpyInstance;
  beforeEach(() => {
    events = jest.spyOn(emit, 'emitSecurityEvent').mockImplementation(() => undefined);
  });

  function make() {
    const tg = makeTelegram();
    const controller = new TelegramAuthController(tg.service, {} as TelegramWebAppService, fakeConfig(ENV));
    return { controller, tg };
  }

  async function roundTrip(controller: TelegramAuthController, fields = widgetFields()) {
    const startRes = fakeRes();
    await controller.start(
      { bot: 'shop', client_id: 'inite-shop', redirect_uri: 'https://shop.example/cb', state: 'rp-state' },
      startRes as unknown as Response,
    );
    const state = startRes.cookie.mock.calls[0][1] as string;
    const req = fakeReq({ 'inite.tg_state': state });
    const res = fakeRes();
    await controller.callback(
      { ...signWidget(fields, BOT_A_TOKEN), tg_state: state },
      req as unknown as Request,
      res as unknown as Response,
    );
    return { req, to: new URL(res.redirect.mock.calls[0][0] as string) };
  }

  const reasons = () => events.mock.calls.map(([e]) => (e as { reason?: string }).reason);

  function expectLoginWithRequest(to: URL, code: string) {
    expect(`${to.origin}${to.pathname}`).toBe('https://auth.example/login');
    expect(to.searchParams.get('federation_error')).toBe(code);
    expect(to.searchParams.get('client_id')).toBe('inite-shop');
    expect(to.searchParams.get('redirect_uri')).toBe('https://shop.example/cb');
    expect(to.searchParams.get('state')).toBe('rp-state');
  }

  it('a disabled account: no session, the generic code, the reason in the event', async () => {
    const { controller, tg } = make();
    expect((await roundTrip(controller)).req.session.userId).toBe('u1');
    Object.assign(tg.db.users.get('u1')!, { disabledAt: new Date(NOW * 1000) });
    events.mockClear();

    const { req, to } = await roundTrip(controller, widgetFields({ auth_date: String(NOW - 5) }));
    expect(req.session.userId).toBeUndefined();
    expectLoginWithRequest(to, 'telegram_failed');
    expect(reasons()).toEqual(['account_disabled']);
  });

  it.each([
    ['sign-up by Telegram is off', new ForbiddenException({ error: 'signup_disabled', statusCode: 403 }), 'signup_disabled'],
    ['the sign-up ceiling is reached', new HttpException({ error: 'try_later', statusCode: 429 }, 429), 'signup_limited'],
  ] as const)('%s: the page is told so', async (_name, error, code) => {
    const { controller } = make();
    jest.spyOn(FederationService.prototype, 'resolveUser').mockRejectedValue(refusal(error, code));
    const { req, to } = await roundTrip(controller);
    expect(req.session.userId).toBeUndefined();
    expectLoginWithRequest(to, code);
    expect(reasons()).toEqual([code]);
  });

  it('a failure that is nobody\'s refusal still lands on the login page', async () => {
    const { controller } = make();
    jest.spyOn(FederationService.prototype, 'resolveUser').mockRejectedValue(new Error('store down'));
    const { req, to } = await roundTrip(controller);
    expect(req.session.userId).toBeUndefined();
    expectLoginWithRequest(to, 'telegram_failed');
  });

  it('a payload that fails after the state was read keeps the request', async () => {
    const { controller } = make();
    const startRes = fakeRes();
    await controller.start({ bot: 'shop', client_id: 'inite-shop', state: 'rp-state' }, startRes as unknown as Response);
    const state = startRes.cookie.mock.calls[0][1] as string;
    const res = fakeRes();
    await controller.callback(
      { ...widgetFields(), hash: 'f'.repeat(64), tg_state: state },
      fakeReq({ 'inite.tg_state': state }) as unknown as Request,
      res as unknown as Response,
    );
    const to = new URL(res.redirect.mock.calls[0][0] as string);
    expect(to.searchParams.get('federation_error')).toBe('telegram_failed');
    expect(to.searchParams.get('client_id')).toBe('inite-shop');
    expect(to.searchParams.get('state')).toBe('rp-state');
    expect(reasons()).toEqual(['bad_signature']);
  });

  it('a state this browser was not given carries no request', async () => {
    const { controller } = make();
    const startRes = fakeRes();
    await controller.start({ bot: 'shop', client_id: 'inite-shop' }, startRes as unknown as Response);
    const state = startRes.cookie.mock.calls[0][1] as string;
    const res = fakeRes();
    await controller.callback(
      { ...signWidget(widgetFields(), BOT_A_TOKEN), tg_state: state },
      fakeReq({}) as unknown as Request,
      res as unknown as Response,
    );
    expect(res.redirect).toHaveBeenCalledWith('https://auth.example/login?federation_error=telegram_failed');
    expect(reasons()).toEqual(['state_mismatch']);
  });
});

/**
 * Telegram refuses a widget on any page but the bot's domain («Bot domain
 * invalid»), and the state cookie /start sets on the login page's host only
 * comes back to a callback on that host. So the widget's callback is on
 * FRONTEND_URL, never the API host; and the login page, which knows only the
 * client of the /authorize in flight, can ask which bot to show.
 */
describe('Telegram widget lives on the login page host', () => {
  function make() {
    const tg = makeTelegram();
    return new TelegramAuthController(tg.service, {} as TelegramWebAppService, fakeConfig(ENV));
  }

  it("start's auth_url is on the login page's host, not the API's", async () => {
    const out = await make().start(
      { bot: 'shop', client_id: 'inite-shop' },
      fakeRes() as unknown as Response,
    );
    const url = new URL(out.auth_url);
    expect(url.origin).toBe('https://auth.example');
    expect(url.pathname).toBe('/v1/auth/telegram/callback');
  });

  it("start without a bot uses the client's own bot", async () => {
    const out = await make().start(
      { client_id: 'smart-chat', redirect_uri: 'https://break3.example/callback' },
      fakeRes() as unknown as Response,
    );
    expect(out.bot_username).toBe('break3_bot');
  });

  it('start without a bot, for a client with none, refuses as bot_not_bound', async () => {
    await expect(
      make().start({ client_id: 'nobody' }, fakeRes() as unknown as Response),
    ).rejects.toMatchObject({ response: { error_description: 'bot_not_bound' } });
  });

  it("bots names the client's bot by its public fields and never its token", () => {
    const out = make().bots('inite-shop');
    expect(out).toEqual({ bots: [{ name: 'shop', username: 'inite_shop_bot' }] });
    expect(JSON.stringify(out)).not.toContain(BOT_A_TOKEN);
  });

  it('bots for a client without a bot, or no client, is empty', () => {
    expect(make().bots('nobody')).toEqual({ bots: [] });
    expect(make().bots(undefined)).toEqual({ bots: [] });
  });
});
