import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { findUserByEmail } from '../common/email-identity';
import { asLocale, type Locale } from '../common/locale';
import { requestContext } from '../common/request-context';
import { mailTexts, type MailTexts } from './i18n';

/**
 * The language a mail is written in. Asked once per mail by EmailService,
 * so no sender chooses a language itself and none can forget to:
 *
 *  1. the language stored on the account that has the address
 *     (`users.locale`: taken at sign-up, changed only by the person);
 *  2. else the language of the request that caused the mail, when the mail
 *     answers what the person at that request did (a link or a code they
 *     asked for, a change they made): this is the case of an address with
 *     no account yet;
 *  3. else English.
 *
 * A notice about something somebody else may have done to the account (wrong
 * passwords, the lock that follows) never takes the second step: whoever is
 * guessing a password does not choose the language the owner is warned in.
 */
@Injectable()
export class MailLanguageService {
  private readonly logger = new Logger(MailLanguageService.name);

  constructor(private readonly prisma: PrismaService) {}

  async localeFor(address: string, opts: { fromRequest: boolean }): Promise<Locale | null> {
    const stored = await this.stored(address);
    if (stored) return stored;
    return opts.fromRequest ? requestContext.getLocale() : null;
  }

  async textsFor(address: string, opts: { fromRequest: boolean }): Promise<MailTexts> {
    return mailTexts(await this.localeFor(address, opts));
  }

  /** A mail is still sent when the language cannot be read: in the next language of the list. */
  private async stored(address: string): Promise<Locale | null> {
    try {
      const owner = await findUserByEmail(this.prisma, address, { select: { locale: true } });
      return asLocale(owner?.locale);
    } catch (error: unknown) {
      this.logger.warn(`Mail language not read: ${error instanceof Error ? error.message : 'unknown error'}`);
      return null;
    }
  }
}
