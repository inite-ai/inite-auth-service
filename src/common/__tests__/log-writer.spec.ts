import { Logger } from '@nestjs/common';
import { AppLogger } from '../app-logger';
import { identifierHash, redactFields, redactText } from '../log-redact';
import { createLogger } from '../logger.service';
import { requestContext, traceIdOf } from '../request-context';

// Obvious dummies: none of these is a real credential or a real person.
const EMAIL = 'Jane.Doe@example.com';
const SESSION = 'sess-0123456789abcdefghij';
const JWT_LIKE = `eyJhbGciOiJub25lIn0.${'a'.repeat(24)}.${'b'.repeat(24)}`;
const SECRETS = {
  cookie: 'cookie-value-AAAA',
  authorization: 'authorization-value-BBBB',
  token: 'token-value-CCCC',
  access_token: 'access-token-value-DDDD',
  refreshToken: 'refresh-token-value-EEEE',
  code: 'code-value-FFFF',
  secret: 'secret-value-GGGG',
  clientSecret: 'client-secret-value-HHHH',
  password: 'password-value-IIII',
};
const sensitive = () => ({
  ...SECRETS,
  email: EMAIL,
  userEmail: EMAIL,
  sessionId: SESSION,
  sid: SESSION,
});
const FORBIDDEN = [...Object.values(SECRETS), EMAIL, EMAIL.toLowerCase(), SESSION];

/** Run `fn` as the production process would and return what reached stdout. */
function captureProduction(fn: () => void): string {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  let out = '';
  const spy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown): boolean => {
    out += String(chunk);
    return true;
  });
  try {
    fn();
  } finally {
    spy.mockRestore();
    process.env.NODE_ENV = previous;
  }
  return out;
}

type Line = Record<string, unknown>;
const linesOf = (out: string): Line[] =>
  out
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Line);
/** The n-th line, which must exist. */
const at = (lines: Line[], n: number): Line => {
  const line = lines[n];
  if (!line) throw new Error(`no line ${n}`);
  return line;
};

