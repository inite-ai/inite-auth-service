import type { SettingDef } from './settings.registry';

const GROUP = 'Sign-up protection';

/** The endpoint Cloudflare documents for verifying a Turnstile token. */
export const TURNSTILE_VERIFY_URL_DEFAULT =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** The Cloudflare Turnstile part of the Sign-up protection group (settings.registry.ts). */
export const TURNSTILE_SETTINGS: readonly SettingDef[] = [
  {
    key: 'TURNSTILE_ENABLED',
    type: 'flag',
    group: GROUP,
    label: 'Cloudflare Turnstile on the sign-up and sign-in pages',
    description:
      'The hosted forms show a Turnstile challenge and the server verifies its token before it ' +
      'acts. Takes effect only when TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are both set; ' +
      'until then nothing changes. Callers that cannot show the challenge (a script, an SDK call ' +
      'from another site) are refused at the doors TURNSTILE_MODE covers. Off = no challenge.',
  },
  {
    key: 'TURNSTILE_SITE_KEY',
    type: 'text',
    group: GROUP,
    label: 'Turnstile site key',
    description:
      'The site key of a Turnstile widget created for the hostname of the sign-in pages. ' +
      'It is public: the browser reads it.',
  },
  {
    key: 'TURNSTILE_SECRET_KEY',
    type: 'text',
    group: GROUP,
    label: 'Turnstile secret key',
    description:
      'The secret key of the same widget. Sent only to Cloudflare, to verify a token; this ' +
      'page shows whether it is set, never its value.',
    secret: true,
  },
  {
    key: 'TURNSTILE_MODE',
    type: 'text',
    group: GROUP,
    label: 'Turnstile: which doors',
    description:
      '`signup` = the doors that create an account or mail an address nobody has proven: ' +
      'password sign-up, the sign-in link, the e-mail code, adding an address to an account ' +
      'that has none, and a wallet or Telegram sign-in that would create an account (a wallet ' +
      'or Telegram user already linked is not asked). `all` = also password sign-in ' +
      'and the password-reset request. OAuth token endpoints are never challenged.',
    default: 'signup',
  },
  {
    key: 'TURNSTILE_FAIL_OPEN',
    type: 'flag',
    group: GROUP,
    label: 'Turnstile: let requests through when Cloudflare cannot be reached',
    description:
      'Off (the default) = when the verification endpoint does not answer, the request is ' +
      'refused with a 503 the person can retry. On = it is let through unverified, and recorded.',
  },
  {
    key: 'TURNSTILE_VERIFY_URL',
    type: 'text',
    group: GROUP,
    label: 'Turnstile verification endpoint',
    description:
      'Where a token is verified. Leave at the default unless this server reaches Cloudflare ' +
      'through a proxy of its own.',
    default: TURNSTILE_VERIFY_URL_DEFAULT,
  },
];
