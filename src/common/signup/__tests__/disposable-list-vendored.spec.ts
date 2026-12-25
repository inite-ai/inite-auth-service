import vendored from '../data/disposable-email-blocklist.json';
import { DISPOSABLE_LIST_SNAPSHOT, domainList, isDisposableEmail } from '../disposable-email';
import { EMAIL_DOMAIN_REFUSED_REASON, SIGNUP_REFUSED_MESSAGE } from '../signup-policy.service';
import { fakeSignupPolicy } from '../signup-policy.test-fixture';
import { settingDef } from '../../settings/settings.registry';
import { captureSecurityEvents } from '../../../security-events/security-events.test-fixture';
import type { EmailDoor } from '../../../security-events/catalogue';

/**
 * The bundled list is mostly a vendored snapshot of an upstream project. It
 * is data somebody else wrote, so what is held here is checked as data: its
 * origin is recorded, every line is a domain, and it can be switched off or
 * excepted from at runtime.
 */
describe('the vendored list of disposable e-mail domains', () => {
  it('records where it came from, under which licence and when', () => {
    expect(vendored.source).toBe(
      'https://github.com/disposable-email-domains/disposable-email-domains',
    );
    expect(vendored.license).toBe('CC0-1.0');
    expect(vendored.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(vendored.snapshot).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(DISPOSABLE_LIST_SNAPSHOT.commit).toBe(vendored.commit);
  });

  it('holds lower-case domains only, sorted and unique', () => {
    expect(vendored.domains.length).toBeGreaterThan(10_000);
    expect(new Set(vendored.domains).size).toBe(vendored.domains.length);
    expect([...vendored.domains].sort()).toEqual(vendored.domains);
    const notADomain = vendored.domains.filter((d) => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d));
    expect(notADomain).toEqual([]);
  });

  it('names no mailbox provider people use for ordinary mail', () => {
    for (const domain of ['gmail.com', 'outlook.com', 'yahoo.com', 'proton.me', 'icloud.com']) {
      expect(isDisposableEmail(`a@${domain}`)).toBe(false);
    }
  });

  it.each([
    'mailto.plus',
    'gmeenramy.com',
    'fexpost.com',
    'fexbox.org',
    'fextemp.com',
    'merepost.com',
    'olipii.com',
  ])('%s is in the snapshot, and its subdomains match', (domain) => {
    expect(vendored.domains).toContain(domain);
    expect(isDisposableEmail(`a@${domain}`)).toBe(true);
    expect(isDisposableEmail(`a@mx.${domain}`)).toBe(true);
  });

  it('an entry kept in this repository covers what the snapshot lacks', () => {
    expect(vendored.domains).not.toContain('mail.cx');
    expect(isDisposableEmail('a@mail.cx')).toBe(true);
    expect(isDisposableEmail('a@notmail.cx')).toBe(false);
  });
});

describe('the settings of the bundled list', () => {
  const LISTED = 'a@mailto.plus';

  it('SIGNUP_DISPOSABLE_LIST_ENABLED is on by default', () => {
    expect(settingDef('SIGNUP_DISPOSABLE_LIST_ENABLED')).toMatchObject({
      type: 'flag',
      default: 'true',
    });
    expect(fakeSignupPolicy().isRefusedEmail(LISTED, 'password')).toBe(true);
  });

  it('off, the bundled list is not applied and the operator additions still are', () => {
    const policy = fakeSignupPolicy({
      SIGNUP_DISPOSABLE_LIST_ENABLED: 'false',
      SIGNUP_BLOCKED_EMAIL_DOMAINS: 'corp.example',
    });
    expect(policy.isRefusedEmail(LISTED, 'password')).toBe(false);
    expect(policy.isRefusedEmail('a@mailinator.com', 'password')).toBe(false);
    expect(policy.isRefusedEmail('a@mx.corp.example', 'password')).toBe(true);
  });

  it('an allowed domain wins over the bundled list, read on every call', () => {
    const env: Record<string, string | undefined> = {};
    const policy = fakeSignupPolicy(env);
    expect(policy.isRefusedEmail(LISTED, 'password')).toBe(true);
    env.SIGNUP_ALLOWED_EMAIL_DOMAINS = 'mailto.plus';
    expect(policy.isRefusedEmail(LISTED, 'password')).toBe(false);
    expect(policy.isRefusedEmail('a@fexpost.com', 'password')).toBe(true);
  });

  it('the default exceptions are let through, whatever the snapshot says of them', () => {
    const defaults = [...domainList(settingDef('SIGNUP_ALLOWED_EMAIL_DOMAINS')?.default)];
    expect(defaults).toHaveLength(4);
    const policy = fakeSignupPolicy();
    for (const domain of defaults) {
      expect(policy.isRefusedEmail(`a@${domain}`, 'password')).toBe(false);
      expect(() => policy.assertEmailAllowed(`a@${domain}`, 'email-change')).not.toThrow();
    }
    // The default is not decoration: the snapshot names at least one of them.
    expect(defaults.some((domain) => isDisposableEmail(`a@${domain}`))).toBe(true);
  });

  it('a value an operator sets replaces the default exceptions as a whole', () => {
    const listed = [...domainList(settingDef('SIGNUP_ALLOWED_EMAIL_DOMAINS')?.default)].find(
      (domain) => isDisposableEmail(`a@${domain}`),
    );
    const policy = fakeSignupPolicy({ SIGNUP_ALLOWED_EMAIL_DOMAINS: 'none.invalid' });
    expect(policy.isRefusedEmail(`a@${listed}`, 'password')).toBe(true);
  });
});

describe('a refusal is recorded with the door and the domain', () => {
  const DOORS: EmailDoor[] = ['password', 'magic-link', 'email-code', 'federation', 'email-change'];

  it.each(DOORS)('%s: one signup.refused event, no address in it', (door) => {
    const captured = captureSecurityEvents();
    try {
      const policy = fakeSignupPolicy();
      expect(() => policy.assertEmailAllowed('Some.Person@MX.Mailto.Plus', door)).toThrow(
        SIGNUP_REFUSED_MESSAGE,
      );
      expect(captured.records).toHaveLength(1);
      expect(captured.records[0]).toMatchObject({
        event: 'signup.refused',
        outcome: 'refused',
        door,
        reason: EMAIL_DOMAIN_REFUSED_REASON,
        details: { emailDomain: 'mx.mailto.plus' },
      });
      expect(captured.lines.join('\n').toLowerCase()).not.toContain('some.person');
    } finally {
      captured.restore();
    }
  });

  it('an address that is let through records nothing', () => {
    const captured = captureSecurityEvents();
    try {
      fakeSignupPolicy().assertEmailAllowed('a@example.org', 'password');
      expect(captured.records).toHaveLength(0);
    } finally {
      captured.restore();
    }
  });

  it('the answer is the same for the bundled list and for an operator addition', () => {
    const policy = fakeSignupPolicy({ SIGNUP_BLOCKED_EMAIL_DOMAINS: 'corp.example' });
    const answer = (email: string): unknown => {
      try {
        policy.assertEmailAllowed(email, 'password');
        return null;
      } catch (error) {
        return (error as { getResponse(): unknown }).getResponse();
      }
    };
    expect(answer('a@mailto.plus')).toEqual(answer('a@corp.example'));
    expect(answer('a@mailto.plus')).not.toBeNull();
  });
});
