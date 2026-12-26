import { PROBLEM_CODE_NAMES } from '../src/common/problem/problem-codes';
import { DICTS, translateIn, type LocaleCode, type Translate } from '../frontend/lib/i18n/current';
import { en } from '../frontend/lib/i18n/dictionary';
import { contextOf, problemText, problemTextOfError, withShownMessage } from '../frontend/lib/problem-text';

/**
 * What a page says when the API refuses (frontend/lib/problem-text.ts). The
 * frontend has no test runner of its own, and the helper needs no browser,
 * so it is held here, next to the server's catalogue of codes it is checked
 * against.
 */
const LOCALES = Object.keys(DICTS) as LocaleCode[];
const OTHERS = LOCALES.filter((locale) => locale !== 'en');
const tIn =
  (locale: LocaleCode): Translate =>
  (key, vars) =>
    translateIn(locale, key, vars);
const say = (locale: LocaleCode, data: unknown, status?: number, headers?: unknown) =>
  problemText(data, { ...contextOf(status, headers, data), t: tIn(locale), locale });

const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join(' ');

describe('every dictionary is whole', () => {
  it.each(OTHERS)('%s has every entry English has, so no page falls back to English', (locale) => {
    const missing = Object.keys(en).filter((key) => !(key in DICTS[locale]));
    expect(missing).toEqual([]);
  });

  it.each(OTHERS)('%s keeps the placeholders of each English entry', (locale) => {
    const dict = DICTS[locale] as Record<string, string>;
    const wrong = Object.entries(en)
      .filter(([key, text]) => dict[key] !== undefined && placeholders(dict[key]) !== placeholders(text))
      .map(([key]) => key);
    expect(wrong).toEqual([]);
  });
});

describe('every problem code of the server has a sentence in every language', () => {
  it.each(LOCALES)('%s', (locale) => {
    const dict = DICTS[locale] as Record<string, string>;
    const missing = PROBLEM_CODE_NAMES.filter((code) => !dict[`problem.${code}`]);
    expect(missing).toEqual([]);
  });

  it.each(OTHERS)('%s does not repeat the English sentence', (locale) => {
    const dict = DICTS[locale] as Record<string, string>;
    const english = en as Record<string, string>;
    const copied = PROBLEM_CODE_NAMES.filter((code) => dict[`problem.${code}`] === english[`problem.${code}`]);
    expect(copied).toEqual([]);
  });

  it.each(LOCALES)('%s: each sentence is a sentence, not a code or a status', (locale) => {
    for (const code of PROBLEM_CODE_NAMES) {
      const text = say(locale, { status: 400, code }) ?? '';
      expect(text.length).toBeGreaterThan(20);
      expect(text).not.toContain(`problem.${code}`);
      expect(text).not.toMatch(/\{\w+\}/);
    }
  });
});

