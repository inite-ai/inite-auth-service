import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SettingsAdminService } from '../settings-admin.service';
import { SettingsService } from '../../common/settings/settings.service';
import { AppSettingsStore } from '../../common/settings/app-settings.store';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { SETTINGS_REGISTRY } from '../../common/settings/settings.registry';
import { captureSecurityEvents } from '../../security-events/security-events.test-fixture';

function setup(env: Record<string, string> = {}) {
  const store = {
    set: jest.fn().mockResolvedValue(undefined),
    unset: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const svc = new SettingsAdminService(
    fakeSettings(env) as SettingsService,
    store as unknown as AppSettingsStore,
    audit as unknown as OAuthAuditService,
  );
  return { svc, store, audit };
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
    const { svc, store, audit } = setup();
    await svc.set('RAR_ENABLED', 'true', 'did:key:admin');
    expect(store.set).toHaveBeenCalledWith('RAR_ENABLED', 'true');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'admin.settings.updated', sub: 'did:key:admin' }),
    );
  });

  it('rejects an invalid value', async () => {
    const { svc, store } = setup();
    await expect(svc.set('RAR_ENABLED', 'maybe', null)).rejects.toBeInstanceOf(BadRequestException);
    expect(store.set).not.toHaveBeenCalled();
  });

  it('rejects an unknown (non-registry) key', async () => {
    const { svc } = setup();
    await expect(svc.set('JWT_PRIVATE_KEY', 'x', null)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('resets an override back to env + audit-logs it', async () => {
    const { svc, store, audit } = setup();
    await svc.reset('MTLS_ENABLED', 'did:key:admin');
    expect(store.unset).toHaveBeenCalledWith('MTLS_ENABLED');
    expect(audit.record).toHaveBeenCalledWith(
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
    const store = {
      set: jest.fn().mockResolvedValue(undefined),
      unset: jest.fn().mockResolvedValue(undefined),
    };
    const create = jest.fn().mockImplementation(({ data }: { data: object }) => ({ id: 1n, ...data }));
    const deliver = jest.fn().mockResolvedValue(undefined);
    // The audit service as the application runs it, over a table and a webhook that only listen.
    const audit = new OAuthAuditService(
      { oAuthAuditLog: { create } } as never,
      { enabled: true, deliver } as never,
    );
    const svc = new SettingsAdminService(
      fakeSettings({}) as SettingsService,
      store as unknown as AppSettingsStore,
      audit,
    );
    return { svc, store, create, deliver };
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
      const { svc, store, create, deliver } = recorded();
      const view = await svc.set(key, SECRET_VALUE, 'did:key:operator');
      await svc.reset(key, 'did:key:operator');
      // The value went to the settings store and nowhere else.
      expect(store.set).toHaveBeenCalledWith(key, SECRET_VALUE);
      expect(view.value).toBeNull();

      expect(create).toHaveBeenCalledTimes(2);
      expect(deliver).toHaveBeenCalledTimes(2);
      expect(events.records.map((r) => [r.event, r.details?.action, r.targetType, r.targetId])).toEqual([
        ['admin.action', 'admin.settings.updated', 'setting', key],
        ['admin.action', 'admin.settings.reset', 'setting', key],
      ]);
      expect(events.records[0]).toMatchObject({
        actorKind: 'operator',
        actorUserId: 'did:key:operator',
      });
      const written = text([
        view,
        create.mock.calls,
        deliver.mock.calls,
        events.records,
        events.lines,
      ]);
      expect(written).toContain(key);
      expect(written).not.toContain(SECRET_VALUE);
    } finally {
      events.restore();
    }
  });

  it('an ordinary setting is recorded the same way: the key and the operator, not the value', async () => {
    const events = captureSecurityEvents();
    try {
      const { svc, create } = recorded();
      await svc.set('MTLS_ISSUER', 'https://mtls-value.example', 'did:key:operator');
      expect(text([create.mock.calls, events.records, events.lines])).not.toContain(
        'mtls-value.example',
      );
      expect(events.records[0]).toMatchObject({ targetType: 'setting', targetId: 'MTLS_ISSUER' });
    } finally {
      events.restore();
    }
  });
});
