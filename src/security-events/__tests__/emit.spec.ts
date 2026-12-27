import { requestContext } from '../../common/request-context';
import {
  SECURITY_EVENTS,
  SECURITY_EVENT_NAMES,
  VOLUME_EVENT_NAMES,
  type SecurityEvent,
} from '../catalogue';
import { connectSecurityEventSinks, emitSecurityEvent, resetSecurityEventSinks } from '../emit';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../security-events.test-fixture';

const inRequest = <T>(fn: () => T): T =>
  requestContext.run(
    { requestId: 'req-1', ip: '203.0.113.9', userAgent: 'Mozilla/5.0 (test)' },
    fn,
  );

/** One event of every catalogue name, each carrying values that must never be written. */
// Token-shaped, assembled here so no such literal sits in the repository.
const SECRET = ['eyJ' + 'a'.repeat(16), 'b'.repeat(24), 'c'.repeat(12)].join('.');
const leaky = {
  access_token: SECRET,
  password: 'hunter2',
  email: 'someone@example.test',
  note: `sent to someone@example.test ${SECRET}`,
};
const ONE_OF_EACH: SecurityEvent[] = [
  { event: 'signin.succeeded', door: 'passkey', subjectUserId: 'u1', details: leaky },
  { event: 'signin.refused', door: 'password', reason: 'http_401', details: leaky },
  { event: 'account.created', door: 'wallet', subjectUserId: 'u1', details: leaky },
  { event: 'account.disabled', subjectUserId: 'u1', details: leaky },
  { event: 'account.enabled', subjectUserId: 'u1', details: leaky },
  { event: 'token.issued', grant: 'authorization_code', clientId: 'c1', details: leaky },
  { event: 'token.refreshed', clientId: 'c1', details: leaky },
  { event: 'token.revoked', clientId: 'c1', details: leaky },
  {
    event: 'token.introspected',
    clientId: 'c1',
    details: {
      ...leaky,
      result: 'active',
      verdict: 'active',
      issuedKind: 'access',
      issuedTo: 'c1',
      callerClientId: 'rs',
      audienceMatch: true,
      clientMatch: false,
      mode: 'observe',
    },
  },
  { event: 'token.refused', reason: 'invalid_credentials', clientId: 'c1', details: leaky },
  {
    event: 'token.scopes_withheld.no_organisation',
    subjectUserId: 'u1',
    clientId: 'c1',
    details: leaky,
  },
  { event: 'consent.granted', subjectUserId: 'u1', clientId: 'c1', details: leaky },
  { event: 'consent.refused', subjectUserId: 'u1', clientId: 'c1', details: leaky },
  { event: 'consent.revoked', subjectUserId: 'u1', clientId: 'c1', details: leaky },
  { event: 'client.registered', clientId: 'dcr_1', via: 'dcr', details: leaky },
  { event: 'setting.changed', targetType: 'setting', targetId: 'X', details: leaky },
  { event: 'client.updated', clientId: 'c1', details: leaky },
  { event: 'client.suspended', clientId: 'c1', details: leaky },
  { event: 'client.resumed', clientId: 'c1', details: leaky },
  { event: 'client.secret_rotated', clientId: 'c1', details: leaky },
  { event: 'client.deleted', clientId: 'c1', details: leaky },
  { event: 'client.reaped', details: leaky },
  { event: 'client.metadata.refused', reason: 'host_not_allowed', details: leaky },
  { event: 'client.metadata.stale_served', details: { ...leaky, host: 'app.example', pastSeconds: 60 } },
  {
    event: 'client.auth_method.downgrade_refused',
    details: { ...leaky, host: 'app.example', from: 'private_key_jwt', to: 'none' },
  },
  { event: 'api_key.created', targetType: 'api_key', targetId: 'k1', details: leaky },
  { event: 'api_key.revoked', targetType: 'api_key', targetId: 'k1', details: leaky },
  { event: 'privilege.platform_role_changed', subjectUserId: 'u1', details: leaky },
  { event: 'privilege.service_role_changed', subjectUserId: 'u1', details: leaky },
  { event: 'membership.added', details: leaky },
  { event: 'membership.removed', details: leaky },
  { event: 'membership.role_changed', details: leaky },
  { event: 'org.owner_transferred', details: leaky },
  { event: 'account.deleted', subjectUserId: 'u1', details: leaky },
  { event: 'account.locked', subjectUserId: 'u1', details: leaky },
  { event: 'token.refresh.reuse_detected', clientId: 'c1', details: leaky },
  {
    event: 'admin.action',
    action: 'admin.settings.updated',
    targetType: 'setting',
    targetId: 'X',
    details: leaky,
  },
  { event: 'policy.refused', reason: 'http_403', route: 'GET /v1/admin/users', details: leaky },
  { event: 'signup.refused', door: 'password', reason: 'email_domain_refused', details: leaky },
  { event: 'challenge.failed', reason: 'invalid-input-response', route: 'POST /x', details: leaky },
  { event: 'challenge.unavailable', reason: 'timeout', route: 'POST /x', details: leaky },
  { event: 'passkey.added', door: 'passkey', subjectUserId: 'u1', targetId: 'p1', details: leaky },
  { event: 'passkey.removed', door: 'passkey', subjectUserId: 'u1', targetId: 'p1', details: leaky },
  {
    event: 'passkey.refused',
    door: 'passkey',
    subjectUserId: 'u1',
    reason: 'passkey_registration_failed',
    details: leaky,
  },
  { event: 'email.change_requested', subjectUserId: 'u1', details: leaky },
  { event: 'email.verification_failed', reason: 'wrong_code', subjectUserId: 'u1', details: leaky },
  { event: 'email.code_burned', subjectUserId: 'u1', details: leaky },
  { event: 'email.verified', subjectUserId: 'u1', details: leaky },
  { event: 'rate_limit.hit', bucket: 'POST /v1/auth/password/login', details: leaky },
  { event: 'audit.recorded', name: 'member_upsert', details: leaky },
  { event: 'signin.challenge_issued', door: 'email-code', details: leaky },
  { event: 'signin.challenge_refused', door: 'magic-link', reason: 'mail_budget', details: leaky },
  { event: 'password_reset.requested', details: leaky },
  { event: 'password_reset.refused', reason: 'unknown_account', details: leaky },
  { event: 'credential.changed', subjectUserId: 'u1', kind: 'password', details: leaky },
  { event: 'credential.change_refused', kind: 'email', reason: 'bad_credentials', details: leaky },
  { event: 'step_up.succeeded', kind: 'totp', details: leaky },
  { event: 'step_up.refused', kind: 'passkey', reason: 'challenge_failed', details: leaky },
  { event: 'session.revoked', subjectUserId: 'u1', details: leaky },
  { event: 'device.code_requested', clientId: 'c1', details: leaky },
  { event: 'device.approved', subjectUserId: 'u1', clientId: 'c1', details: leaky },
  { event: 'device.refused', reason: 'access_denied', details: leaky },
  { event: 'security.alert', rule: 'signup_burst', actor: { kind: 'system' }, details: leaky },
  {
    event: 'account.suspended',
    rule: 'new_account_many_addresses',
    subjectUserId: 'u1',
    actor: { kind: 'system' },
    details: leaky,
  },
];

