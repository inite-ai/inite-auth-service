import { afterSignInPath, rememberReturn } from '../frontend/lib/return-to';

/**
 * Where a sign-in outside an OAuth request ends (frontend/lib/return-to.ts):
 * the page of this site that asked for it, and never anywhere else.
 */
describe('the path a sign-in returns to', () => {
  const store = new Map<string, string>();
  const search = (value: string | null) => ({ get: (name: string) => (name === 'return' ? value : null) });

  beforeEach(() => {
    store.clear();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    };
  });
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    jest.useRealTimers();
  });

  it('is the account page when nothing asked', () => {
    expect(afterSignInPath()).toBe('/account');
  });

  it('is the device page that sent the person to sign in, with its code, once', () => {
    rememberReturn(search('/device?user_code=WDJB-MJHT'));
    expect(afterSignInPath()).toBe('/device?user_code=WDJB-MJHT');
    expect(afterSignInPath()).toBe('/account');
  });

  it.each([
    'https://evil.example/device',
    '//evil.example/device',
    '/device/../admin',
    '/devicex',
    '/login',
    '/admin',
    '/device?user_code=<script>',
    '/account\\@evil.example',
    'javascript:alert(1)',
  ])('never a place this site did not list: %s', (path) => {
    rememberReturn(search(path));
    expect(afterSignInPath()).toBe('/account');
  });

  it('is forgotten after half an hour', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-26T10:00:00Z'));
    rememberReturn(search('/device'));
    jest.setSystemTime(new Date('2026-12-26T10:31:00Z'));
    expect(afterSignInPath()).toBe('/account');
  });

  it('a value somebody put in storage is checked again when read', () => {
    store.set('inite.return', JSON.stringify({ path: 'https://evil.example', at: Date.now() }));
    expect(afterSignInPath()).toBe('/account');
  });
});