describe('a refusal is said to a person', () => {
  const throttled = {
    statusCode: 429,
    message: 'ThrottlerException: Too Many Requests',
    status: 429,
    detail: 'ThrottlerException: Too Many Requests',
    code: 'rate_limited',
  };

  it('never shows the name of an exception', () => {
    for (const locale of LOCALES) expect(say(locale, throttled, 429)).not.toMatch(/Throttler|Exception/);
    expect(say('en', throttled, 429)).toMatch(/too many attempts.*wait a minute/i);
  });

  it('says how long to wait when the server does', () => {
    expect(say('en', throttled, 429, { 'retry-after': '42' })).toMatch(/try again in 42 seconds/i);
    expect(say('en', throttled, 429, { 'retry-after': '600' })).toMatch(/in 10 minutes/i);
    expect(say('ru', throttled, 429, { 'retry-after': '120' })).toMatch(/через 2 минуты/);
    // A fetch Response's headers.
    expect(say('en', throttled, 429, new Headers({ 'Retry-After': '7200' }))).toMatch(/in 2 hours/i);
  });

  it('a wrong password is not "Invalid credentials" in a page that is not English', () => {
    const body = { status: 401, code: 'bad_credentials', detail: 'Invalid credentials', message: 'Invalid credentials' };
    expect(say('en', body, 401)).toMatch(/wrong email or password.*reset your password/i);
    expect(say('ru', body, 401)).toMatch(/Неверная почта или пароль/);
    expect(say('es', body, 401)).toMatch(/Correo o contraseña incorrectos/);
    expect(say('pt', body, 401)).toMatch(/E-mail ou senha incorretos/);
  });

  it("a broad code shows the server's sentence in English and its own entry elsewhere", () => {
    const body = { status: 400, code: 'invalid_request', detail: 'No pending email change' };
    expect(say('en', body, 400)).toBe('No pending email change');
    expect(say('ru', body, 400)).toMatch(/Запрос не принят/);
    expect(say('ru', body, 400)).not.toMatch(/[A-Za-z]{4,}/);
  });

  it('a sentence of the server that says more than its code is said in every language', () => {
    const tooMany = { status: 401, code: 'invalid_code', detail: 'Too many incorrect attempts. Request a new code.' };
    expect(say('en', tooMany, 401)).toMatch(/too many wrong codes/i);
    expect(say('ru', tooMany, 401)).toMatch(/Слишком много неверных кодов/);
    const current = { status: 401, code: 'bad_credentials', detail: 'Current password is incorrect' };
    expect(say('en', current, 401)).toMatch(/that password is not right/i);
    expect(say('pt', current, 401)).toMatch(/senha não está correta/);
  });

  it('a validation failure names the fields a person knows, and no internal name', () => {
    const body = { status: 400, code: 'validation_failed', detail: 'Validation failed for: email', errors: [{ field: 'email' }] };
    expect(say('en', body, 400)).toBe('Check and correct: email address.');
    expect(say('ru', body, 400)).toBe('Проверьте и исправьте: адрес почты.');
    const internal = { ...body, errors: [{ field: 'oauthParams.codeChallenge' }] };
    expect(say('en', internal, 400)).toMatch(/some fields are not filled in correctly/i);
  });

  it('a breached password says in how many breaches, when the server counted', () => {
    expect(say('en', { status: 400, code: 'password_breached', breach_count: 3861493 }, 400)).toMatch(/3861493 known/);
    expect(say('en', { status: 400, code: 'password_breached' }, 400)).toMatch(/appears in known data breaches/);
  });

  it('an answer that is no problem document is said by its status', () => {
    expect(say('en', '<html>502 Bad Gateway</html>', 502)).toMatch(/not answering right now/i);
    expect(say('ru', {}, 503)).toMatch(/Сервис сейчас недоступен/);
    expect(say('en', {}, 500)).toMatch(/failed on our side.*support@/i);
    expect(say('en', {}, 418)).toMatch(/code: 418/);
  });

  it('a code this page does not know is named, so support can be told', () => {
    expect(say('ru', { status: 400, code: 'http_499' }, 400)).toMatch(/код: http_499/);
    // The body of an OAuth endpoint: `error`, `error_description`.
    expect(say('en', { error: 'access_denied', error_description: 'The request was denied.' }, 403)).toBe(
      'The request was denied.',
    );
    expect(say('es', { error: 'access_denied', error_description: 'The request was denied.' }, 403)).toMatch(
      /código: access_denied/,
    );
  });

  it('a request that got no answer leaves the words to the page', () => {
    expect(problemText(undefined)).toBeUndefined();
    expect(problemTextOfError(new Error('Network Error'), 'No connection')).toBe('No connection');
    expect(problemTextOfError({ response: { status: 429, data: throttled, headers: {} } }, 'x', tIn('en'))).toMatch(
      /too many attempts/i,
    );
    expect(problemTextOfError({ status: 401, body: { code: 'bad_credentials' } }, 'x', tIn('en'))).toMatch(
      /wrong email or password/i,
    );
  });

  it('the API client puts the sentence where the components read it', () => {
    const data: Record<string, unknown> = { ...throttled };
    withShownMessage(data, { status: 429, t: tIn('en'), locale: 'en' });
    expect(data.message).toMatch(/too many attempts/i);
    expect(data.code).toBe('rate_limited');
  });
  it('says that the last way into an account stays, for a wallet, Telegram or a passkey alike', () => {
    for (const what of ['This wallet', 'This Telegram account']) {
      const body = { code: 'conflict', status: 409, detail: `${what} is the only way into the account. Add an email address, a password or a passkey first.` };
      expect(problemText(body, { locale: 'ru', t: (k, v) => translateIn('ru', k, v) })).toBe(translateIn('ru', 'problem.detail.lastWayIn'));
    }
  });

  it('names an address that another account holds, and a wrong authenticator code', () => {
    const ru = { locale: 'ru' as const, t: (k: Parameters<typeof translateIn>[1], v?: Record<string, string | number>) => translateIn('ru', k, v) };
    expect(problemText({ code: 'conflict', status: 400, detail: 'Email is already in use' }, ru)).toBe(translateIn('ru', 'problem.detail.emailTaken'));
    expect(problemText({ code: 'invalid_code', status: 400, detail: 'Invalid verification code' }, ru)).toBe(translateIn('ru', 'problem.detail.totp'));
  });
});
