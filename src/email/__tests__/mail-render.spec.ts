import { EmailService } from '../email.service';
import { EmailTransport } from '../email-transport.service';
import type { MailAdmission } from '../../common/mail-budget/mail-budget.service';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { SUPPORTED_LOCALES, type Locale } from '../../common/locale';
import { requestContext } from '../../common/request-context';
import { mailLanguage } from '../mail-language.test-fixture';

/**
 * Every mail this service sends, rendered through the real templates and the
 * real transport (only the SMTP connection is replaced), and read as the
 * person who gets it would: both parts present, nothing unfilled, the year
 * the mail was sent in. Once per language an account can have: the recipient
 * here is an account with that language stored.
 */
interface Sent {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

async function everyMail(proven: boolean, locale: Locale, now = new Date('2031-03-04T10:00:00Z')): Promise<Sent[]> {
  jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate'] });
  const config = { get: (key: string, fallback?: string) => (key === 'FRONTEND_URL' ? 'https://login.example' : fallback) };
  const transport = new EmailTransport(config as never);
  const sent: Sent[] = [];
  (transport as unknown as { transporter: unknown }).transporter = {
    sendMail: async (mail: Sent) => (sent.push(mail), { messageId: 'm' }),
  };
  const notMe = { issue: jest.fn(async () => 'not-me-token') };
  const service = new EmailService(config as never, transport, openMailBudget(proven), notMe as never, mailLanguage(locale));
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

/** What the mail says besides the values the test put in and the names no language translates. */
function sentences(mail: Sent): string {
  return `${mail.subject}\n${mail.text ?? ''}`
    .replace(/https?:\/\/\S+|\S+@\S+/g, ' ')
    .replace(/\b(INITE|Ada|Notes|Browser|profile|passkey|UTC)\b/gi, ' ');
}

describe.each(SUPPORTED_LOCALES)('every mail, as it is read (%s)', (locale) => {
  let mails: Sent[];
  beforeAll(async () => {
    mails = [...(await everyMail(true, locale)), ...(await everyMail(false, locale))];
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
        expect(mail.text).toContain(href.replace(/&#x3D;/g, '=').replace(/&amp;/g, '&'));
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

  it('declares its language where it is a whole page', () => {
    const pages = mails.filter((m) => m.html.includes('<html'));
    expect(pages.length).toBe(7);
    for (const mail of pages) expect(mail.html).toContain(`<html lang="${locale}">`);
  });

  it('is in one language: no English sentence in a translated mail', () => {
    for (const mail of mails) {
      const english = /\b(the|your|you|this|that|was|with|and|if|to|of|is)\b/i.exec(sentences(mail));
      if (locale === 'en') expect(english).not.toBeNull();
      else expect(english?.[0]).toBeUndefined();
    }
  });

  it('reads as it did when it was last reviewed', () => {
    // Subject and plain-text part: what a native speaker proof-reads.
    expect(mails.map((m) => `${m.subject}\n\n${m.text ?? ''}`)).toMatchSnapshot();
  });

  it('keeps an emoji whole in both parts', () => {
    for (const mail of mails) {
      for (const part of [mail.html, mail.text ?? '']) expect(part).not.toMatch(/\uFFFD|Ã|â€|ðŸ/);
    }
  });
});

describe('the language of a mail', () => {
  /** The subjects of three notices to an account: one its owner causes, two anybody can. */
  async function subjects(stored: Locale | null, asked?: Locale): Promise<string[]> {
    const config = { get: (_key: string, fallback?: string) => fallback };
    const transport = new EmailTransport(config as never);
    const sent: Sent[] = [];
    (transport as unknown as { transporter: unknown }).transporter = {
      sendMail: async (mail: Sent) => (sent.push(mail), { messageId: 'm' }),
    };
    const service = new EmailService(config as never, transport, openMailBudget(true), {} as never, mailLanguage(stored));
    const user = { email: 'someone@mailbox.example' };
    const send = async (): Promise<void> => {
      await service.sendPasswordChanged(user);
      await service.sendFailedLoginThreshold(user, 5);
      await service.sendAccountLocked(user, new Date('2031-03-04T10:30:00Z'));
    };
    await (asked ? requestContext.run({ requestId: 'r', locale: asked }, send) : send());
    return sent.map((m) => m.subject);
  }

  it("is the account's own, whatever language the request is in", async () => {
    expect(await subjects('pt', 'ru')).toEqual([
      '[INITE] Sua senha foi alterada',
      '[INITE] Várias tentativas de login sem sucesso',
      '[INITE] Sua conta foi bloqueada temporariamente',
    ]);
  });

  it('is the language of the request for an account that has none stored, when its owner made the request', async () => {
    const [changed] = await subjects(null, 'es');
    expect(changed).toBe('[INITE] Tu contraseña cambió');
  });

  it('is never chosen by whoever is guessing the password', async () => {
    const [, failed, locked] = await subjects(null, 'es');
    expect(failed).toBe('[INITE] Multiple failed sign-in attempts');
    expect(locked).toBe('[INITE] Your account has been temporarily locked');
  });

  it('is English when nothing says otherwise', async () => {
    expect((await subjects(null))[0]).toBe('[INITE] Your password was changed');
  });
});
