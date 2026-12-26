import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { IdentityService } from '../identity.service';
import { IdentityAccountService } from '../identity-account.service';
import { UpdateProfileDto } from '../dto/update-profile.dto';
import { selfProfile } from '../self-profile';
import { requestContext } from '../../common/request-context';
import { MailLanguageService } from '../../email/mail-language.service';

/**
 * `users.locale`: the language an account's mail is written in. It is taken
 * once, when the account is opened, from the language the person was
 * reading; after that only the person changes it. A later request in
 * another language changes nothing.
 */
function accounts() {
  const rows: Array<Record<string, unknown>> = [];
  const prisma = {
    user: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `u${rows.length + 1}`, ...data };
        rows.push(row);
        return row;
      },
      findUnique: async ({ where }: { where: { id?: string; email?: string } }) =>
        rows.find((r) => (where.id ? r.id === where.id : r.email === where.email)) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) =>
        Object.assign(rows.find((r) => r.id === where.id) ?? {}, data),
    },
    $queryRaw: async () => [],
  };
  let n = 0;
  const did = { generateDid: async () => ({ did: `did:key:z${++n}`, publicKey: 'k' }) };
  const identity = new IdentityService(prisma as never, did as never, {} as never);
  const account = new IdentityAccountService(prisma as never, {} as never, identity);
  return { rows, identity, account, language: new MailLanguageService(prisma as never) };
}

describe("an account's language", () => {
  it('is the language of the request that opened the account, at every door', async () => {
    const { rows, identity } = accounts();
    await requestContext.run({ requestId: 'r', locale: 'ru' }, () => identity.createIdentity('a@example.com', 'A'));
    // A wallet, a passkey or Telegram: no address, the same request.
    await requestContext.run({ requestId: 'r', locale: 'es' }, () => identity.createIdentity());
    expect(rows.map((r) => r.locale)).toEqual(['ru', 'es']);
  });

  it('is not known for an account opened where no language is said', async () => {
    const { rows, identity } = accounts();
    await requestContext.run({ requestId: 'r' }, () => identity.createIdentity('scim@example.com'));
    await identity.createIdentity('script@example.com');
    expect(rows.map((r) => r.locale)).toEqual([null, null]);
  });

  it('is not overwritten by a later request in another language', async () => {
    const { rows, identity, language } = accounts();
    await requestContext.run({ requestId: 'r', locale: 'pt' }, () => identity.createIdentity('a@example.com'));
    const asked = await requestContext.run({ requestId: 'r2', locale: 'ru' }, () =>
      language.localeFor('a@example.com', { fromRequest: true }),
    );
    expect(asked).toBe('pt');
    expect(rows[0]?.locale).toBe('pt');
  });

  it('is changed by the person, and the next mail is in it', async () => {
    const { rows, identity, account, language } = accounts();
    const user = await requestContext.run({ requestId: 'r', locale: 'pt' }, () =>
      identity.createIdentity('a@example.com'),
    );
    await account.updateProfile(user.id, { locale: 'es' });
    expect(rows[0]?.locale).toBe('es');
    expect(await language.localeFor('a@example.com', { fromRequest: false })).toBe('es');
    // A profile change that says nothing of the language leaves it.
    await account.updateProfile(user.id, { name: 'A' });
    expect(rows[0]?.locale).toBe('es');
  });

  it('is shown to the account, and is one of the list or nothing', () => {
    const base = { id: 'u', did: 'd', email: null, emailVerified: false, metadata: null, createdAt: new Date(0) };
    expect(selfProfile({ ...base, locale: 'ru' } as never).locale).toBe('ru');
    expect(selfProfile({ ...base, locale: null } as never).locale).toBeNull();
    expect(selfProfile({ ...base, locale: 'xx' } as never).locale).toBeNull();
  });

  it('is refused when it is not a language the service has', async () => {
    const errors = async (body: unknown) => validate(plainToInstance(UpdateProfileDto, body));
    for (const locale of ['en', 'ru', 'es', 'pt']) expect(await errors({ locale })).toHaveLength(0);
    for (const locale of ['de', 'EN', 'en-US', '', null, 5, ['ru']]) {
      const found = await errors({ locale });
      // `null` is "not given" to @IsOptional: nothing is written for it.
      if (locale === null) expect(found).toHaveLength(0);
      else expect(found[0]?.property).toBe('locale');
    }
  });
});

describe('the language of a mail to an address', () => {
  it('is the language of the request when no account has the address, and English when that is not said', async () => {
    const { language } = accounts();
    const at = (locale?: 'ru') =>
      requestContext.run({ requestId: 'r', ...(locale ? { locale } : {}) }, () =>
        language.textsFor('nobody@example.com', { fromRequest: true }),
      );
    expect((await at('ru')).lang).toBe('ru');
    expect((await at()).lang).toBe('en');
  });

  it('falls back when the account cannot be read: the mail is still written', async () => {
    const broken = { user: { findUnique: async () => Promise.reject(new Error('down')) }, $queryRaw: async () => [] };
    const language = new MailLanguageService(broken as never);
    const texts = await requestContext.run({ requestId: 'r', locale: 'es' }, () =>
      language.textsFor('a@example.com', { fromRequest: true }),
    );
    expect(texts.lang).toBe('es');
  });
});
