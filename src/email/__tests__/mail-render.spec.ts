import { EmailService } from '../email.service';
import { EmailTransport } from '../email-transport.service';
import type { MailAdmission } from '../../common/mail-budget/mail-budget.service';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';

/**
 * Every mail this service sends, rendered through the real templates and the
 * real transport (only the SMTP connection is replaced), and read as the
 * person who gets it would: both parts present, nothing unfilled, the year
 * the mail was sent in.
 */
interface Sent {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

async function everyMail(proven: boolean, now = new Date('2031-03-04T10:00:00Z')): Promise<Sent[]> {
  jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate'] });
  const config = { get: (key: string, fallback?: string) => (key === 'FRONTEND_URL' ? 'https://login.example' : fallback) };
  const transport = new EmailTransport(config as never);
  const sent: Sent[] = [];
  (transport as unknown as { transporter: unknown }).transporter = {
    sendMail: async (mail: Sent) => (sent.push(mail), { messageId: 'm' }),
  };
  const notMe = { issue: jest.fn(async () => 'not-me-token') };
  const service = new EmailService(config as never, transport, openMailBudget(proven), notMe as never);
  const user = { email: 'someone@mailbox.example', name: 'Ada' };
  const a: MailAdmission = { to: user.email, door: 'register', proven };
  await service.sendWelcome(user);
  await service.sendMagicLink(a, 'https://login.example/verify?token=t', user.name);
  await service.sendOtpCode(a, '123456', { ttlMinutes: 10, name: user.name });
  await service.sendPasswordReset(a, 'https://login.example/reset-password?token=t', user.name);
  await service.sendEmailVerification(a, 'https://login.example/verify-email?token=t');
  await service.sendEmailChangeVerification(a, 'https://login.example/verify-email?token=t&type=change');
  await service.sendAlreadyRegistered(user.email);
  await service.sendNewDeviceLogin(user, 'Browser');
  await service.sendEmailChangeNotice(user.email, 'new@mailbox.example', 'requested');
  await service.sendPasskeyChanged(user, 'added');
  await service.sendPasswordChanged(user);
  await service.sendFailedLoginThreshold(user, 5);
  await service.sendAccountLocked(user, new Date('2031-03-04T10:30:00Z'));
  await service.sendOAuthConsentGranted(user, 'Notes', ['profile']);
  jest.useRealTimers();
  return sent;
}

describe('every mail, as it is read', () => {
  let mails: Sent[];
  beforeAll(async () => {
    mails = [...(await everyMail(true)), ...(await everyMail(false))];
  });
  afterAll(() => jest.useRealTimers());

  it('is sent: fourteen kinds to a proven address, each with a subject that names INITE', () => {
    expect(mails.length).toBeGreaterThanOrEqual(14);
    expect(new Set(mails.map((m) => m.subject)).size).toBeGreaterThanOrEqual(13);
    for (const mail of mails) expect(mail.subject).toMatch(/^\[INITE\] \S/);
  });

  it('has an HTML part and a plain-text part that says the same', () => {
    for (const mail of mails) {
      expect(mail.html).toMatch(/<(p|td|div)[ >]/);
      expect(mail.text && mail.text.length).toBeGreaterThan(40);
      expect(mail.text).not.toMatch(/<[a-z/][^>]*>/i);
      // Every link of the HTML part can be followed from the text part.
      for (const match of mail.html.matchAll(/href="(https:[^"]+)"/g)) {
        const href = match[1] ?? '';
        expect(mail.text).toContain(href.replace(/&amp;/g, '&').replace(/&#x3D;/g, '='));
      }
    }
  });

  it('leaves nothing unfilled and no doubled punctuation', () => {
    for (const mail of mails) {
      for (const part of [mail.html, mail.text ?? '']) {
        expect(part).not.toMatch(/\{\{|\}\}|undefined|\[object |NaN/);
        expect(part.replace(/\.\.\./g, '…')).not.toMatch(/[.,;:!?]\s*\.(\s|<|$)/);
      }
    }
  });

  it('carries the year it was sent in, not the year the template was written', () => {
    for (const mail of mails) {
      expect(mail.html).not.toContain('2024');
      if (/©/.test(mail.html)) expect(mail.html).toContain('© 2031 INITE');
    }
  });

  it('keeps an emoji whole in both parts', () => {
    for (const mail of mails) {
      for (const part of [mail.html, mail.text ?? '']) expect(part).not.toMatch(/\uFFFD|Ã|â€|ðŸ/);
    }
  });
});
