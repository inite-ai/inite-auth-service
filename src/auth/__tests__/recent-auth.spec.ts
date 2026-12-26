import type { ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { routeTable } from '../../access/__tests__/route-table';
import { settingDef, validateSettingValue } from '../../common/settings/settings.registry';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { IdentityController } from '../../identity/identity.controller';
import { StepUpService } from '../../oauth/step-up.service';
import { SessionController } from '../../session/session.controller';
import { PasskeyController } from '../passkey.controller';
import { TelegramLinkController } from '../telegram/telegram-link.controller';
import { lastAuthenticatedAt, RecentAuthGuard, sensitiveActionMaxAge } from '../recent-auth.guard';

/**
 * A change to what signs an account in needs a recent sign-in (RFC 9470
 * `max_age`): a session or a token that was left open is not enough to
 * replace the password, the address or the passkeys behind it.
 */
const MINUTE = 60_000;
const ago = (ms: number) => Date.now() - ms;

function call(req: Record<string, unknown>) {
  const headers: Record<string, string> = {};
  const res = { setHeader: (k: string, v: string) => void (headers[k] = v) };
  const context = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ExecutionContext;
  return { context, headers };
}

/** 401 `insufficient_user_authentication`: what the account UI answers with a prompt. */
const REFUSED = expect.objectContaining({
  status: 401,
  response: expect.objectContaining({ error: 'insufficient_user_authentication' }),
});

const session = (userId: string, authAt?: number) => ({ userId, ...(authAt ? { authAt } : {}) });

describe('a sensitive action needs a recent sign-in', () => {
  const guard = (env: Record<string, string> = {}) => new RecentAuthGuard(fakeSettings(env));

  it('passes a session of the same account that signed in a moment ago', () => {
    const { context } = call({ user: { userId: 'u1' }, session: session('u1', ago(MINUTE)) });
    expect(guard().canActivate(context)).toBe(true);
  });

  it('refuses one older than the limit, saying how to answer (RFC 9470)', () => {
    const { context, headers } = call({
      user: { userId: 'u1' },
      session: session('u1', ago(16 * MINUTE)),
    });
    expect(() => guard().canActivate(context)).toThrow(
      expect.objectContaining({
        status: 401,
        response: expect.objectContaining({
          error: 'insufficient_user_authentication',
          max_age: 900,
        }),
      }),
    );
    expect(headers['WWW-Authenticate']).toContain('error="insufficient_user_authentication"');
    expect(headers['WWW-Authenticate']).toContain('max_age=900');
  });

  it('refuses a token with no session behind it, and a session with no stamp', () => {
    for (const req of [
      { user: { userId: 'u1' } },
      { user: { userId: 'u1' }, session: {} },
      { user: { userId: 'u1' }, session: session('u1') },
    ]) {
      expect(() => guard().canActivate(call(req).context)).toThrow(REFUSED);
    }
  });

  it("does not read another account's session", () => {
    const { context } = call({ user: { userId: 'u1' }, session: session('u2', ago(MINUTE)) });
    expect(() => guard().canActivate(context)).toThrow(REFUSED);
  });

  it('takes the passkey ceremony a first-party token states', () => {
    const fresh = call({ user: { userId: 'u1', passkeyAt: new Date(ago(MINUTE)) } });
    expect(guard().canActivate(fresh.context)).toBe(true);
    const stale = call({ user: { userId: 'u1', passkeyAt: new Date(ago(20 * MINUTE)) } });
    expect(() => guard().canActivate(stale.context)).toThrow(REFUSED);
  });

  it('takes the later of the session and the token', () => {
    const req = {
      user: { userId: 'u1', passkeyAt: new Date(ago(MINUTE)) },
      session: session('u1', ago(60 * MINUTE)),
    };
    expect(lastAuthenticatedAt(req as never)?.getTime()).toBeGreaterThan(ago(2 * MINUTE));
    expect(guard().canActivate(call(req).context)).toBe(true);
  });

  it('does not take a time from the future', () => {
    const { context } = call({ user: { userId: 'u1' }, session: session('u1', ago(-10 * MINUTE)) });
    expect(() => guard().canActivate(context)).toThrow(REFUSED);
  });

  it('reads the limit from the runtime setting; 0 turns the check off, nonsense does not', () => {
    const key = 'SENSITIVE_ACTION_MAX_AUTH_AGE_SECONDS';
    const old = () => call({ user: { userId: 'u1' }, session: session('u1', ago(16 * MINUTE)) }).context;
    expect(guard({ [key]: '30m' }).canActivate(old())).toBe(true);
    expect(() => guard({ [key]: '60' }).canActivate(old())).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ max_age: 60 }) }),
    );
    expect(guard({ [key]: '0' }).canActivate(old())).toBe(true);
    expect(() => guard({ [key]: 'never' }).canActivate(old())).toThrow(REFUSED);
    expect(sensitiveActionMaxAge(fakeSettings({}))).toBe(900);
    const def = settingDef(key)!;
    expect(def.default).toBe('900');
    expect(validateSettingValue(def, '15m')).toBeNull();
    expect(validateSettingValue(def, '30d')).not.toBeNull();
  });
});

