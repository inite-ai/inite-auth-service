import { domainList, emailDomain, isDisposableEmail } from '../disposable-email';
import { DISPOSABLE_EMAIL_DOMAINS } from '../disposable-email-domains';
import { SIGNUP_REFUSED_MESSAGE } from '../signup-policy.service';
import { settingDef } from '../../settings/settings.registry';
import { fakeSignupPolicy } from '../signup-policy.test-fixture';

/**
 * A disposable mailbox proves nothing about a person, so no account is
 * created on one. The match is by suffix: these providers answer on any
 * subdomain, and an exact comparison is passed by adding a label.
 */
describe('disposable e-mail domains are refused at sign-up', () => {
  it.each([
    'a@guerrillamail.com',
    'a@guerrillamailblock.com',
    'a@sharklasers.com',
    'a@grr.la',
    'a@mailinator.com',
    'a@yopmail.com',
    'a@tempmail.com',
    'a@10minutemail.com',
    'a@pokemail.net',
    'a@spam4.me',
  ])('%s is disposable', (email) => {
    expect(isDisposableEmail(email)).toBe(true);
  });

  it('matches a subdomain and ignores case, spaces and a trailing dot', () => {
    expect(isDisposableEmail('a@inbox.mailinator.com')).toBe(true);
    expect(isDisposableEmail('a@x.y.Sharklasers.COM')).toBe(true);
    expect(isDisposableEmail('A@GRR.LA. ')).toBe(true);
  });

  it('does not match a domain that merely ends with the same letters', () => {
    expect(isDisposableEmail('a@notgrr.la')).toBe(false);
    expect(isDisposableEmail('a@mailinator.com.example.org')).toBe(false);
    expect(isDisposableEmail('a@gmail.com')).toBe(false);
    expect(isDisposableEmail('a@example.com')).toBe(false);
    expect(isDisposableEmail('no-at-sign')).toBe(false);
  });

  it('reads the domain after the last @', () => {
    expect(emailDomain('"a@gmail.com"@yopmail.com')).toBe('yopmail.com');
  });

  it('an operator adds domains and exempts one; the exception wins', () => {
    const blocked = domainList(' Throwaway.example , @other.example ');
    expect(isDisposableEmail('a@mx.throwaway.example', { blocked })).toBe(true);
    expect(isDisposableEmail('a@other.example', { blocked })).toBe(true);
    const allowed = domainList('mailinator.com,throwaway.example');
    expect(isDisposableEmail('a@mailinator.com', { blocked, allowed })).toBe(false);
    expect(isDisposableEmail('a@mx.throwaway.example', { blocked, allowed })).toBe(false);
    expect(isDisposableEmail('a@yopmail.com', { blocked, allowed })).toBe(true);
  });

  it('a blocked entry can never be a bare top-level domain match', () => {
    // `com` in the setting must not block every .com address.
    expect(isDisposableEmail('a@example.com', { blocked: domainList('com') })).toBe(false);
  });

  it('the bundled list is lower-case, unique and holds domains only', () => {
    expect(new Set(DISPOSABLE_EMAIL_DOMAINS).size).toBe(DISPOSABLE_EMAIL_DOMAINS.length);
    for (const d of DISPOSABLE_EMAIL_DOMAINS) {
      expect(d).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    }
  });

  it('both lists are runtime settings, read on every call', () => {
    expect(settingDef('SIGNUP_BLOCKED_EMAIL_DOMAINS')?.type).toBe('csv');
    expect(settingDef('SIGNUP_ALLOWED_EMAIL_DOMAINS')?.type).toBe('csv');
    const env: Record<string, string | undefined> = {};
    const policy = fakeSignupPolicy(env);
    expect(policy.isRefusedEmail('a@corp.example', 'password')).toBe(false);
    env.SIGNUP_BLOCKED_EMAIL_DOMAINS = 'corp.example';
    expect(policy.isRefusedEmail('a@corp.example', 'password')).toBe(true);
    expect(() => policy.assertEmailAllowed('a@corp.example', 'password')).toThrow(
      SIGNUP_REFUSED_MESSAGE,
    );
    env.SIGNUP_ALLOWED_EMAIL_DOMAINS = 'corp.example';
    expect(() => policy.assertEmailAllowed('a@corp.example', 'password')).not.toThrow();
  });
});
