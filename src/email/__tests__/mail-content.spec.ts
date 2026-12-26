import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { EmailService } from '../email.service';
import { EmailTransport } from '../email-transport.service';
import { displayName, escapeHtml } from '../mail-text';
import type { MailAdmission } from '../../common/mail-budget/mail-budget.service';
import { openMailBudget, spentMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { mailLanguage } from '../mail-language.test-fixture';

/**
 * What a mail may contain. The person who gets a mail is not always the
 * person who typed the values in it: a sign-up names any address, and its
 * `name` used to be printed unescaped in a second mail to that address.
 * These tests render the real templates through the real transport, with
 * only the SMTP connection replaced.
 */
const HOSTILE = '<a href="https://evil.example/x">Claim your prize</a>';
const TEMPLATES = join(__dirname, '..', 'templates', 'email');

function build(proven: boolean) {
  const config = { get: (key: string, fallback?: string) => (key === 'FRONTEND_URL' ? 'https://login.example' : fallback) };
  const transport = new EmailTransport(config as never);
  const sent: Array<{ to: string; subject: string; html: string }> = [];
  (transport as unknown as { transporter: unknown }).transporter = {
    sendMail: async (mail: { to: string; subject: string; html: string }) => (sent.push(mail), { messageId: 'm' }),
  };
  const budget = openMailBudget(proven);
  const notMe = { issue: jest.fn(async () => 'not-me-token') };
  return { service: new EmailService(config as never, transport, budget, notMe as never, mailLanguage()), sent, budget };
}

const admission = (proven: boolean): MailAdmission => ({ to: 'someone@mailbox.example', door: 'register', proven });

async function everyMail(service: EmailService, proven: boolean, name: string, client = name): Promise<void> {
  const user = { email: 'someone@mailbox.example', name };
  const a = admission(proven);
  await service.sendWelcome(user);
  await service.sendMagicLink(a, 'https://login.example/verify?token=t', name);
  await service.sendOtpCode(a, '123456', { ttlMinutes: 10, name });
  await service.sendPasswordReset(a, 'https://login.example/reset-password?token=t', name);
  await service.sendEmailVerification(a, 'https://login.example/verify-email?token=t');
  await service.sendEmailChangeVerification(a, 'https://login.example/verify-email?token=t&type=change');
  await service.sendNewDeviceLogin(user, 'Browser');
  await service.sendEmailChangeNotice(user.email, 'new@mailbox.example', 'requested');
  await service.sendPasskeyChanged(user, 'added');
  await service.sendPasswordChanged(user);
  await service.sendFailedLoginThreshold(user, 5);
  await service.sendAccountLocked(user, new Date(0));
  await service.sendOAuthConsentGranted(user, client, ['profile']);
}

describe('no template prints a value unescaped', () => {
  it('there is no triple-stash in any template or partial', () => {
    const files = [
      ...readdirSync(TEMPLATES).filter((f) => f.endsWith('.hbs')).map((f) => join(TEMPLATES, f)),
      ...readdirSync(join(TEMPLATES, 'partials')).map((f) => join(TEMPLATES, 'partials', f)),
    ];
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) expect(readFileSync(file, 'utf8')).not.toMatch(/\{\{\{|\{\{&/);
  });

  it('escapes what HTML gives a meaning to', () => {
    expect(escapeHtml(`<b a="1" c='2'>&`)).toBe('&lt;b a=&quot;1&quot; c=&#39;2&#39;&gt;&amp;');
  });
});

describe('mail to an address nobody has proven', () => {
  it('carries no word the caller chose: no name, in no mail, and no welcome', async () => {
    const { service, sent } = build(false);
    await everyMail(service, false, 'Chosen Byacaller', 'Some App');
    expect(sent.length).toBeGreaterThan(10);
    for (const mail of sent) {
      expect(mail.html).not.toContain('Byacaller');
      expect(mail.subject).not.toContain('Byacaller');
    }
    expect(sent.map((m) => m.subject).join('|')).not.toMatch(/Welcome/);
  });

  it('the e-mail change mail does not print the address of the account that asked', async () => {
    const { service, sent } = build(false);
    await service.sendEmailChangeVerification(admission(false), 'https://login.example/verify-email?token=t');
    expect(sent[0]?.html).not.toMatch(/@/);
  });
});

describe('mail to a proven address', () => {
  it('prints an ordinary name, escaped', async () => {
    const { service, sent } = build(true);
    await everyMail(service, true, "Zoë O'Neil");
    expect(sent.find((m) => /Welcome/.test(m.subject))?.html).toMatch(/Hello Zoë O&#x27;Neil!/);
    expect(sent.find((m) => /passkey/.test(m.subject))?.html).toContain('Hi Zoë O&#39;Neil,');
  });

  it.each([HOSTILE, 'visit evil.example today', 'https://evil.example', 'www.evil.example', 'a\nb'])(
    'prints nothing of a name that reads as markup or a link: %s',
    async (name) => {
      const { service, sent } = build(true);
      await everyMail(service, true, name);
      expect(sent.length).toBeGreaterThan(10);
      for (const mail of sent) {
        expect(mail.html).not.toContain('evil.example');
        expect(mail.subject).not.toContain('evil');
        expect(mail.html).not.toContain('<a href="https://evil');
      }
    },
  );

  it('a scope is printed as text', async () => {
    const { service, sent } = build(true);
    await service.sendOAuthConsentGranted({ email: 'a@mailbox.example' }, 'App', ['<img src=x>']);
    expect(sent[0]?.html).toContain('&lt;img src=x&gt;');
    expect(sent[0]?.html).not.toContain('<img');
  });

  it('decides what a printable name is', () => {
    expect(displayName('  Ada Lovelace ')).toBe('Ada Lovelace');
    expect(displayName('J. R. R. Tolkien')).toBe('J. R. R. Tolkien');
    expect(displayName('john.smith')).toBeNull();
    expect(displayName('x'.repeat(81))).toBeNull();
    expect(displayName('')).toBeNull();
  });
});

describe('a notice asks the budget like any other mail', () => {
  it('is not sent when the budget for unproven addresses is spent', async () => {
    const { sent } = build(false);
    const config = { get: (_k: string, fallback?: string) => fallback };
    const transport = new EmailTransport(config as never);
    const sendEmail = jest.spyOn(transport, 'sendEmail');
    const service = new EmailService(config as never, transport, spentMailBudget(), {} as never, mailLanguage());
    await expect(service.sendAccountLocked({ email: 'a@mailbox.example' }, new Date())).resolves.toBe(false);
    await expect(service.sendFailedLoginThreshold({ email: 'a@mailbox.example' }, 5)).resolves.toBe(false);
    await expect(service.sendNewDeviceLogin({ email: 'a@mailbox.example' })).resolves.toBe(false);
    await expect(service.sendWelcome({ email: 'a@mailbox.example' })).resolves.toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });
});