describe('StepUpService.isRecent', () => {
  const stepUp = new StepUpService();
  it('knows no time as not recent', () => {
    expect(stepUp.isRecent(null, 900)).toBe(false);
    expect(stepUp.isRecent(new Date(NaN), 900)).toBe(false);
    expect(stepUp.isRecent(new Date(ago(899_000)), 900)).toBe(true);
    expect(stepUp.isRecent(new Date(ago(901_000)), 900)).toBe(false);
  });
});

describe('which routes ask for a recent sign-in', () => {
  const guarded = (ctrl: { prototype: object }) =>
    Object.getOwnPropertyNames(ctrl.prototype)
      .filter((name) => {
        const fn = (ctrl.prototype as Record<string, unknown>)[name];
        if (typeof fn !== 'function') return false;
        const guards = (Reflect.getMetadata(GUARDS_METADATA, fn) as unknown[] | undefined) ?? [];
        return guards.includes(RecentAuthGuard);
      })
      .sort();

  it('every change to credentials, ending all sessions and deleting the account', () => {
    expect(guarded(IdentityController)).toEqual([
      'changeEmail',
      'changePassword',
      'deleteAccount',
      'disable2FA',
      'enable2FA',
      'generateSiweMessage',
      'issueTonPayload',
      'linkTonWallet',
      'linkWallet',
      'regenerateBackupCodes',
      'setup2FA',
      'unlinkWallet',
    ]);
    expect(guarded(PasskeyController)).toEqual([
      'deletePasskey',
      'generateRegistrationOptions',
      'verifyRegistration',
    ]);
    expect(guarded(SessionController)).toEqual(['revokeAllSessions']);
    expect(guarded(TelegramLinkController)).toEqual(['link', 'unlink']);
  });

  it("each of them takes Auth's own token only, never a product's access token", () => {
    const rows = routeTable([
      IdentityController as never,
      PasskeyController as never,
      SessionController as never,
      TelegramLinkController as never,
    ]);
    const handlers = [
      ...guarded(IdentityController).map((h) => `IdentityController.${h}`),
      ...guarded(PasskeyController).map((h) => `PasskeyController.${h}`),
      ...guarded(SessionController).map((h) => `SessionController.${h}`),
      ...guarded(TelegramLinkController).map((h) => `TelegramLinkController.${h}`),
      'SessionController.revokeSession',
      'IdentityController.updateProfile',
    ];
    for (const handler of handlers) {
      const row = rows.find((r) => r.handler === handler);
      expect({ handler, guards: row?.guards }).toEqual({
        handler,
        guards: { kind: 'person', audience: 'auth' },
      });
    }
  });
});
