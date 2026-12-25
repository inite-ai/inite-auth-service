/**
 * Where the suite's Postgres and Redis are. The defaults match
 * test/e2e/docker-compose.yml; CI sets the same names for its service
 * containers. Nothing here is a production variable.
 */
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5439/auth_e2e';
export const E2E_REDIS_HOST = process.env.E2E_REDIS_HOST ?? '127.0.0.1';
export const E2E_REDIS_PORT = process.env.E2E_REDIS_PORT ?? '6389';
export const E2E_REDIS_PASSWORD = process.env.E2E_REDIS_PASSWORD ?? '';

/** What the app under test believes its public names are. */
export const ISSUER = 'https://auth.e2e.test';
export const FRONTEND = 'https://login.e2e.test';
export const RESOURCE_SERVER = 'https://api.e2e.test';

/** Set by global setup, read by the test files. */
export const baseUrl = (): string => need('E2E_BASE_URL');
export const mailUrl = (): string => need('E2E_MAIL_URL');

/**
 * The suite's Telegram bot and the one client it is bound to (TELEGRAM_BOTS).
 * The bot does not exist at Telegram: its token is made for one run by the
 * global setup, and the suite signs Mini App initData with it as Telegram
 * would (account-without-email.e2e-spec.ts).
 */
export const TELEGRAM_BOT_NAME = 'e2e';
export const TELEGRAM_CLIENT_ID = 'e2e-telegram-app';
export const TELEGRAM_BOT_TOKEN_KEY = 'TELEGRAM_BOT_TOKEN_E2E';
export const telegramBotToken = (): string => need(TELEGRAM_BOT_TOKEN_KEY);

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: the e2e global setup did not run`);
  return value;
}

/**
 * The setup drops and rebuilds the schema, so it only ever runs against a
 * database whose name says it is this suite's.
 */
export function assertThrowawayDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!name.endsWith('_e2e')) {
    throw new Error(
      `E2E_DATABASE_URL names the database "${name}"; the suite resets its database and ` +
        'refuses any whose name does not end in "_e2e"',
    );
  }
}

/**
 * The one source of disposable-mail domains the suite's app is configured
 * with. Nothing answers there: the setup stores its list as already fetched.
 */
export const E2E_DISPOSABLE_SOURCE = 'https://lists.e2e.test/disposable.conf';
