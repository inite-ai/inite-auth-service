import type { SettingDef } from './settings.registry';

/**
 * Domains this deployment treats as ordinary mail whatever the fetched list
 * says of them, now or after a refresh. Held as the default of the exceptions
 * setting, so a list from upstream changes nothing for them and an operator
 * can still remove one.
 */
const SIGNUP_ALLOWED_EMAIL_DOMAINS_DEFAULT = 'maigz.com,hastana.com,raghim.com,mail.grokbot.com';

/**
 * The blocklist of the disposable-email-domains project
 * (https://github.com/disposable-email-domains/disposable-email-domains,
 * CC0 1.0 Universal), as its repository serves it.
 */
export const DISPOSABLE_LIST_SOURCE_DEFAULT =
  'https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf';

/** The Sign-up protection group of SETTINGS_REGISTRY (settings.registry.ts). */
export const SIGNUP_SETTINGS: readonly SettingDef[] = [
  {
    key: 'REQUIRE_VERIFIED_EMAIL',
    type: 'flag',
    group: 'Sign-up protection',
    label: 'Require a verified e-mail',
    description:
      'An account that signed up with a password gets no authorization code, consent, device ' +
      'approval or token until its e-mail address is verified. It can still sign in here to ' +
      'verify. Accounts without a password are not affected; accounts with no e-mail address at ' +
      'all are covered by SIGNUP_REQUIRE_EMAIL_FOR_TOKENS.',
    default: 'true',
  },
  {
    key: 'SIGNUP_REQUIRE_EMAIL_FOR_TOKENS',
    type: 'flag',
    group: 'Sign-up protection',
    label: 'Require an e-mail address on accounts created without one',
    description:
      'An account created without an e-mail address (first sign-in by wallet, or by a sign-in ' +
      'provider that vouches for none) gets no authorization code, consent, device approval or ' +
      'token until it has added an address and verified it. It can still sign in here to do ' +
      'that. Only accounts created at or after SIGNUP_REQUIRE_EMAIL_SINCE are held; older ones, ' +
      'accounts an organisation\'s own identity provider (SAML) signs in, and accounts of a ' +
      'Telegram user verified by a bot\'s signature (a Mini App or the Login Widget) are not ' +
      'affected. Off = accounts without an address are issued tokens as before.',
    default: 'true',
  },
  {
    key: 'SIGNUP_REQUIRE_EMAIL_SINCE',
    type: 'text',
    group: 'Sign-up protection',
    label: 'Require an e-mail address: accounts created since',
    description:
      'The moment (ISO 8601, e.g. 2026-12-24T00:00:00Z) from which SIGNUP_REQUIRE_EMAIL_FOR_TOKENS ' +
      'applies: an account created earlier is never held. Left empty, the server writes the ' +
      'current time here the first time it runs with the rule on. Edit it to move the line; ' +
      'while it is empty or not a date nobody is held.',
  },
  {
    key: 'SIGNUP_DISPOSABLE_LIST_ENABLED',
    type: 'flag',
    group: 'Sign-up protection',
    label: 'List of disposable-mail domains',
    description:
      'No new account is created on, and no account takes as its address, a domain of the list ' +
      'of disposable-mail providers: the one this server fetches from ' +
      'SIGNUP_DISPOSABLE_LIST_SOURCES and keeps in its database, plus a short list kept in the ' +
      'code. Off = only SIGNUP_BLOCKED_EMAIL_DOMAINS is applied and nothing is fetched. ' +
      'Accounts that already exist keep signing in.',
    default: 'true',
  },
  {
    key: 'SIGNUP_DISPOSABLE_LIST_SOURCES',
    type: 'text',
    group: 'Sign-up protection',
    label: 'Sources of the disposable-mail list',
    description:
      'Where this server fetches the list from: https URLs, separated by commas or new lines, ' +
      'each a plain text file with one domain per line. Fetched without credentials; nothing ' +
      'about this server\'s users is sent. A source whose answer is not a list, or is more than ' +
      'a fifth shorter than the one held, is refused and the list held is kept.',
    default: DISPOSABLE_LIST_SOURCE_DEFAULT,
  },
  {
    key: 'SIGNUP_DISPOSABLE_LIST_REFRESH_HOURS',
    type: 'text',
    group: 'Sign-up protection',
    label: 'Disposable-mail list: hours between refreshes',
    description:
      'How often each source is asked again. A whole number of hours, at least 1. ' +
      'A source that failed is tried again within the hour.',
    default: '24',
  },
  {
    key: 'SIGNUP_BLOCKED_EMAIL_DOMAINS',
    type: 'csv',
    group: 'Sign-up protection',
    label: 'Extra blocked e-mail domains',
    description:
      'Domains no new account may be created on, in addition to the fetched list of ' +
      'disposable-mail providers. Subdomains match. Accounts that already exist keep signing ' +
      'in. The value replaces the default as a whole.',
    default: 'mail.cx',
  },
  {
    key: 'SIGNUP_ALLOWED_EMAIL_DOMAINS',
    type: 'csv',
    group: 'Sign-up protection',
    label: 'Allowed e-mail domains (exceptions)',
    description:
      'Domains exempt from the disposable-mail block: an entry here wins over the fetched ' +
      'list and over the extra blocked domains. Subdomains match. The value replaces the ' +
      'default as a whole: keep the default entries in it unless they are meant to be blocked ' +
      '(for no exceptions at all, set a placeholder such as none.invalid).',
    default: SIGNUP_ALLOWED_EMAIL_DOMAINS_DEFAULT,
  },
  {
    key: 'WALLET_SIGNUP_ENABLED',
    type: 'flag',
    group: 'Sign-up protection',
    label: 'New accounts by wallet sign-in',
    description:
      'A wallet nobody has linked gets a new account when it signs in. Off = such a wallet is ' +
      'refused and no account is created; a wallet already linked to an account signs in as before.',
    default: 'true',
  },
  {
    key: 'TELEGRAM_SIGNUP_ENABLED',
    type: 'flag',
    group: 'Sign-up protection',
    label: 'New accounts by Telegram sign-in',
    description:
      'A Telegram user nobody has linked gets a new account when they sign in. Off = they are ' +
      'refused and no account is created; a linked Telegram user signs in as before.',
    default: 'true',
  },
  {
    key: 'FEDERATION_SIGNUP_ENABLED',
    type: 'flag',
    group: 'Sign-up protection',
    label: 'New accounts by a sign-in provider',
    description:
      'A first sign-in through a provider (Google, GitHub, …) creates an account when none matches. ' +
      'Off = it is refused and no account is created; linked identities and accounts matched on a ' +
      'verified address sign in as before.',
    default: 'true',
  },
  {
    key: 'SIGNUP_GLOBAL_HOURLY_LIMIT',
    type: 'text',
    group: 'Sign-up protection',
    label: 'New accounts per hour, overall',
    description:
      'How many accounts may be created in one hour by everyone together, through every self-service ' +
      'door (password, e-mail code, sign-in link, wallet, Telegram, sign-in provider). Past it a new ' +
      'account is answered 429 until the hour ends; existing accounts sign in as before. ' +
      'A whole number; 0 turns the limit off.',
    default: '60',
  },
  {
    key: 'SIGNUP_NO_EMAIL_HOURLY_LIMIT',
    type: 'text',
    group: 'Sign-up protection',
    label: 'New accounts without an e-mail address per hour, overall',
    description:
      'How many accounts may be created in one hour without an e-mail address (wallet, Telegram, ' +
      'a sign-in provider that vouches for none), by everyone together, on top of ' +
      'SIGNUP_GLOBAL_HOURLY_LIMIT and SIGNUP_SUBNET_LIMIT. Past it such a sign-in is answered ' +
      '429 until the hour ends; existing accounts sign in as before. New people of a Telegram ' +
      'Mini App are counted here: raise it for a product that expects more of them an hour. ' +
      'A whole number; 0 turns the limit off.',
    default: '5',
  },
  {
    key: 'SIGNUP_SUBNET_LIMIT',
    type: 'text',
    group: 'Sign-up protection',
    label: 'New accounts per network',
    description:
      'How many accounts may be created from one network (IPv4 /24, IPv6 /64) inside ' +
      'SIGNUP_SUBNET_WINDOW, by every self-service door together (password, e-mail code, ' +
      'sign-in link, wallet, Telegram, sign-in provider). ' +
      'A whole number; 0 turns the limit off.',
    default: '10',
  },
  {
    key: 'SIGNUP_SUBNET_WINDOW',
    type: 'duration',
    group: 'Sign-up protection',
    label: 'New accounts per network: window',
    description: 'The window SIGNUP_SUBNET_LIMIT counts in (e.g. 1h).',
    default: '1h',
    maxSeconds: 86400,
  },
  {
    key: 'LOGIN_SUBNET_LIMIT',
    type: 'text',
    group: 'Sign-up protection',
    label: 'Password sign-in attempts per network',
    description:
      'How many password sign-in attempts one network (IPv4 /24, IPv6 /64) may make inside ' +
      'LOGIN_SUBNET_WINDOW, on top of the per-address and per-account limits. ' +
      'A whole number; 0 turns the limit off.',
    default: '100',
  },
  {
    key: 'LOGIN_SUBNET_WINDOW',
    type: 'duration',
    group: 'Sign-up protection',
    label: 'Password sign-in attempts per network: window',
    description: 'The window LOGIN_SUBNET_LIMIT counts in (e.g. 10m).',
    default: '10m',
    maxSeconds: 86400,
  },
];
