import type { SettingDef } from './settings.registry';

/**
 * What RFC 7662 introspection answers a caller that asks about a token made
 * for somebody else (oauth/token-introspection.service.ts).
 */
export const INTROSPECTION_CALLER_RULE_MODE = 'INTROSPECTION_CALLER_RULE_MODE';
export const INTROSPECTION_CALLER_RULE_MODES = ['observe', 'enforce'] as const;
export type IntrospectionCallerRuleMode = (typeof INTROSPECTION_CALLER_RULE_MODES)[number];
export const DEFAULT_INTROSPECTION_CALLER_RULE_MODE: IntrospectionCallerRuleMode = 'observe';

/** Anything that is not one of the two words is the default, never `enforce`. */
export function introspectionCallerRuleMode(raw: string | undefined): IntrospectionCallerRuleMode {
  const value = raw?.trim().toLowerCase();
  return (INTROSPECTION_CALLER_RULE_MODES as readonly string[]).includes(value ?? '')
    ? (value as IntrospectionCallerRuleMode)
    : DEFAULT_INTROSPECTION_CALLER_RULE_MODE;
}

export const INTROSPECTION_SETTINGS: readonly SettingDef[] = [
  {
    key: INTROSPECTION_CALLER_RULE_MODE,
    type: 'text',
    group: 'Security features',
    label: 'Token introspection: who may ask about which token',
    description:
      'A caller of /oauth/introspect is told a token is active only when the token names the caller: ' +
      'its audience includes the caller (the caller is the resource server), or it was issued to the caller, ' +
      'and the caller authenticated with its secret. ' +
      '"observe": a token that does not name the caller is answered as before and the mismatch is recorded ' +
      '(security event token.introspected, metric oauth_token_introspections_total). ' +
      '"enforce": it is answered {"active": false}.',
    default: DEFAULT_INTROSPECTION_CALLER_RULE_MODE,
    options: INTROSPECTION_CALLER_RULE_MODES,
  },
];
