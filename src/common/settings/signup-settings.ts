import type { SettingDef } from './settings.registry';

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
      'verify. Accounts without an e-mail (wallet, Telegram) and accounts without a password ' +
      'are not affected.',
    default: 'true',
  },
  {
    key: 'SIGNUP_BLOCKED_EMAIL_DOMAINS',
    type: 'csv',
    group: 'Sign-up protection',
    label: 'Extra blocked e-mail domains',
    description:
      'Domains no new account may be created on, in addition to the bundled list of ' +
      'disposable-mail providers (src/common/signup/disposable-email-domains.ts). ' +
      'Subdomains match. Accounts that already exist keep signing in.',
  },
  {
    key: 'SIGNUP_ALLOWED_EMAIL_DOMAINS',
    type: 'csv',
    group: 'Sign-up protection',
    label: 'Allowed e-mail domains (exceptions)',
    description:
      'Domains exempt from the disposable-mail block: an entry here wins over the bundled ' +
      'list and over the extra blocked domains. Subdomains match.',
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
