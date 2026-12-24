import type { SettingDef } from './settings.registry';

/** Limits on mailed verification links and on e-mail changes (identity/email-code-limits.service.ts). */
export const EMAIL_CODE_MAX_ATTEMPTS = 'EMAIL_CODE_MAX_ATTEMPTS';
export const EMAIL_CODE_MAX_ATTEMPTS_DEFAULT = 5;
export const EMAIL_CHANGE_DAILY_LIMIT = 'EMAIL_CHANGE_DAILY_LIMIT';
export const EMAIL_CHANGE_DAILY_LIMIT_DEFAULT = 3;

export const EMAIL_CODE_SETTINGS: readonly SettingDef[] = [
  {
    key: EMAIL_CODE_MAX_ATTEMPTS,
    type: 'text',
    group: 'Security features',
    label: 'Wrong e-mail verification attempts before the code is burned',
    description:
      'How many wrong verification codes a signed-in account may present for its pending e-mail verification ' +
      'or e-mail change. At that many the pending code stops working and a new one has to be requested. ' +
      'A whole number; 0 turns the limit off.',
    default: String(EMAIL_CODE_MAX_ATTEMPTS_DEFAULT),
  },
  {
    key: EMAIL_CHANGE_DAILY_LIMIT,
    type: 'text',
    group: 'Security features',
    label: 'E-mail changes an account may request in a day',
    description:
      'How many times in 24 hours one account may ask to change its e-mail address. Past it the request is ' +
      'answered 429 and nothing is mailed. A whole number; 0 turns the limit off.',
    default: String(EMAIL_CHANGE_DAILY_LIMIT_DEFAULT),
  },
];