describe('the security event emitter', () => {
  let captured: CapturedSecurityEvents;
  beforeEach(() => {
    captured = captureSecurityEvents();
  });
  afterEach(() => captured.restore());

  it('the fixture above covers the whole catalogue', () => {
    expect(ONE_OF_EACH.map((e) => e.event).sort()).toEqual([...SECURITY_EVENT_NAMES].sort());
  });

  it('writes one JSON line per event, marked as the security stream, and stores the same record', () => {
    inRequest(() =>
      emitSecurityEvent({
        event: 'signin.succeeded',
        door: 'passkey',
        subjectUserId: 'u1',
        clientId: 'shop',
      }),
    );
    expect(captured.lines).toHaveLength(1);
    expect(captured.lines[0]).not.toContain('\n');
    const [line] = captured.parsed();
    expect(line).toMatchObject({
      stream: 'security_event',
      event: 'signin.succeeded',
      outcome: 'success',
      door: 'passkey',
      subjectUserId: 'u1',
      clientId: 'shop',
      actorKind: 'anonymous',
      requestId: 'req-1',
    });
    expect(Number.isNaN(Date.parse(String(line!.ts)))).toBe(false);
    const { stream: _stream, ts: _ts, ...fields } = line!;
    expect(captured.records).toEqual([fields]);
  });

  it('the address is the one the request context holds, with its network; the user agent is a hash', () => {
    inRequest(() => emitSecurityEvent({ event: 'token.refreshed', clientId: 'c1' }));
    expect(captured.records[0]).toMatchObject({ ip: '203.0.113.9', ipNet: '203.0.113.0/24' });
    expect(captured.records[0]!.uaHash).toMatch(/^[0-9a-f]{16}$/);
    expect(captured.lines[0]).not.toContain('Mozilla');
  });

  it('an address a caller was handed wins over the context; what is not an address is not stored', () => {
    inRequest(() => emitSecurityEvent({ event: 'token.refreshed', ip: '2001:db8:1:2:3:4:5:6' }));
    emitSecurityEvent({ event: 'token.refreshed', ip: 'unknown' });
    expect(captured.records[0]).toMatchObject({
      ip: '2001:db8:1:2:3:4:5:6',
      ipNet: '2001:db8:1:2::/64',
    });
    expect(captured.records[1]).toMatchObject({ ip: null, ipNet: null, requestId: null });
  });

  it('the outcome is the catalogue’s, and an audited action that failed is a failure', () => {
    emitSecurityEvent({ event: 'signin.refused', door: 'password', reason: 'http_401' });
    emitSecurityEvent({ event: 'admin.action', action: 'client.deleted', failed: true });
    expect(captured.records.map((r) => r.outcome)).toEqual(['refused', 'failure']);
  });

  it('an agent’s event names the agent, whose authority it used and the grant', () => {
    emitSecurityEvent({
      event: 'token.issued',
      grant: 'authorization_code',
      actor: {
        kind: 'agent',
        agentId: 'did:web:auth.example:agents:a1',
        clientId: 'dcr_1',
        onBehalfOfUserId: 'u1',
        grantId: 'g1',
      },
    });
    expect(captured.records[0]).toMatchObject({
      actorKind: 'agent',
      actorAgentId: 'did:web:auth.example:agents:a1',
      actorClientId: 'dcr_1',
      onBehalfOfUserId: 'u1',
      grantId: 'g1',
      details: { grant: 'authorization_code' },
    });
  });

  it.each(ONE_OF_EACH.map((e) => [e.event, e] as const))(
    '%s: no token, password or e-mail address reaches the line or the row',
    (_name, event) => {
      inRequest(() => emitSecurityEvent(event));
      const written = captured.lines.join('\n') + JSON.stringify(captured.records);
      expect(written).not.toContain(SECRET);
      expect(written).not.toContain('hunter2');
      expect(written).not.toContain('someone@');
      expect(captured.records[0]!.details).toMatchObject({ emailDomain: 'example.test' });
    },
  );

  describe('events a flood produces (marked sampled in the catalogue)', () => {
    it('are counted every time, and written ten times a minute per network', () => {
      const counted: string[] = [];
      connectSecurityEventSinks({ count: (r) => void counted.push(r.event) });
      for (let i = 0; i < 25; i += 1) {
        inRequest(() =>
          emitSecurityEvent({ event: 'rate_limit.hit', bucket: 'POST /v1/auth/password/login' }),
        );
      }
      requestContext.run({ requestId: 'r2', ip: '198.51.100.7' }, () =>
        emitSecurityEvent({ event: 'rate_limit.hit', bucket: 'POST /v1/auth/password/login' }),
      );
      expect(counted).toHaveLength(26);
      expect(captured.records).toHaveLength(11);
      expect(captured.records.filter((r) => r.ipNet === '198.51.100.0/24')).toHaveLength(1);
    });

    it('a new minute writes again', () => {
      jest.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
      try {
        for (let i = 0; i < 15; i += 1)
          emitSecurityEvent({ event: 'policy.refused', reason: 'http_403', route: 'GET /x' });
        jest.setSystemTime(new Date('2026-01-01T00:01:01Z'));
        emitSecurityEvent({ event: 'policy.refused', reason: 'http_403', route: 'GET /x' });
        expect(captured.records).toHaveLength(11);
      } finally {
        jest.useRealTimers();
      }
    });

    it('no other event is ever dropped', () => {
      for (let i = 0; i < 40; i += 1)
        emitSecurityEvent({ event: 'signin.succeeded', door: 'password' });
      expect(captured.records).toHaveLength(40);
      // What a guard or a limit refuses is written 10 times a minute per
      // network; an attempt a door answered, 120 times.
      const caps = Object.fromEntries(
        SECURITY_EVENT_NAMES.filter((n) => SECURITY_EVENTS[n].sampled).map((n) => [
          n,
          SECURITY_EVENTS[n].sampled,
        ]),
      );
      expect(caps).toEqual({
        'challenge.failed': 10,
        'challenge.unavailable': 10,
        'client.metadata.refused': 10,
        'policy.refused': 10,
        'rate_limit.hit': 10,
        'signin.refused': 120,
        'signup.refused': 120,
        'signin.challenge_issued': 120,
        'signin.challenge_refused': 120,
        'password_reset.requested': 120,
        'password_reset.refused': 120,
        'credential.change_refused': 120,
        'passkey.refused': 120,
        'step_up.refused': 120,
        'device.code_requested': 120,
        'device.refused': 120,
        'token.refused': 120,
      });
    });

    it('a refused grant is held to its number only for what anybody can send', () => {
      const refused = (reason: string) =>
        inRequest(() => emitSecurityEvent({ event: 'token.refused', reason, clientId: 'c1' }));
      for (let i = 0; i < 130; i += 1) refused('invalid_grant');
      for (let i = 0; i < 10; i += 1) refused('invalid_request');
      expect(captured.records).toHaveLength(120);
      // A replayed code, a wrong verifier or a refused client takes more
      // than a guess: every one is written, flood or not.
      for (let i = 0; i < 130; i += 1) refused('code_replay');
      for (let i = 0; i < 130; i += 1) refused('invalid_client');
      expect(captured.records.filter((r) => r.reason === 'code_replay')).toHaveLength(130);
      expect(captured.records.filter((r) => r.reason === 'invalid_client')).toHaveLength(130);
    });
  });

  describe('recording never fails or delays what it records', () => {
    it('a store that rejects is reported to persistFailed; the line is still written; nothing is thrown', async () => {
      const failed: unknown[] = [];
      connectSecurityEventSinks({
        persist: () => Promise.reject(new Error('db down')),
        persistFailed: (_record, error) => void failed.push(error),
      });
      expect(() => emitSecurityEvent({ event: 'token.revoked', clientId: 'c1' })).not.toThrow();
      await Promise.resolve();
      await Promise.resolve();
      expect(captured.lines).toHaveLength(1);
      expect(failed).toEqual([new Error('db down')]);
    });

    it('a sink that throws is swallowed', () => {
      connectSecurityEventSinks({
        write: () => {
          throw new Error('stdout closed');
        },
      });
      expect(() => emitSecurityEvent({ event: 'token.revoked', clientId: 'c1' })).not.toThrow();
    });

    it('with nothing connected the line still goes to stdout', () => {
      resetSecurityEventSinks();
      const spy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
      try {
        emitSecurityEvent({ event: 'token.revoked', clientId: 'c1' });
        expect(spy).toHaveBeenCalledTimes(1);
        expect(String(spy.mock.calls[0]![0])).toMatch(/^\{"stream":"security_event".*\}\n$/);
      } finally {
        spy.mockRestore();
      }
    });
  });

  it('retention classes: sign-ins, tokens and refusals are volume; the rest are changes', () => {
    expect([...VOLUME_EVENT_NAMES].sort()).toEqual([
      'challenge.failed',
      'challenge.unavailable',
      'client.metadata.refused',
      'credential.change_refused',
      'device.code_requested',
      'device.refused',
      'email.verification_failed',
      'passkey.refused',
      'password_reset.refused',
      'password_reset.requested',
      'policy.refused',
      'rate_limit.hit',
      'signin.challenge_issued',
      'signin.challenge_refused',
      'signin.refused',
      'signin.succeeded',
      'signup.refused',
      'step_up.refused',
      'step_up.succeeded',
      'token.introspected',
      'token.issued',
      'token.refresh.reuse_detected',
      'token.refreshed',
      'token.refused',
      'token.revoked',
      'token.scopes_withheld.no_organisation',
    ]);
  });
});
