import type { ConfigService } from '@nestjs/config';

/**
 * The secret the first-party session cookie is signed with: SESSION_SECRET,
 * or JWT_SECRET where no separate one is set. Every controller that sets the
 * cookie, and the session middleware (src/main.ts), read it here and nowhere
 * else. Empty when neither is set: boot refuses that (env.validation.ts).
 */
export function sessionSecret(config: ConfigService): string {
  return config.get<string>('SESSION_SECRET') || config.get<string>('JWT_SECRET') || '';
}
