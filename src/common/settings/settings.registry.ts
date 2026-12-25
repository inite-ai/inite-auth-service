/**
 * The registry of operator-tunable runtime settings. This is the single source
 * of truth for which env keys may be overridden from the admin UI, how each is
 * typed/validated, and how it's grouped/labelled for display. A key NOT in this
 * list can never be written through the settings API (secrets like JWT/SMTP keys
 * are intentionally absent — they stay env-only).
 */

import { durationSeconds } from '../duration';
import { ACCESS_POLICY_SETTINGS } from './access-policy-settings';
import { INTROSPECTION_SETTINGS } from './introspection-settings';
import { REVOCATION_SETTINGS } from './revocation-settings';
import { CLIENT_REGISTRATION_SETTINGS } from './client-registration-settings';
import { DPOP_SETTINGS } from './dpop-settings';
import { PROBLEM_SETTINGS } from './problem-settings';
import { EMAIL_CODE_SETTINGS } from './email-code-settings';
import { ORGANISATION_SETTINGS } from './organisation-settings';
import { MAIL_SETTINGS } from './mail-settings';
import { SECURITY_ALERT_SETTINGS } from './security-alert-settings';
import { SECURITY_EVENTS_SETTINGS } from './security-events-settings';
import { SIGN_IN_PRESSURE_SETTINGS } from './sign-in-pressure-settings';
import { SENSITIVE_ACTION_SETTINGS } from './sensitive-action-settings';
import { SIGNUP_QUOTA_SETTINGS } from './signup-quota-settings';
import { SIGNUP_SETTINGS } from './signup-settings';
import { TURNSTILE_SETTINGS } from './turnstile-settings';
import { TOKEN_ACCEPTANCE_SETTINGS } from './token-acceptance-settings';
import { FEATURE_GATE_SETTINGS } from './feature-gate-settings';
import { MTLS_SETTINGS } from './mtls-settings';
import { OPERATOR_SETTINGS } from './operator-settings';
import { RAR_SETTINGS } from './rar-settings';
import {
  M2M_TOKEN_SETTINGS,
  TOKEN_CLAIM_SETTINGS,
  TOKEN_LANE_SETTINGS,
  TOKEN_LIFETIME_SETTINGS,
} from './token-settings';

export type SettingType = 'flag' | 'duration' | 'csv' | 'text';

export interface SettingDef {
  key: string;
  type: SettingType;
  group: string;
  label: string;
  description: string;
  /** Fallback used when neither a DB override nor an env value is present. */
  default?: string;
  /** Large/sensitive value — the API returns whether it's set, not the value. */
  secret?: boolean;
  /** `duration` only: the longest value an operator may set, in seconds. */
  maxSeconds?: number;
  /** `text` only: the values an operator may set. */
  options?: readonly string[];
}

export const SETTINGS_REGISTRY: readonly SettingDef[] = [
  ...FEATURE_GATE_SETTINGS,
  ...SIGNUP_SETTINGS,
  ...SIGNUP_QUOTA_SETTINGS,
  ...TURNSTILE_SETTINGS,
  ...SIGN_IN_PRESSURE_SETTINGS,
  ...MAIL_SETTINGS,
  ...TOKEN_CLAIM_SETTINGS,
  ...ORGANISATION_SETTINGS,
  ...TOKEN_LANE_SETTINGS,
  ...OPERATOR_SETTINGS,
  ...TOKEN_LIFETIME_SETTINGS,
  ...TOKEN_ACCEPTANCE_SETTINGS,
  ...CLIENT_REGISTRATION_SETTINGS,
  ...DPOP_SETTINGS,
  ...PROBLEM_SETTINGS,
  ...SECURITY_EVENTS_SETTINGS,
  ...SECURITY_ALERT_SETTINGS,
  ...SENSITIVE_ACTION_SETTINGS,
  ...ACCESS_POLICY_SETTINGS,
  ...INTROSPECTION_SETTINGS,
  ...REVOCATION_SETTINGS,
  ...EMAIL_CODE_SETTINGS,
  ...M2M_TOKEN_SETTINGS,
  ...RAR_SETTINGS,
  ...MTLS_SETTINGS,
] as const;

const BY_KEY = new Map(SETTINGS_REGISTRY.map((s) => [s.key, s]));

/** The registry entry for a key, or undefined if the key isn't operator-tunable. */
export function settingDef(key: string): SettingDef | undefined {
  return BY_KEY.get(key);
}

function validateDuration(def: SettingDef, value: string): string | null {
  const seconds = durationSeconds(value);
  if (seconds === null) return 'must be a duration like 10m, 1h, 3600s';
  if (def.maxSeconds !== undefined && seconds > def.maxSeconds) {
    return `must be at most ${def.maxSeconds}s`;
  }
  return null;
}

/** Validate a raw string value against a setting's type. Returns an error or null. */
export function validateSettingValue(def: SettingDef, value: string): string | null {
  switch (def.type) {
    case 'flag':
      return value === 'true' || value === 'false' ? null : 'must be "true" or "false"';
    case 'duration':
      return validateDuration(def, value);
    case 'csv':
      return value
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean).length > 0
        ? null
        : 'must be a non-empty comma-separated list';
    case 'text':
      if (def.options && !def.options.includes(value)) {
        return `must be one of: ${def.options.join(', ')}`;
      }
      return value.length > 0 ? null : 'must not be empty';
    default:
      return 'unknown setting type';
  }
}
