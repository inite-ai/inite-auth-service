import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { securityEventFromAudit } from '../audit-mapping';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../security-events.test-fixture';

/**
 * Every existing audit call is a security event under its catalogue name,
 * without its call site changing.
 */
describe('an audited action is a security event', () => {
  it.each(['passkey.added', 'passkey.removed'] as const)(
    '%s is its own event: door passkey, the account, the passkey as the target',
    (event) => {
      expect(
        securityEventFromAudit({
          event,
          sub: 'did:key:z1',
          success: true,
          metadata: { userId: 'u1', passkeyId: 'p1' },
        }),
      ).toMatchObject({
        event,
        door: 'passkey',
        subjectUserId: 'u1',
        actor: { kind: 'person', userId: 'u1' },
        targetType: 'passkey',
        targetId: 'p1',
      });
    },
  );

  it.each([
    ['token.issued.authorization_code', { event: 'token.issued', grant: 'authorization_code' }],
    ['token.issued.client_credentials', { event: 'token.issued', grant: 'client_credentials' }],
    ['token.issued.demo', { event: 'token.issued', grant: 'demo' }],
    ['token.refreshed', { event: 'token.refreshed' }],
    [
      'token.refreshed.grace_reuse',
      { event: 'token.refreshed', details: { variant: 'grace_reuse' } },
    ],
    ['token.failed.invalid_credentials', { event: 'token.refused', reason: 'invalid_credentials' }],
    ['token.failed.refresh_reuse', { event: 'token.refused', reason: 'refresh_reuse' }],
    ['resource.failed.dpop', { event: 'token.refused', reason: 'resource_dpop' }],
    ['auth.flood.ip_blocked', { event: 'rate_limit.hit', bucket: 'auth.flood.ip_blocked' }],
    [
      'client.secret_rotated',
      { event: 'admin.action', action: 'client.secret_rotated', targetType: 'client' },
    ],
    [
      'api_key.created',
      { event: 'admin.action', action: 'api_key.created', targetType: 'api_key' },
    ],
    [
      'admin.user.sessions_revoked',
      { event: 'admin.action', action: 'admin.user.sessions_revoked', targetType: 'user' },
    ],
    ['member_upsert', { event: 'audit.recorded', name: 'member_upsert' }],
    ['account.email_first_proof', { event: 'audit.recorded', name: 'account.email_first_proof' }],
  ])('%s', (name, expected) => {
    expect(securityEventFromAudit({ event: name, clientId: 'c1', success: true })).toMatchObject(
      expected,
    );
  });

  it('a client an operator creates is a registration, by the operator', () => {
    expect(
      securityEventFromAudit({
        event: 'client.created',
        clientId: 'shop',
        sub: 'did:key:op',
        success: true,
      }),
    ).toMatchObject({
      event: 'client.registered',
      clientId: 'shop',
      via: 'admin',
      actor: { kind: 'operator', userId: 'did:key:op' },
    });
  });

  it('disabling and enabling an account are events about that account, by the operator', () => {
    const disabled = securityEventFromAudit({
      event: 'admin.user.disabled',
      sub: 'did:key:u1',
      success: true,
      metadata: {
        userId: 'u1',
        actor: 'did:key:op',
        reason: 'asked by someone@example.test',
        refreshTokensRevoked: 2,
      },
    });
    expect(disabled).toMatchObject({
      event: 'account.disabled',
      subjectUserId: 'u1',
      actor: { kind: 'operator', userId: 'did:key:op' },
    });
    expect(
      securityEventFromAudit({
        event: 'admin.user.enabled',
        success: true,
        metadata: { userId: 'u1', actor: 'op' },
      }),
    ).toMatchObject({ event: 'account.enabled', subjectUserId: 'u1' });
  });

  it('a changed setting names the key as its target, and the operator', () => {
    expect(
      securityEventFromAudit({
        event: 'admin.settings.updated',
        sub: 'did:key:op',
        success: true,
        metadata: { key: 'SCIM_ENABLED' },
      }),
    ).toMatchObject({
      event: 'admin.action',
      action: 'admin.settings.updated',
      targetType: 'setting',
      targetId: 'SCIM_ENABLED',
      actor: { kind: 'operator', userId: 'did:key:op' },
    });
  });

  it('an audited failure of an operator action is a failure', () => {
    expect(
      securityEventFromAudit({ event: 'admin.machine_operator', success: false }),
    ).toMatchObject({ failed: true });
  });

  it('a token that carries an agent fills the agent columns', () => {
    expect(
      securityEventFromAudit({
        event: 'token.issued.authorization_code',
        clientId: 'dcr_1',
        success: true,
        metadata: { userId: 'u1', agentId: 'did:web:auth.example:agents:a1' },
      }),
    ).toMatchObject({
      actor: {
        kind: 'agent',
        agentId: 'did:web:auth.example:agents:a1',
        clientId: 'dcr_1',
        onBehalfOfUserId: 'u1',
      },
    });
  });

  it('what is emitted where it happens is not emitted a second time from the audit call', () => {
    for (const name of [
      'auth.login.password',
      'auth.login.failed',
      'token.scopes_withheld.no_organisation',
    ]) {
      expect(securityEventFromAudit({ event: name, success: true })).toBeNull();
    }
  });

  describe('through OAuthAuditService.record', () => {
    let captured: CapturedSecurityEvents;
    beforeEach(() => {
      captured = captureSecurityEvents();
    });
    afterEach(() => captured.restore());

    const service = (create: jest.Mock) =>
      new OAuthAuditService({
        oAuthAuditLog: { create },
        oAuthClient: { findUnique: jest.fn() },
      } as never);

    it('the event carries the request’s address and scopes, and no user agent text or address in details', async () => {
      await service(jest.fn().mockResolvedValue({})).record({
        event: 'token.issued.authorization_code',
        clientId: 'shop',
        companyId: null,
        scopes: ['openid', 'profile'],
        ip: '203.0.113.9',
        userAgent: 'Mozilla/5.0 (test)',
        success: true,
        metadata: { email: 'someone@example.test' },
      });
      expect(captured.records).toHaveLength(1);
      expect(captured.records[0]).toMatchObject({
        event: 'token.issued',
        outcome: 'success',
        clientId: 'shop',
        ip: '203.0.113.9',
        ipNet: '203.0.113.0/24',
        details: {
          grant: 'authorization_code',
          scopes: ['openid', 'profile'],
          emailDomain: 'example.test',
        },
      });
      expect(captured.lines[0]).not.toContain('Mozilla');
      expect(captured.lines[0]).not.toContain('someone@');
    });

    it('the event is out even when the audit row cannot be written', async () => {
      await service(jest.fn().mockRejectedValue(new Error('db down'))).record({
        event: 'token.failed.invalid_credentials',
        clientId: 'shop',
        companyId: null,
        success: false,
      });
      expect(captured.records).toEqual([
        expect.objectContaining({
          event: 'token.refused',
          outcome: 'refused',
          reason: 'invalid_credentials',
        }),
      ]);
    });
  });
});
