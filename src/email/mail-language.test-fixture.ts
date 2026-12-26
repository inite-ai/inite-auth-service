import type { Locale } from '../common/locale';
import { MailLanguageService } from './mail-language.service';

/**
 * The real language choice over a database that answers one thing: the
 * account at every address has this language stored, or (null) no address
 * has an account. The language of the request is whatever the test runs in.
 */
export function mailLanguage(stored: Locale | null = null): MailLanguageService {
  const prisma = {
    user: { findUnique: async () => (stored ? { locale: stored } : null) },
    $queryRaw: async () => [],
  };
  return new MailLanguageService(prisma as never);
}
