import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomInt } from 'node:crypto';
import { createWriteStream, mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Redis from 'ioredis';
import { Client } from 'pg';
import {
  assertThrowawayDatabase,
  E2E_DATABASE_URL,
  E2E_REDIS_HOST,
  E2E_REDIS_PASSWORD,
  E2E_REDIS_PORT,
  FRONTEND,
  ISSUER,
  RESOURCE_SERVER,
  TELEGRAM_BOT_NAME,
  TELEGRAM_BOT_TOKEN_KEY,
  TELEGRAM_CLIENT_ID,
} from '../support/env';
import { E2E_DISPOSABLE_SOURCE } from '../support/env';
import { startMailSink } from '../support/mail-sink';
import {
  CHALLENGE_SECRET_KEY,
  CHALLENGE_SITE_KEY,
  startChallengeStub,
} from '../support/challenge-stub';
import { settingDef } from '../../../src/common/settings/settings.registry';

const ROOT = resolve(__dirname, '../../..');

/** An empty schema: every migration then has to apply from nothing. */
async function emptyDatabase(): Promise<void> {
  const db = new Client({ connectionString: E2E_DATABASE_URL });
  await db.connect();
  try {
    await db.query('DROP SCHEMA IF EXISTS public CASCADE');
    await db.query('CREATE SCHEMA public');
  } finally {
    await db.end();
  }
}

/**
 * The counters in Redis that are not per visitor: the sign-ups of everyone
 * in the hour (SIGNUP_GLOBAL_HOURLY_LIMIT) and the mail to unproven addresses
 * of the hour and the day (MAIL_UNPROVEN_*_LIMIT). The database starts empty on
 * every run and so must this count, or a few runs in one hour refuse the
 * suite's own sign-ups. Everything else in Redis is keyed by a session, an
 * account or a visitor's address, all new on each run, and is left alone.
 */
async function forgetEarlierSignUps(): Promise<void> {
  const redis = new Redis({
    host: E2E_REDIS_HOST,
    port: Number(E2E_REDIS_PORT),
    password: E2E_REDIS_PASSWORD || undefined,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  try {
    await redis.connect();
    // The per-domain and per-mailbox counters too: a second run inside the
    // hour would otherwise start with gmail.com already spent.
    const counters = await redis.keys('mail:unproven:*');
    // And the new verified accounts counted per mail domain (signup-quota.service.ts).
    const verified = await redis.keys('signup:verified:*');
    // And what the alert evaluator remembers having alerted on: the table of
    // alerts starts empty, so a wave of this run is alerted on again.
    const alerts = await redis.keys('security-alerts:*');
    await redis.del(
      'signup:global',
      // The hour's count of accounts created without an e-mail address.
      'signup:no-email',
      'mail:unproven:h',
      'mail:unproven:d',
      ...counters,
      ...verified,
      ...alerts,
    );
  } finally {
    redis.disconnect();
  }
}

function run(label: string, args: string[], env: NodeJS.ProcessEnv): void {
  const out = spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: 'utf8' });
  if (out.status !== 0) {
    throw new Error(`${label} failed (exit ${out.status}):\n${out.stdout}\n${out.stderr}`);
  }
}

function freePort(): Promise<number> {
  return new Promise((done) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });
}

/**
 * The environment of the app under test. Production mode, so the suite sees
 * the production defaults (RS256, required secrets). Every secret is made
 * here for one run and never written anywhere.
 */
