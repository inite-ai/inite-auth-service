import type { ConfigService } from '@nestjs/config';
import { queryText } from '../query-text';
import { sessionSecret } from '../session-secret';

const config = (values: Record<string, string | undefined>) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;

describe('sessionSecret', () => {
  it('is SESSION_SECRET when one is set', () => {
    expect(sessionSecret(config({ SESSION_SECRET: 'session-dummy', JWT_SECRET: 'jwt-dummy' }))).toBe(
      'session-dummy',
    );
  });

  it('falls back to JWT_SECRET, also when SESSION_SECRET is empty', () => {
    expect(sessionSecret(config({ JWT_SECRET: 'jwt-dummy' }))).toBe('jwt-dummy');
    expect(sessionSecret(config({ SESSION_SECRET: '', JWT_SECRET: 'jwt-dummy' }))).toBe('jwt-dummy');
  });

  it('is empty when neither is set', () => {
    expect(sessionSecret(config({}))).toBe('');
  });
});

describe('queryText', () => {
  it('trims and cuts to the given length', () => {
    expect(queryText('  abcdef  ', 4)).toBe('abcd');
  });

  it('is undefined for an empty value, a repeated parameter and a non-string', () => {
    expect(queryText('   ', 10)).toBeUndefined();
    expect(queryText(['a', 'b'], 10)).toBeUndefined();
    expect(queryText(undefined, 10)).toBeUndefined();
  });
});
