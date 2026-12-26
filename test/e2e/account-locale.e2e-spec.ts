import { randomBytes } from 'node:crypto';
import { closeDb, db } from './support/db';
import { mailTo, unique, verifyEmail } from './support/flows';
import { Visitor } from './support/http';

afterAll(closeDb);

/**
 * `users.locale` (migration 0054): the language an account's mail is
 * written in. Taken at sign-up from the language of the request, changed
 * only by the person, and read by every mail.
 *
 * The sentences matched here are the ASCII ones of each language: the mail
 * sink undoes quoted-printable line breaks, not every encoded character.
 */
const SPANISH = { 'accept-language': 'es-MX,es;q=0.9,en;q=0.8' };
const RUSSIAN = { 'accept-language': 'ru-RU,ru;q=0.9' };

const languageOf = async (email: string): Promise<string | null> =>
  (await db().user.findUniqueOrThrow({ where: { email }, select: { locale: true } })).locale;

async function signUp(visitor: Visitor, headers?: Record<string, string>) {
  const email = `person@${unique()}.e2e.test`;
  const password = `E2e-${randomBytes(18).toString('base64url')}`;
  const res = await visitor.post('/v1/auth/password/register', { json: { email, password, name: 'E2E Person' }, headers });
  expect(res.status).toBe(201);
  return { email, password };
}

describe("an account's language", () => {
  it('is taken at sign-up from the language of the request, and the first mail is in it', async () => {
    const visitor = new Visitor();
    const person = await signUp(visitor, SPANISH);
    expect(await languageOf(person.email)).toBe('es');
    expect(await mailTo(person.email, /O copia este enlace:/)).toMatch(/\/verify-email\?token=[0-9a-f]+/);
    expect((await verifyEmail(visitor, person.email)).status).toBeLessThan(300);
  });

  it('is not known when the request names no language of ours, and the mail is in English', async () => {
    const person = await signUp(new Visitor(), { 'accept-language': 'de-DE,de;q=0.9' });
    expect(await languageOf(person.email)).toBeNull();
    await mailTo(person.email, /Or copy this link:/);
  });

  it('is changed by the person only: a later request in another language neither changes it nor chooses the mail', async () => {
    const visitor = new Visitor();
    const person = await signUp(visitor, SPANISH);
    await verifyEmail(visitor, person.email);
    const signedIn = await visitor.post('/v1/auth/password/login', {
      json: { email: person.email, password: person.password },
      headers: RUSSIAN,
    });
    expect(signedIn.status).toBeLessThan(300);
    const bearer = signedIn.body.access_token as string;
    expect(await languageOf(person.email)).toBe('es');
    expect((await visitor.get('/v1/auth/identity/me', { bearer })).body.locale).toBe('es');

    // The language switcher of a signed-in page.
    const chosen = await visitor.request('PUT', '/v1/auth/identity/profile', { bearer, json: { locale: 'pt' } });
    expect(chosen.status).toBeLessThan(300);
    expect(await languageOf(person.email)).toBe('pt');

    const refused = await visitor.request('PUT', '/v1/auth/identity/profile', { bearer, json: { locale: 'de' } });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'validation_failed' });
    expect(await languageOf(person.email)).toBe('pt');

    // Asked from a Russian page: the mail is the account's, in Portuguese.
    const reset = await new Visitor().post('/v1/auth/password/reset-request', {
      json: { email: person.email },
      headers: RUSSIAN,
    });
    expect(reset.status).toBeLessThan(300);
    await mailTo(person.email, /Este link expira em 1 hora\./);
    expect(await languageOf(person.email)).toBe('pt');
  });
});

describe('migration 0054: users.locale', () => {
  it('lets the previous release write an account without it, and holds the list of languages', async () => {
    const email = `old-release@${unique()}.e2e.test`;
    // What the release before this one sends: no "locale" in the insert.
    await db().$executeRaw`
      INSERT INTO "users" ("id", "did", "email", "updatedAt")
      VALUES (gen_random_uuid(), ${`did:key:${unique()}`}, ${email}, now())`;
    expect(await languageOf(email)).toBeNull();

    await expect(db().$executeRaw`UPDATE "users" SET "locale" = 'xx' WHERE "email" = ${email}`).rejects.toThrow(
      /users_locale_check/,
    );
    await db().$executeRaw`UPDATE "users" SET "locale" = 'ru' WHERE "email" = ${email}`;
    expect(await languageOf(email)).toBe('ru');
  });
});