function appEnvironment(
  port: number,
  smtpPort: number,
  challengeUrl: string,
): Record<string, string> {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const secret = () => randomBytes(32).toString('hex');
  return {
    NODE_ENV: 'production',
    PORT: String(port),
    DATABASE_URL: E2E_DATABASE_URL,
    REDIS_HOST: E2E_REDIS_HOST,
    REDIS_PORT: E2E_REDIS_PORT,
    REDIS_PASSWORD: E2E_REDIS_PASSWORD,
    JWT_PRIVATE_KEY: privateKey,
    JWT_PUBLIC_KEY: publicKey,
    JWT_SECRET: secret(),
    SESSION_SECRET: secret(),
    REFRESH_TOKEN_HMAC_SECRET: secret(),
    FIELD_ENCRYPTION_KEY: secret(),
    JWT_ISSUER: ISSUER,
    OIDC_ISSUER: ISSUER,
    FRONTEND_URL: FRONTEND,
    CORS_ORIGINS: FRONTEND,
    RP_ID: 'login.e2e.test',
    RP_ORIGIN: FRONTEND,
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtpPort),
    SMTP_USER: 'e2e',
    SMTP_PASS: 'e2e',
    SMTP_FROM: 'noreply@e2e.test',
    // The resource server the test clients name (src/oauth/resource-registry.ts).
    OAUTH_RESOURCE_REGISTRY: RESOURCE_SERVER,
    DEMO_GRANT_ENABLED: 'true',
    // The suite signs up more strangers in a run than the production
    // ceilings for mail to unproven addresses allow in an hour (30) or a day
    // (200). The ceilings stay on, higher; the per-domain and per-mailbox
    // limits keep their defaults, and mail-budget.e2e-spec.ts runs into them.
    MAIL_UNPROVEN_HOURLY_LIMIT: '2000',
    MAIL_UNPROVEN_DAILY_LIMIT: '20000',
    // Likewise the ceiling for new accounts of everyone together (60 an
    // hour by default): the suite creates more than that in one run. It
    // stays on, higher.
    SIGNUP_GLOBAL_HOURLY_LIMIT: '600',
    // Every person of the suite has an address under e2e.test, which is one
    // registrable domain: for the per-domain sign-up limits it is a shared
    // provider, as gmail.com is. signup-domain-quota.e2e-spec.ts signs up on
    // domains of its own and runs into the limits at their defaults.
    SIGNUP_SHARED_MAIL_DOMAINS: `${settingDef('SIGNUP_SHARED_MAIL_DOMAINS')?.default},e2e.test`,
    // No name the suite uses exists in DNS, and the suite asks no resolver.
    SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED: 'false',
    // The application's own alert pass suspends nobody here: a suite that
    // signs in from many addresses and asks for admin routes as an ordinary
    // person, on purpose, would lose accounts to it at some minute. The
    // suspension is driven by the tests that are about it (security-bursts).
    ALERT_AUTO_SUSPEND_ENABLED: 'false',
    ALERT_ACCOUNT_ADMIN_REFUSALS: '0',
    // The list of disposable-mail domains is data the service fetches. The
    // suite reaches no network: the table is filled below as a refresh
    // would have left it a moment ago, for this source, so nothing is due.
    SIGNUP_DISPOSABLE_LIST_SOURCES: E2E_DISPOSABLE_SOURCE,
    // The challenge is on for every door it can cover, verified by the
    // suite's own verifier (support/challenge-stub.ts): each sign-up and
    // sign-in below passes the real guard, and the OAuth flows run beside it.
    TURNSTILE_ENABLED: 'true',
    TURNSTILE_MODE: 'all',
    TURNSTILE_SITE_KEY: CHALLENGE_SITE_KEY,
    TURNSTILE_SECRET_KEY: CHALLENGE_SECRET_KEY,
    TURNSTILE_VERIFY_URL: challengeUrl,
    // Telegram sign-in is on, with one bot bound to one client. No request
    // goes to Telegram: a sign-in is verified by the bot's token alone, which
    // is made here for the run in the shape @BotFather hands out.
    TELEGRAM_PROVIDER_ENABLED: 'true',
    TELEGRAM_BOTS: JSON.stringify([
      { name: TELEGRAM_BOT_NAME, username: 'e2e_suite_bot', clients: [TELEGRAM_CLIENT_ID] },
    ]),
    [TELEGRAM_BOT_TOKEN_KEY]: `${randomInt(1_000_000, 9_999_999)}:${randomBytes(26).toString('base64url')}`,
    OTEL_SDK_DISABLED: 'true',
    // dotenv (src/main.ts) reads this path instead of a developer's .env.
    DOTENV_CONFIG_PATH: join(tmpdir(), 'inite-auth-e2e-no-such.env'),
  };
}

