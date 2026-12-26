import { en, type Dict, type TKey } from './dictionary'
import { ru } from './ru'
import { pt } from './pt'
import { es } from './es'

/**
 * The dictionaries and the language in use, without React: what a component
 * says through `useT` (./index.tsx), code outside a component says through
 * `translate` here (the API client's error text, lib/problem-text.ts).
 * The provider keeps `current` in step with the person's choice.
 */
export type LocaleCode = 'en' | 'ru' | 'pt' | 'es'

export const DICTS: Record<LocaleCode, Partial<Dict>> = { en, ru, pt, es }

export type Vars = Record<string, string | number>
export type Translate = (key: TKey, vars?: Vars) => string

let current: LocaleCode = 'en'

export function setCurrentLocale(code: LocaleCode): void {
  current = code
}

export function currentLocale(): LocaleCode {
  return current
}

function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (_, key: string) => (key in vars ? String(vars[key]) : `{${key}}`))
}

export function translateIn(locale: LocaleCode, key: TKey, vars?: Vars): string {
  return interpolate(DICTS[locale]?.[key] ?? en[key], vars)
}

/** In the language the page is in. */
export const translate: Translate = (key, vars) => translateIn(current, key, vars)
