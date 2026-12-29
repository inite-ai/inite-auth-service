import { DICTS, translateIn, type LocaleCode } from '../frontend/lib/i18n/current';

const keys = [
  'landing.title',
  'landing.summary',
  'landing.create',
  'landing.account',
  'landing.discovery',
  'landing.signIn',
  'landing.docs',
] as const;

describe.each(Object.keys(DICTS) as LocaleCode[])('Identity landing in %s', (locale) => {
  it('provides all copy in the selected language without an English fallback', () => {
    for (const key of keys) {
      expect(DICTS[locale][key]?.trim()).toBeTruthy();
      if (locale !== 'en') expect(translateIn(locale, key)).not.toBe(translateIn('en', key));
    }
  });

  it('distinguishes registration, account access and sign-in', () => {
    const actions = keys.slice(2).map((key) => translateIn(locale, key));
    expect(new Set(actions).size).toBe(actions.length);
  });
});