/** What the suite's sign-ups are refused on (signup-disposable.e2e-spec.ts), and one default exception. */
const E2E_DISPOSABLE_DOMAINS = [
  'fexbox.org',
  'fexpost.com',
  'hastana.com',
  'mailto.plus',
  'merepost.com',
];

/** The fetched list as a refresh stores it, checked just now: the app loads it at start and asks no source. */
async function storeDisposableList(): Promise<void> {
  const db = new Client({ connectionString: E2E_DATABASE_URL });
  await db.connect();
  try {
    const domains = E2E_DISPOSABLE_DOMAINS.join('\n');
    await db.query(
      `INSERT INTO signup_domain_lists
         ("sourceUrl", "domains", "domainCount", "hash", "fetchedAt", "checkedAt", "attemptedAt", "updatedAt")
       VALUES ($1, $2, $3, $4, now(), now(), now(), now())`,
      [
        E2E_DISPOSABLE_SOURCE,
        domains,
        E2E_DISPOSABLE_DOMAINS.length,
        createHash('sha256').update(domains).digest('hex'),
      ],
    );
  } finally {
    await db.end();
  }
}

/**
 * The app logs every request and every mapped route to stdout, which buries
 * the test report (Jest writes that to stderr). The app's stdout goes to a
 * file instead; E2E_APP_LOGS=1 leaves it on the terminal.
 */
function sendAppLogsToFile(): void {
  if (process.env.E2E_APP_LOGS === '1') return;
  const path = process.env.E2E_APP_LOG_FILE ?? join(tmpdir(), 'inite-auth-e2e-app.log');
  const file = createWriteStream(path, { flags: 'w' });
  process.stdout.write = ((chunk: string | Uint8Array): boolean =>
    file.write(chunk)) as typeof process.stdout.write;
  process.stderr.write(`e2e: application log in ${path}\n`);
}

async function waitForHealth(base: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  let last = 'no answer';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/health`);
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (e: unknown) {
      last = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`the app did not answer /health within 90 s (${last})`);
}

export default async function globalSetup(): Promise<void> {
  assertThrowawayDatabase(E2E_DATABASE_URL);
  await emptyDatabase();
  await forgetEarlierSignUps();

  const sink = await startMailSink();
  const port = await freePort();
  const challenge = await startChallengeStub();
  const env = appEnvironment(port, sink.smtpPort, challenge.url);
  const childEnv = { ...process.env, ...env };

  // The repo's one migration path; on an empty database it is
  // `prisma migrate deploy` over every migration in order.
  run('scripts/migrate.js', ['scripts/migrate.js'], childEnv);
  // The demo organisation and its personas (the family's three and the ones
  // the suite's clinic declares), written by the script operators use.
  run(
    'seed-demo-org',
    [
      '-r',
      'ts-node/register',
      '-r',
      'tsconfig-paths/register',
      'scripts/seed-demo-org.ts',
      '--apply',
      // The suite's own product, which declares its demo personas (demo-personas.e2e-spec.ts).
      '--clients',
      'test/e2e/fixtures/clients',
    ],
    { ...childEnv, DEMO_ORG_SEED: '1', TS_NODE_TRANSPILE_ONLY: '1' },
  );

  await storeDisposableList();

  Object.assign(process.env, env);
  process.env.E2E_BASE_URL = `http://127.0.0.1:${port}`;
  process.env.E2E_MAIL_URL = sink.httpUrl;

  sendAppLogsToFile();
  // ConfigModule reads `.env` from the working directory, and a development
  // boot would write openapi.json there: boot from an empty directory.
  process.chdir(mkdtempSync(join(tmpdir(), 'inite-auth-e2e-')));
  // src/main.ts boots on import, exactly as `node dist/main` does.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../../../src/main');
  await waitForHealth(process.env.E2E_BASE_URL);
}
