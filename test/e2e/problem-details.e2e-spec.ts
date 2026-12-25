import { randomBytes } from 'node:crypto';
import { closeDb } from './support/db';
import { FRONTEND } from './support/env';
import { signedInPerson, unique } from './support/flows';
import { Visitor, answer } from './support/http';

afterAll(closeDb);

const password = (): string => `E2e-${randomBytes(18).toString('base64url')}`;
const PROBLEM = 'application/problem+json';

/**
 * Errors of this server's own API are RFC 9457 problem documents that still
 * carry the members they always had; the OAuth endpoints keep the bodies
 * their RFCs define.
 */
describe('errors as problem documents', () => {
  it('a wrong password and an unknown account get one and the same answer', async () => {
    const person = await signedInPerson(new Visitor());
    const wrong = await new Visitor().post('/v1/auth/password/login', {
      json: { email: person.email, password: password() },
    });
    const unknown = await new Visitor().post('/v1/auth/password/login', {
      json: { email: `nobody-${unique()}@e2e.test`, password: password() },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.contentType).toBe(PROBLEM);
    expect(wrong.body).toEqual({
      statusCode: 401,
      message: 'Invalid credentials',
      error: 'Unauthorized',
      type: `${FRONTEND}/docs/problems#bad_credentials`,
      title: 'Invalid credentials',
      status: 401,
      detail: 'Invalid credentials',
      instance: expect.stringMatching(/^urn:uuid:[0-9a-f-]{36}$/),
      code: 'bad_credentials',
    });
    // The same answer but for the id of the request.
    expect(unknown.body.instance).not.toBe(wrong.body.instance);
    expect([unknown.status, unknown.contentType, answer(unknown.body)]).toEqual([
      wrong.status,
      wrong.contentType,
      answer(wrong.body),
    ]);
    expect(wrong.body.instance).toBe(`urn:uuid:${wrong.requestId}`);
  });

  it('sign-up answers the same for a new address and for one that has an account', async () => {
    const person = await signedInPerson(new Visitor());
    const taken = await new Visitor().post('/v1/auth/password/register', {
      json: { email: person.email, password: password() },
    });
    const fresh = await new Visitor().post('/v1/auth/password/register', {
      json: { email: `new-${unique()}@e2e.test`, password: password() },
    });
    expect([taken.status, taken.contentType, taken.body]).toEqual([
      fresh.status,
      fresh.contentType,
      fresh.body,
    ]);
    expect(fresh.status).toBeLessThan(300);
  });

  it('a body that does not validate names the fields at fault and none of their values', async () => {
    const typed = `not-an-address-${unique()}`;
    const res = await new Visitor().post('/v1/auth/password/login', {
      json: { email: typed, extra: 'x' },
    });
    expect(res.status).toBe(400);
    expect(res.contentType).toBe(PROBLEM);
    expect(res.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      type: `${FRONTEND}/docs/problems#validation_failed`,
      status: 400,
      code: 'validation_failed',
    });
    expect(Array.isArray(res.body.message)).toBe(true);
    const fields = (res.body.errors as Array<{ field: string }>).map((e) => e.field).sort();
    expect(fields).toEqual(['email', 'extra', 'password']);
    expect(JSON.stringify([res.body.errors, res.body.detail])).not.toContain(typed);
  });

  it('a route that needs a signed-in person, a refused address and a path nobody serves', async () => {
    const anonymous = await new Visitor().get('/v1/auth/me');
    expect([anonymous.status, anonymous.contentType]).toEqual([401, PROBLEM]);
    expect(anonymous.body).toMatchObject({ statusCode: 401, status: 401, code: 'unauthenticated' });

    const refused = await new Visitor().post('/v1/auth/password/register', {
      json: { email: `${unique()}@mailinator.com`, password: password() },
    });
    expect([refused.status, refused.contentType]).toEqual([400, PROBLEM]);
    expect(refused.body).toMatchObject({
      message: 'Registration is not available for this email address',
      code: 'blocked_domain',
    });

    const nowhere = await new Visitor().get(`/v1/${unique()}`);
    expect([nowhere.status, nowhere.contentType]).toEqual([404, PROBLEM]);
    expect(nowhere.body).toMatchObject({ statusCode: 404, code: 'not_found' });
  });

  it('the token endpoint keeps its RFC 6749 error body and content type', async () => {
    const res = await new Visitor().post('/v1/oauth/token', {
      form: { grant_type: 'client_credentials', client_id: `nobody-${unique()}`, client_secret: 'x' },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.contentType).toBe('application/json');
    expect(typeof res.body.error).toBe('string');
    for (const member of ['type', 'title', 'status', 'detail', 'instance', 'code']) {
      expect(res.body).not.toHaveProperty(member);
    }
  });
});
