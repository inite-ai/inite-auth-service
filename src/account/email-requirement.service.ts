import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AppSettingsStore } from '../common/settings/app-settings.store';
import { SettingsService } from '../common/settings/settings.service';
import { REQUIRE_EMAIL_FOR_TOKENS, REQUIRE_EMAIL_SINCE } from '../auth/email-required';

/**
 * Draws the line the e-mail requirement applies from (email-required.ts).
 *
 * The rule holds only accounts created at or after
 * SIGNUP_REQUIRE_EMAIL_SINCE, so that turning it on takes nothing from an
 * account that exists. Nobody can know that moment before the server first
 * runs with the rule on, so the server writes it then: at start, and within
 * a minute of an operator switching the rule on. It is written once; an
 * operator moves the line by editing the setting, and switching the rule off
 * and on again does not move it.
 */
@Injectable()
export class EmailRequirementService implements OnApplicationBootstrap {
  private readonly logger = new Logger(EmailRequirementService.name);

  constructor(
    private readonly store: AppSettingsStore,
    private readonly settings: SettingsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.ensureSince();
  }

  /** The line, written now if the rule is on and none is drawn. Null while the rule is off. */
  @Cron(CronExpression.EVERY_MINUTE)
  async ensureSince(now: Date = new Date()): Promise<string | null> {
    try {
      if (!this.settings.flag(REQUIRE_EMAIL_FOR_TOKENS)) return null;
      if (this.drawn()) return this.drawn();
      // Read the table itself before writing: another instance may have
      // drawn the line since this one last looked.
      await this.store.invalidate();
      if (this.drawn()) return this.drawn();
      const since = now.toISOString();
      await this.store.set(REQUIRE_EMAIL_SINCE, since);
      this.logger.log(
        `${REQUIRE_EMAIL_SINCE} set to ${since}: accounts created earlier are not held`,
      );
      return since;
    } catch (error: unknown) {
      // Without the line nobody is held; the next minute tries again.
      this.logger.warn(
        `${REQUIRE_EMAIL_SINCE} not written: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return null;
    }
  }

  private drawn(): string | null {
    return this.settings.value(REQUIRE_EMAIL_SINCE).trim() || null;
  }
}