describe('log redaction by key name', () => {
  // AGENTS.md ground rule 4: no secret and no personal data in a log line.
  it('writes none of the forbidden values, at any depth', () => {
    const fixture = {
      ...sensitive(),
      nested: {
        ...sensitive(),
        deeper: { ...sensitive(), list: [sensitive(), { inner: sensitive() }] },
      },
    };
    const out = captureProduction(() => createLogger('Fixture').log('fixture', fixture));
    expect(linesOf(out)).toHaveLength(1);
    for (const value of FORBIDDEN) expect(out).not.toContain(value);
  });

  it('hashes an e-mail address the same way every time, whatever its case', () => {
    const first = redactFields({ email: EMAIL }, 'info');
    const second = redactFields({ nested: { ownerEmail: ` ${EMAIL.toUpperCase()} ` } }, 'error');
    expect(first).toEqual({ emailHash: identifierHash(EMAIL.toLowerCase()) });
    expect(second).toEqual({ nested: { ownerEmailHash: first.emailHash } });
    expect(first.emailHash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('hashes a session id and keeps a count or a flag under a sensitive name', () => {
    expect(
      redactFields({ sessionId: SESSION, sid: SESSION, hasCookie: true, tokensRevoked: 3 }, 'info'),
    ).toEqual({
      sessionIdHash: identifierHash(SESSION),
      sidHash: identifierHash(SESSION),
      hasCookie: true,
      tokensRevoked: 3,
    });
  });

  it('reduces an IP address to its network below warn, and keeps it from warn up', () => {
    expect(redactFields({ ip: '203.0.113.77', clientIp: '2001:db8:1:2:3:4:5:6' }, 'info')).toEqual({
      ip: '203.0.113.0/24',
      clientIp: '2001:db8:1:2::/64',
    });
    expect(redactFields({ ip: '203.0.113.77' }, 'debug')).toEqual({ ip: '203.0.113.0/24' });
    expect(redactFields({ ip: '203.0.113.77' }, 'warn')).toEqual({ ip: '203.0.113.77' });
  });

  it('keeps the path of a URL and not its query string', () => {
    expect(
      redactFields(
        { path: '/v1/x?access_token=abcdef', redirectUri: 'https://rp.example/cb?code=zzz' },
        'error',
      ),
    ).toEqual({
      path: '/v1/x',
      redirectUri: 'https://rp.example/cb',
    });
  });

  it('is bounded in depth and survives a cycle', () => {
    const cycle: Record<string, unknown> = { name: 'a' };
    cycle.self = cycle;
    expect(JSON.stringify(redactFields(cycle, 'info'))).toContain('[truncated]');
  });
});

describe('log text scrubbing', () => {
  it('replaces an e-mail address in a message by its hash form', () => {
    const text = redactText(`sign-in refused for ${EMAIL}`);
    expect(text).toBe(`sign-in refused for email:${identifierHash(EMAIL.toLowerCase())}`);
  });

  it('redacts a bearer value, a signed token and a credential in a query string', () => {
    const opaque = 'opaque-value-0123456789';
    const text = redactText(
      `Authorization: Bearer ${opaque}; jwt ${JWT_LIKE}; GET /cb?code=${opaque}&x=1`,
    );
    expect(text).not.toContain(opaque);
    expect(text).not.toContain(JWT_LIKE);
    expect(text).toBe(
      'Authorization: Bearer [redacted]; jwt [redacted]; GET /cb?code=[redacted]&x=1',
    );
  });
});

describe('the production log line', () => {
  it('is one JSON object with stream, ts, level, context and msg', () => {
    const line = at(
      linesOf(captureProduction(() => createLogger('Shape').warn('careful', { clientId: 'c1' }))),
      0,
    );
    expect(line).toMatchObject({
      stream: 'app',
      level: 'warn',
      context: 'Shape',
      msg: 'careful',
      clientId: 'c1',
    });
    expect(new Date(line.ts as string).toISOString()).toBe(line.ts);
  });

  it('carries the request id and the trace id inside a request, and neither outside', () => {
    const traceId = '0af7651916cd43dd8448eb211c80319c';
    const out = captureProduction(() => {
      requestContext.run({ requestId: 'req-42', traceId }, () => createLogger('Ctx').log('inside'));
      createLogger('Ctx').log('outside');
    });
    const [inside, outside] = linesOf(out);
    expect(inside).toMatchObject({ msg: 'inside', requestId: 'req-42', traceId });
    expect(outside).not.toHaveProperty('requestId');
    expect(outside).not.toHaveProperty('traceId');
  });

  it('keeps a multi-line stack inside one line', () => {
    const error = new Error(`boom for ${EMAIL}`);
    const out = captureProduction(() => createLogger('Stack').error('failed', error.stack));
    expect(out.trimEnd().split('\n')).toHaveLength(1);
    const line = at(linesOf(out), 0);
    expect(line.stack).toContain('\n    at ');
    expect(out).not.toContain(EMAIL);
  });

  it('writes a field named like a record key beside it, not over it', () => {
    const [line] = linesOf(
      captureProduction(() => createLogger('Clash').log('real', { msg: 'other', level: 'x' })),
    );
    expect(line).toMatchObject({
      msg: 'real',
      level: 'info',
      field_msg: 'other',
      field_level: 'x',
    });
  });

  it("gives Nest's Logger the same shape as createLogger", () => {
    const out = captureProduction(() => {
      Logger.overrideLogger(new AppLogger());
      const logger = new Logger('NestSide');
      logger.log(`mail queued for ${EMAIL}`);
      logger.warn('odd', { sessionId: SESSION, attempt: 2 });
      logger.error('failed', new Error('nested\ncause').stack);
      logger.error(new Error('thrown'));
      Logger.error('no context');
      logger.debug({ token: SECRETS.token, kept: 'yes' });
      createLogger('OwnSide').log('same shape');
    });
    // This file's module registry only: Nest's logger is off for what follows.
    Logger.overrideLogger(false);
    expect(out.endsWith('\n')).toBe(true);
    const lines = linesOf(out);
    expect(lines).toHaveLength(7);
    for (const line of lines)
      expect(line).toMatchObject({
        stream: 'app',
        ts: expect.any(String),
        msg: expect.any(String),
      });
    expect(lines.map((l) => l.level)).toEqual([
      'info',
      'warn',
      'error',
      'error',
      'error',
      'debug',
      'info',
    ]);
    expect(lines.map((l) => l.context)).toEqual([
      'NestSide',
      'NestSide',
      'NestSide',
      'NestSide',
      undefined,
      'NestSide',
      'OwnSide',
    ]);
    expect(lines[1]).toMatchObject({ sessionIdHash: identifierHash(SESSION), attempt: 2 });
    expect(at(lines, 2).stack).toContain('nested\ncause');
    expect(lines[3]).toMatchObject({
      msg: 'thrown',
      stack: expect.stringContaining('Error: thrown'),
    });
    expect(lines[5]).toMatchObject({ token: '[redacted]', kept: 'yes' });
    for (const value of FORBIDDEN) expect(out).not.toContain(value);
  });

  it('stays readable, and redacted, outside production', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    createLogger('Dev').log(`hello ${EMAIL}`, { email: EMAIL });
    const printed = JSON.stringify(log.mock.calls);
    log.mockRestore();
    expect(printed).toContain('[Dev] hello email:');
    expect(printed).not.toContain(EMAIL);
  });
});

describe('traceIdOf', () => {
  it('reads the trace id of a well-formed traceparent only', () => {
    expect(traceIdOf('00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01')).toBe(
      '0af7651916cd43dd8448eb211c80319c',
    );
    for (const bad of [
      undefined,
      ['00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'],
      '00-00000000000000000000000000000000-b7ad6b7169203331-01',
      '00-0af7651916cd43dd8448eb211c80319c-0000000000000000-01',
      'ff-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
      '00-0AF7651916CD43DD8448EB211C80319C-b7ad6b7169203331-01',
      '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331',
      'garbage',
    ]) {
      expect(traceIdOf(bad)).toBeUndefined();
    }
  });
});
