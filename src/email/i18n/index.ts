import { DEFAULT_LOCALE, type Locale } from '../../common/locale';
import { en, type MailTexts } from './en';
import { ru } from './ru';
import { es } from './es';
import { pt } from './pt';

export type { MailTexts } from './en';

const TEXTS: Record<Locale, MailTexts> = { en, ru, es, pt };

/** The sentences of the mails in one language; English for no language. */
export function mailTexts(locale: Locale | null | undefined): MailTexts {
  return TEXTS[locale ?? DEFAULT_LOCALE] ?? en;
}
