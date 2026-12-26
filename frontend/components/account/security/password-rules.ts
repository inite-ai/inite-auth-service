/**
 * The password rule the server enforces, the same at sign-up, at a reset and
 * at a change: at least 8 characters, no composition rule
 * (src/auth/password-policy.ts). Rendered as a live checklist, so the rule is
 * visible before the attempt and not learned from a refusal.
 */

/** i18n keys, resolved by the caller so this stays free of React. */
export type PasswordRuleKey = 'account.password.rule.length'

export interface PasswordRule {
  key: PasswordRuleKey
  satisfiedBy: (password: string) => boolean
}

export const PASSWORD_MIN_LENGTH = 8

export const PASSWORD_RULES: readonly PasswordRule[] = [
  { key: 'account.password.rule.length', satisfiedBy: (p) => p.length >= PASSWORD_MIN_LENGTH },
]

/** True when the server-side rule is met. */
export function meetsPasswordRules(password: string): boolean {
  return PASSWORD_RULES.every((rule) => rule.satisfiedBy(password))
}
