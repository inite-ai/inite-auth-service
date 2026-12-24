import type { SettingDef } from './settings.registry';

export const SIGNIN_MANY_ADDRESSES_ENABLED = 'SIGNIN_MANY_ADDRESSES_ENABLED';
export const SIGNIN_MANY_ADDRESSES_THRESHOLD = 'SIGNIN_MANY_ADDRESSES_THRESHOLD';
export const SIGNIN_MANY_ADDRESSES_WINDOW = 'SIGNIN_MANY_ADDRESSES_WINDOW';

/** The Sign-in protection group of SETTINGS_REGISTRY (throttle/sign-in-pressure.service.ts). */
export const SIGN_IN_PRESSURE_SETTINGS: readonly SettingDef[] = [
  {
    key: SIGNIN_MANY_ADDRESSES_ENABLED,
    type: 'flag',
    group: 'Sign-in protection',
    label: 'Hold a sign-in method that is refusing many addresses',
    description:
      'Each sign-in method (password, e-mail code, sign-in link, passkey, wallet, Telegram Mini App) counts ' +
      'the distinct addresses whose attempts it refused inside SIGNIN_MANY_ADDRESSES_WINDOW. On, a method ' +
      'past SIGNIN_MANY_ADDRESSES_THRESHOLD answers 429 with Retry-After to callers it has not seen sign ' +
      'in before (by address, or by the device cookie it sets while this is on), until the count falls; ' +
      'callers it has seen sign in are not held. Off = the count is kept and logged, nobody is refused by it.',
  },
  {
    key: SIGNIN_MANY_ADDRESSES_THRESHOLD,
    type: 'text',
    group: 'Sign-in protection',
    label: 'Refused addresses that hold a sign-in method',
    description:
      'How many distinct addresses (IPv6: /64 networks) one sign-in method may refuse inside ' +
      'SIGNIN_MANY_ADDRESSES_WINDOW before it is held. A whole number, at least 1.',
    default: '50',
  },
  {
    key: SIGNIN_MANY_ADDRESSES_WINDOW,
    type: 'duration',
    group: 'Sign-in protection',
    label: 'Refused addresses: window',
    description: 'The sliding window SIGNIN_MANY_ADDRESSES_THRESHOLD counts in (e.g. 10m).',
    default: '10m',
    maxSeconds: 86400,
  },
];
