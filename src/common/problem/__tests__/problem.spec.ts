import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { IsEmail, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  errorShapeOf,
  plainErrorBody,
  problemCodeOf,
  problemDocument,
  problemTypeBase,
} from '../problem';
import { PROBLEM_CODES, PROBLEM_CODE_NAMES, problemCodeForStatus } from '../problem-codes';
import { refusal, refusalMark } from '../refusal';
import { REFUSAL_REASONS } from '../refusal-reasons';
import { ProblemValidationPipe } from '../validation';

// The `type` of a problem starts with FRONTEND_URL (problem.ts). These
// expectations state the default, so a value set where the suite runs (the
// dev container sets one) is put aside for this file.
const ambientFrontendUrl = process.env.FRONTEND_URL;
beforeAll(() => {
  delete process.env.FRONTEND_URL;
});
afterAll(() => {
  if (ambientFrontendUrl !== undefined) process.env.FRONTEND_URL = ambientFrontendUrl;
});

describe('problem documents (RFC 9457)', () => {
  it('keeps every member the body had and adds type, title, status, detail and code', () => {
    const { status, body } = problemDocument(new UnauthorizedException('Authentication required'));
    expect(status).toBe(401);
    expect(body).toEqual({
      statusCode: 401,
      message: 'Authentication required',
      error: 'Unauthorized',
      type: 'http://localhost:3000/docs/problems#unauthenticated',
      title: 'Authentication required',
      status: 401,
      detail: 'Authentication required',
      code: 'unauthenticated',
    });
  });

  it('a code the body always carried stays the code; type and title are those of its status', () => {
    const { body } = problemDocument(
      new HttpException({ statusCode: 404, code: 'org_not_found', message: 'No organization' }, 404),
    );
    expect(body).toMatchObject({
      code: 'org_not_found',
      type: 'http://localhost:3000/docs/problems#not_found',
      title: PROBLEM_CODES.not_found.summary,
    });
  });

  it('names the request in `instance` when its id is a UUID, and only then', () => {
    const id = '3F2B8C1E-7a44-4d0b-9a57-0c1f6f0c2a11';
    expect(problemDocument(new UnauthorizedException(), id).body.instance).toBe(`urn:uuid:${id.toLowerCase()}`);
    expect(problemDocument(new UnauthorizedException(), 'trace-from-a-proxy').body).not.toHaveProperty('instance');
  });

  it('a 5xx thrown on purpose keeps its old members and says nothing of its own in detail', () => {
    const { body } = problemDocument(new ServiceUnavailableException('redis://10.0.0.5 refused'));
    expect(body).toMatchObject({ message: 'redis://10.0.0.5 refused', code: 'unavailable', title: 'Unavailable' });
    expect(body.detail).toBe('Unavailable. Nothing on your side needs to change; try again later.');
  });

  it('the Turnstile refusal is challenge_failed, and its `error` member is untouched', () => {
    const { body } = problemDocument(new ForbiddenException({ statusCode: 403, error: 'challenge_failed', message: 'x' }));
    expect(body).toMatchObject({ error: 'challenge_failed', code: 'challenge_failed', status: 403 });
  });

  it('takes the code the throw site named, and never puts the internal reason in the body', () => {
    const unknown = refusal(new UnauthorizedException('Invalid credentials'), 'bad_credentials', 'unknown_account');
    const wrong = refusal(new UnauthorizedException('Invalid credentials'), 'bad_credentials');
    expect(problemDocument(unknown)).toEqual(problemDocument(wrong));
    expect(problemDocument(unknown).body.code).toBe('bad_credentials');
    expect(JSON.stringify(problemDocument(unknown))).not.toContain('unknown_account');
    expect(refusalMark(unknown)).toEqual({ code: 'bad_credentials', reason: 'unknown_account' });
    // The exception itself is what it was: same class, same body.
    expect(unknown).toBeInstanceOf(UnauthorizedException);
    expect(unknown.getResponse()).toEqual(new UnauthorizedException('Invalid credentials').getResponse());
  });

  it('reads a code a handler already put in `error`, and leaves that member as it was', () => {
    const exception = new HttpException(
      { message: 'Registration is busy right now. Try again later.', error: 'signup_rate_limited', statusCode: 429 },
      429,
    );
    const { body } = problemDocument(exception);
    expect(body).toMatchObject({ error: 'signup_rate_limited', code: 'signup_limited', status: 429 });
  });

  it('an unexpected error is the generic 500 and says nothing of what went wrong', () => {
    const { status, body } = problemDocument(new Error('connect ECONNREFUSED 10.0.0.5:5432'));
    expect(status).toBe(500);
    expect(body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
      type: 'http://localhost:3000/docs/problems#internal',
      title: 'Internal error',
      status: 500,
      detail: 'Internal error. Nothing on your side needs to change; try again later.',
      code: 'internal',
    });
  });

  it('an error a middleware raised with its own status keeps that status', () => {
    const tooLarge = Object.assign(new Error('request entity too large'), { statusCode: 413 });
    expect(plainErrorBody(tooLarge)).toEqual({
      status: 413,
      body: { statusCode: 413, message: 'request entity too large' },
    });
    expect(problemCodeOf(tooLarge)).toBe('payload_too_large');
  });

  it('every status this catalogue lists maps back to a code of that status', () => {
    for (const code of PROBLEM_CODE_NAMES) {
      const generic = problemCodeForStatus(PROBLEM_CODES[code].status);
      expect(PROBLEM_CODES[generic as keyof typeof PROBLEM_CODES].status).toBe(PROBLEM_CODES[code].status);
    }
    expect(problemCodeForStatus(418)).toBe('http_418');
    expect(problemCodeForStatus(507)).toBe('internal');
  });

  it('every problem code is also a refusal reason, and a reason is a short code', () => {
    for (const code of PROBLEM_CODE_NAMES) expect(REFUSAL_REASONS).toContain(code);
    for (const reason of REFUSAL_REASONS) expect(reason).toMatch(/^[a-z][a-z0-9_]{1,47}$/);
    expect(new Set(REFUSAL_REASONS).size).toBe(REFUSAL_REASONS.length);
  });
});

