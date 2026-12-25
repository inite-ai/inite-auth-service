import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SettingsAdminService } from '../settings-admin.service';
import { SettingsService } from '../../common/settings/settings.service';
import { AppSettingsStore } from '../../common/settings/app-settings.store';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { SETTINGS_REGISTRY } from '../../common/settings/settings.registry';
import { SecurityEventNotWritten } from '../../security-events/must-write';
import {
  captureSecurityEvents,
  withChangeTransaction,
  writtenEvents,
} from '../../security-events/security-events.test-fixture';

/** The `app_settings` table as the service writes it, inside the change's transaction. */
function settingsTable(rows: Record<string, string> = {}) {
  return withChangeTransaction({
    appSetting: {
      findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
        where.key in rows ? { key: where.key, value: rows[where.key] } : null,
      ),
      upsert: jest.fn(async ({ where, create }: { where: { key: string }; create: { value: string } }) => {
        rows[where.key] = create.value;
      }),
      deleteMany: jest.fn(async ({ where }: { where: { key: string } }) => {
        delete rows[where.key];
      }),
    },
  });
}

function setup(env: Record<string, string> = {}) {
  const store = { invalidate: jest.fn().mockResolvedValue(undefined) };
  const audit = { recordRow: jest.fn().mockResolvedValue(undefined) };
  const prisma = settingsTable();
  const svc = new SettingsAdminService(
    fakeSettings(env) as SettingsService,
    store as unknown as AppSettingsStore,
    audit as unknown as OAuthAuditService,
    prisma as never,
  );
  return { svc, store, audit, prisma };
}

describe('SettingsAdminService', () => {
  it('lists the registry with source + never leaks secret values', () => {
    const { svc } = setup({ MTLS_TRUSTED_CA_CERT: 'SECRET-PEM', RAR_ENABLED: 'true' });
    const list = svc.list();
    const ca = list.find((s) => s.key === 'MTLS_TRUSTED_CA_CERT')!;
    expect(ca.secret).toBe(true);
    expect(ca.value).toBeNull();
    expect(ca.isSet).toBe(true);
    const rar = list.find((s) => s.key === 'RAR_ENABLED')!;
    expect(rar.value).toBe('true');
    expect(rar.source).toBe('env');
  });

  it('the Turnstile secret key is a secret setting: set, never shown, and the site key is', () => {
    const { svc } = setup({
      TURNSTILE_SECRET_KEY: 'not-a-real-secret',
      TURNSTILE_SITE_KEY: 'site-key',
    });
    const list = svc.list();
    const secret = list.find((s) => s.key === 'TURNSTILE_SECRET_KEY')!;
    expect(secret).toMatchObject({ secret: true, value: null, isSet: true });
    expect(JSON.stringify(list)).not.toContain('not-a-real-secret');
    expect(list.find((s) => s.key === 'TURNSTILE_SITE_KEY')).toMatchObject({
      secret: false,
      value: 'site-key',
    });
    expect(list.find((s) => s.key === 'TURNSTILE_ENABLED')).toMatchObject({
      isSet: false,
      value: '',
    });
  });

  it('sets a valid override and audit-logs it', async () => {
    const { svc, store, audit, prisma } = setup();
    await svc.set('RAR_ENABLED', 'true', 'did:key:admin');
    expect(prisma.appSetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { key: 'RAR_ENABLED' }, update: { value: 'true' } }),
    );
    expect(store.invalidate).toHaveBeenCalledTimes(1);
    expect(audit.recordRow).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'admin.settings.updated', sub: 'did:key:admin' }),
    );
  });

  it('rejects an invalid value', async () => {
    const { svc, prisma } = setup();
    await expect(svc.set('RAR_ENABLED', 'maybe', null)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects an unknown (non-registry) key', async () => {
    const { svc } = setup();
    await expect(svc.set('JWT_PRIVATE_KEY', 'x', null)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('resets an override back to env + audit-logs it', async () => {
    const { svc, store, audit, prisma } = setup();
    await svc.reset('MTLS_ENABLED', 'did:key:admin');
    expect(prisma.appSetting.deleteMany).toHaveBeenCalledWith({ where: { key: 'MTLS_ENABLED' } });
    expect(store.invalidate).toHaveBeenCalledTimes(1);
    expect(audit.recordRow).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'admin.settings.reset' }),
    );
  });
});

/**
 * What a change of a setting leaves behind: the audit row, the row handed to
 * the audit webhook, the security event and its log line. They say which key
 * and who; the value of a secret setting is in none of them.
 */
