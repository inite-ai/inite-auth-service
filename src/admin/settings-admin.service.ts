import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { SettingsService } from '../common/settings/settings.service';
import { AppSettingsStore } from '../common/settings/app-settings.store';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { changeWithSecurityEvents } from '../security-events/must-write';
import { namesSecret } from '../security-events/scrub';
import type { SecurityEvent } from '../security-events/catalogue';
import {
  SETTINGS_REGISTRY,
  SettingDef,
  settingDef,
  validateSettingValue,
} from '../common/settings/settings.registry';

/** Admin-facing view of one operator setting. Secrets never return their value. */
export interface SettingView {
  key: string;
  group: string;
  label: string;
  description: string;
  type: SettingDef['type'];
  secret: boolean;
  /** Effective value (DB → env → default); null for secrets. */
  value: string | null;
  /** Whether a value is set (for secrets, this is all the UI gets). */
  isSet: boolean;
  source: 'db' | 'env' | 'default';
}

/**
 * Admin CRUD for the runtime settings registry. Only registry keys are writable
 * (secrets like JWT/SMTP keys are absent). A DB override shadows the env value;
 * clearing it reverts to env. Every write is made together with its
 * `setting.changed` security event (must-write.ts): the key, who, and the
 * effective value before and after, or for a secret only that it changed.
 */
@Injectable()
export class SettingsAdminService {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly settings: SettingsService,
    private readonly store: AppSettingsStore,
    private readonly audit: OAuthAuditService,
    private readonly prisma: PrismaService,
  ) {}

  list(): SettingView[] {
    return SETTINGS_REGISTRY.map((def) => this.viewOf(def));
  }

  async set(key: string, value: string, actor: string | null): Promise<SettingView> {
    const def = this.require(key);
    const error = validateSettingValue(def, value);
    if (error) throw new BadRequestException(`${key} ${error}`);
    await changeWithSecurityEvents(
      this.prisma,
      async (tx) => {
        const before = await tx.appSetting.findUnique({ where: { key } });
        await tx.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
        return before?.value;
      },
      (before) => this.changed(def, actor, { action: 'set', before, after: value }),
    );
    await this.store.invalidate();
    await this.record('admin.settings.updated', key, actor);
    return this.viewOf(def);
  }

  async reset(key: string, actor: string | null): Promise<SettingView> {
    const def = this.require(key);
    await changeWithSecurityEvents(
      this.prisma,
      async (tx) => {
        const before = await tx.appSetting.findUnique({ where: { key } });
        await tx.appSetting.deleteMany({ where: { key } });
        return before?.value;
      },
      (before) => this.changed(def, actor, { action: 'reset', before, after: undefined }),
    );
    await this.store.invalidate();
    await this.record('admin.settings.reset', key, actor);
    return this.viewOf(def);
  }

  /**
   * The event of one write. `before` and `after` are the stored overrides;
   * where there is none the value is what the environment or the registry
   * gives. A secret, by its definition or by its name, is never written out.
   */
  private changed(
    def: SettingDef,
    actor: string | null,
    change: { action: 'set' | 'reset'; before: string | undefined; after: string | undefined },
  ): SecurityEvent {
    const fallback = this.settings.withoutOverride(def.key) ?? def.default ?? null;
    const values =
      def.secret || namesSecret(def.key)
        ? { secret: true, value: 'changed' }
        : { old: change.before ?? fallback, new: change.after ?? fallback };
    return {
      event: 'setting.changed',
      actor: { kind: 'operator', userId: actor },
      targetType: 'setting',
      targetId: def.key,
      details: {
        key: def.key,
        action: change.action,
        hadOverride: change.before !== undefined,
        ...values,
      },
    };
  }

  private require(key: string): SettingDef {
    const def = settingDef(key);
    if (!def) throw new NotFoundException(`Unknown setting: ${key}`);
    return def;
  }

  private viewOf(def: SettingDef): SettingView {
    const raw = this.settings.raw(def.key);
    return {
      key: def.key,
      group: def.group,
      label: def.label,
      description: def.description,
      type: def.type,
      secret: Boolean(def.secret),
      value: def.secret ? null : (raw ?? def.default ?? ''),
      isSet: raw !== undefined || def.default !== undefined,
      source: this.settings.source(def.key),
    };
  }

  /** The audit-trail row; the security event is already written with the change. */
  private async record(event: string, key: string, actor: string | null): Promise<void> {
    await this.audit.recordRow({
      event,
      clientId: null,
      sub: actor,
      success: true,
      metadata: { key },
    });
  }
}
