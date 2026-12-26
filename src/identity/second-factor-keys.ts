/** The Redis keys of an account's second-factor check (second-factor.service.ts). */
export type SecondFactorKey = 'tries' | 'held' | 'step';

export const secondFactorKey = (kind: SecondFactorKey, userId: string): string =>
  `second-factor:${kind}:${userId}`;

/** Everything counted or held against an account's factor: cleared when the factor is removed. */
export const secondFactorKeys = (userId: string): string[] =>
  (['tries', 'held', 'step'] as const).map((kind) => secondFactorKey(kind, userId));