describe('a change of a secret setting is recorded without its value', () => {
  const SECRET_VALUE = 'not-a-real-secret-0b9f3c51d2e84a67';
  const secrets = SETTINGS_REGISTRY.filter((def) => def.secret);

  function recorded() {
    const store = { invalidate: jest.fn().mockResolvedValue(undefined) };
    const create = jest.fn().mockImplementation(({ data }: { data: object }) => ({ id: 1n, ...data }));
    const deliver = jest.fn().mockResolvedValue(undefined);
    // The audit service as the application runs it, over a table and a webhook that only listen.
    const audit = new OAuthAuditService(
      { oAuthAuditLog: { create } } as never,
      { enabled: true, deliver } as never,
    );
    const prisma = settingsTable();
    const svc = new SettingsAdminService(
      fakeSettings({}) as SettingsService,
      store as unknown as AppSettingsStore,
      audit,
      prisma as never,
    );
    return { svc, prisma, create, deliver };
  }

  const text = (value: unknown): string =>
    JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

  it('the registry has secret settings to prove this on', () => {
    expect(secrets.map((def) => def.key)).toEqual(
      expect.arrayContaining(['MTLS_TRUSTED_CA_CERT', 'TURNSTILE_SECRET_KEY']),
    );
  });

  it.each(secrets.map((def) => def.key))('%s: set and reset', async (key) => {
    const events = captureSecurityEvents();
    try {
      const { svc, prisma, create, deliver } = recorded();
      const view = await svc.set(key, SECRET_VALUE, 'did:key:operator');
      await svc.reset(key, 'did:key:operator');
      // The value went to the settings table and nowhere else.
      expect(prisma.appSetting.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ update: { value: SECRET_VALUE } }),
      );
      expect(view.value).toBeNull();

      expect(create).toHaveBeenCalledTimes(2);
      expect(deliver).toHaveBeenCalledTimes(2);
      const rows = writtenEvents(prisma);
      expect(rows.map((r) => [r.event, r.details?.action, r.targetType, r.targetId])).toEqual([
        ['setting.changed', 'set', 'setting', key],
        ['setting.changed', 'reset', 'setting', key],
      ]);
      expect(rows[0]).toMatchObject({ actorKind: 'operator', actorUserId: 'did:key:operator' });
      // A secret has no old and no new: only that it changed.
      expect(rows.map((r) => r.details)).toEqual([
        expect.objectContaining({ secret: true, value: 'changed', hadOverride: false }),
        expect.objectContaining({ secret: true, value: 'changed', hadOverride: true }),
      ]);
      for (const row of rows) {
        expect(row.details).not.toHaveProperty('old');
        expect(row.details).not.toHaveProperty('new');
      }
      // One event per change: the audit row does not emit a second one.
      expect(events.lines).toHaveLength(2);
      const written = text([view, create.mock.calls, deliver.mock.calls, rows, events.lines]);
      expect(written).toContain(key);
      expect(written).not.toContain(SECRET_VALUE);
    } finally {
      events.restore();
    }
  });

  it('an ordinary setting is recorded with its value before and after', async () => {
    const events = captureSecurityEvents();
    try {
      const { svc, prisma } = recorded();
      await svc.set('MTLS_ISSUER', 'https://first.example', 'did:key:operator');
      await svc.set('MTLS_ISSUER', 'https://second.example', 'did:key:operator');
      await svc.reset('MTLS_ISSUER', 'did:key:operator');
      expect(writtenEvents(prisma).map((r) => r.details)).toEqual([
        expect.objectContaining({ action: 'set', old: null, new: 'https://first.example' }),
        expect.objectContaining({
          action: 'set',
          old: 'https://first.example',
          new: 'https://second.example',
        }),
        expect.objectContaining({ action: 'reset', old: 'https://second.example', new: null }),
      ]);
      expect(events.parsed()[1]).toMatchObject({
        stream: 'security_event',
        event: 'setting.changed',
        targetId: 'MTLS_ISSUER',
      });
    } finally {
      events.restore();
    }
  });

  it('a change whose event cannot be stored is not made, and nothing says it was', async () => {
    const events = captureSecurityEvents();
    try {
      const { svc, prisma, create } = recorded();
      prisma.securityEvent.create.mockRejectedValueOnce(new Error('relation is read-only'));
      await expect(svc.set('MTLS_ISSUER', 'https://x.example', 'did:key:operator')).rejects.toBeInstanceOf(
        SecurityEventNotWritten,
      );
      expect(events.lines).toHaveLength(0);
      expect(create).not.toHaveBeenCalled();
    } finally {
      events.restore();
    }
  });
});
