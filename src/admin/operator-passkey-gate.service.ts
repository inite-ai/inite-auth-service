import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../common/settings/settings.service';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import {
  hasFreshPasskey,
  OPERATOR_REQUIRES_PASSKEY,
  PASSKEY_STEP_UP_REQUIRED,
} from '../auth/operator-assurance';

/**
 * Lock-out guard for OPERATOR_REQUIRES_PASSKEY (issue #363). Once the flag is
 * on, nobody is an operator without a passkey, so turning it on is refused
 * unless it provably leaves somebody in:
 *
 *   1. the admin turning it on is a person in a fresh passkey session (the
 *      token states the ceremony) — which also proves the rule works for them;
 *   2. at least one superadmin account has a registered passkey.
 *
 * Turning it off, and every other setting, passes untouched. A reset counts
 * as turning it on when the environment value it falls back to is "true".
 */
@Injectable()
export class OperatorPasskeyGate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
  ) {}

  /** Before a write of `value` to `key`. */
  async beforeSet(key: string, value: string, by: AuthenticatedUser): Promise<void> {
    if (key === OPERATOR_REQUIRES_PASSKEY && value === 'true') await this.assertSafe(by);
  }

  /** Before a reset of `key` to its environment value. */
  async beforeReset(key: string, by: AuthenticatedUser): Promise<void> {
    if (key === OPERATOR_REQUIRES_PASSKEY && this.config.get<string>(key) === 'true') {
      await this.assertSafe(by);
    }
  }

  private async assertSafe(by: AuthenticatedUser): Promise<void> {
    if (by.kind !== 'user' || !hasFreshPasskey(this.settings, { passkeyAt: by.passkeyAt })) {
      throw new ForbiddenException({
        error: PASSKEY_STEP_UP_REQUIRED,
        message: 'Sign in with a passkey (or step up) before requiring one for operators',
        error_description: 'Sign in with a passkey (or step up) before requiring one for operators',
        acr_values: 'phr',
      });
    }
    const withPasskey = await this.prisma.user.count({
      where: {
        passkeys: { some: {} },
        OR: [
          { metadata: { path: ['isSuperadmin'], equals: true } },
          { metadata: { path: ['roles'], array_contains: ['superadmin'] } },
        ],
      },
    });
    if (withPasskey < 1) {
      throw new BadRequestException(
        `${OPERATOR_REQUIRES_PASSKEY} cannot be turned on: no superadmin account has a passkey`,
      );
    }
  }
}
