import type { SettingDef } from './settings.registry';

/**
 * What the service does with a request that a route's `@Access` declaration
 * would refuse although its guards admitted it (access/access-policy.interceptor.ts).
 */
export const ACCESS_POLICY_MODE = 'ACCESS_POLICY_MODE';
export const ACCESS_POLICY_MODES = ['off', 'observe', 'enforce'] as const;
export type AccessPolicyMode = (typeof ACCESS_POLICY_MODES)[number];
export const DEFAULT_ACCESS_POLICY_MODE: AccessPolicyMode = 'observe';

/** Anything that is not one of the three words is the default, never `off` and never `enforce`. */
export function accessPolicyMode(raw: string | undefined): AccessPolicyMode {
  const value = raw?.trim().toLowerCase();
  return (ACCESS_POLICY_MODES as readonly string[]).includes(value ?? '')
    ? (value as AccessPolicyMode)
    : DEFAULT_ACCESS_POLICY_MODE;
}

export const ACCESS_POLICY_SETTINGS: readonly SettingDef[] = [
  {
    key: ACCESS_POLICY_MODE,
    type: 'text',
    group: 'Security features',
    label: 'Route access declarations',
    description:
      'Every route declares who may call it, and every request that passed its guards is compared with that declaration. ' +
      '"observe": a request the declaration would refuse continues unchanged and is counted (Admin API: /v1/admin/access/would-deny). ' +
      '"enforce": it is refused with 403 access_policy_denied. "off": nothing is compared.',
    default: DEFAULT_ACCESS_POLICY_MODE,
    options: ACCESS_POLICY_MODES,
  },
];