describe('the documentation `type` points at', () => {
  const root = join(__dirname, '..', '..', '..', '..');

  it('the integration guide lists every code of the catalogue with its status', () => {
    const guide = readFileSync(join(root, 'INTEGRATION-GUIDE.md'), 'utf8');
    for (const code of PROBLEM_CODE_NAMES) {
      expect(guide).toContain(`| \`${code}\` | ${PROBLEM_CODES[code].status} | ${PROBLEM_CODES[code].summary} |`);
    }
  });

  it('the problems page has an anchor for every code, so every `type` resolves', () => {
    const page = readFileSync(join(root, 'frontend', 'app', 'docs', 'problems', 'page.mdx'), 'utf8');
    for (const code of PROBLEM_CODE_NAMES) {
      expect(page).toContain(`<h3 id="${code}">`);
      expect(page).toContain(`**${PROBLEM_CODES[code].summary}** · usual status ${PROBLEM_CODES[code].status}.`);
    }
    expect(problemTypeBase()).toMatch(/\/docs\/problems#$/);
  });
});

describe('which routes answer in which format', () => {
  it.each([
    '/v1/oauth/token',
    '/v1/oauth/authorize?client_id=x',
    '/v1/oauth/device_authorization',
    '/v1/oauth/device',
    '/v1/oauth/introspect',
    '/v1/oauth/revoke',
    '/v1/oauth/register',
    '/v1/oauth/par',
    '/v1/oauth/userinfo',
    '/v1/oauth/device/approve',
    '/v1/oauth/consent/decision',
    '/v1/oauth/no-such-route',
    '/scim/v2/Users/abc',
    '/.well-known/openid-configuration',
  ])('%s keeps its protocol error body', (url) => {
    expect(errorShapeOf(url)).toBe('protocol');
  });

  it.each([
    '/v1/auth/password/login',
    '/v1/auth/otp/verify',
    '/v1/auth/oauth/google/callback',
    '/v1/admin/users',
    '/nothing-here',
    undefined,
  ])('%s answers a problem document', (url) => {
    expect(errorShapeOf(url)).toBe('problem');
  });
});

class Inner {
  @IsString()
  clientId!: string;
}

class Body {
  @IsEmail()
  email!: string;

  @IsString()
  password!: string;

  @ValidateNested()
  @Type(() => Inner)
  oauthParams?: Inner;
}

describe('validation failures', () => {
  const pipe = new ProblemValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const refuse = async (value: unknown): Promise<unknown> =>
    pipe.transform(value, { type: 'body', metatype: Body }).then(
      () => null,
      (error: unknown) => error,
    );

  it('answers what the stock pipe answers, as validation_failed, naming the fields and no value', async () => {
    const typed = 'not-an-address-7f3a';
    const error = await refuse({ email: typed, oauthParams: { clientId: 7 }, surprise: 'x' });
    expect(error).toBeInstanceOf(BadRequestException);
    const { status, body } = problemDocument(error);
    expect(status).toBe(400);
    expect(body).toMatchObject({ statusCode: 400, error: 'Bad Request', code: 'validation_failed' });
    expect(Array.isArray(body.message)).toBe(true);
    expect(body.errors).toEqual([
      { field: 'surprise' },
      { field: 'email' },
      { field: 'password' },
      { field: 'oauthParams.clientId' },
    ]);
    expect(body.detail).toBe('Validation failed for: surprise, email, password, oauthParams.clientId');
    expect(JSON.stringify([body.errors, body.detail])).not.toContain(typed);
  });

  it('a refusal that is not a validation failure lists no fields', () => {
    expect(problemDocument(new ForbiddenException()).body.errors).toBeUndefined();
  });
});
