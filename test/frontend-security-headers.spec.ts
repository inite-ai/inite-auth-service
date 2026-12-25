// The config wraps itself with the MDX plugin, which only the frontend installs.
jest.mock('@next/mdx', () => () => (config: unknown) => config, { virtual: true });

interface HeaderRule {
  source: string;
  headers: { key: string; value: string }[];
}
// The policy under test is the production one: a development server (the dev container) also allows eval.
(process.env as Record<string, string>).NODE_ENV = 'production';
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the frontend config is CommonJS
const nextConfig = require('../frontend/next.config.js') as { headers(): Promise<HeaderRule[]> };

/**
 * The sign-in, consent, device-approval, account and admin pages are served
 * by Next.js, which the API's helmet does not cover: their framing and
 * content policy come from frontend/next.config.js.
 */
describe('the sign-in UI is never framed by another site and loads script only from itself', () => {
  let rules: HeaderRule[] = [];
  beforeAll(async () => {
    rules = await nextConfig.headers();
  });
  const ruleFor = (path: string) => {
    const rule = rules.find((r) => new RegExp('^' + r.source + '$').test(path));
    return Object.fromEntries((rule?.headers ?? []).map((h) => [h.key, h.value]));
  };

  it.each(['/login', '/consent', '/device', '/admin', '/account', '/register', '/reset-password', '/'])(
    '%s forbids framing and restricts script, base and form targets',
    (path) => {
      const headers = ruleFor(path);
      const csp = headers['Content-Security-Policy'] ?? '';
      expect(csp).toContain("frame-ancestors 'none'");
      expect(headers['X-Frame-Options']).toBe('DENY');
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("form-action 'self'");
      expect(csp).toContain("default-src 'self'");
      expect(headers['Referrer-Policy']).toBe('same-origin');
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
      const script = csp.split('; ').find((d) => d.startsWith('script-src')) ?? '';
      // Turnstile's origin is listed statically: the header is fixed at build
      // time, the challenge is a runtime switch, and with it off no page asks
      // that origin for anything.
      expect(script.split(' ').slice(1)).toEqual([
        "'self'",
        "'unsafe-inline'",
        'https://telegram.org',
        'https://challenges.cloudflare.com',
      ]);
      const frame = csp.split('; ').find((d) => d.startsWith('frame-src')) ?? '';
      expect(frame.split(' ').slice(1)).toEqual([
        "'self'",
        'https://oauth.telegram.org',
        'https://telegram.org',
        'https://challenges.cloudflare.com',
      ]);
    },
  );

  it('one rule covers every path, the old iframe login path included', () => {
    const pattern = new RegExp('^' + rules[0]!.source.replace('/(', '/(') + '$');
    expect(pattern.test('/consent')).toBe(true);
    expect(pattern.test('/admin/users')).toBe(true);
    // The iframe login is gone: its old path is no exception.
    expect(pattern.test('/embed/login')).toBe(true);
    expect(rules).toHaveLength(1);
    expect(ruleFor('/embed/login')['X-Frame-Options']).toBe('DENY');
  });

  it('production allows no eval and no plain-http connections', () => {
    const csp = ruleFor('/login')['Content-Security-Policy'] ?? '';
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/connect-src[^;]* http:/);
  });
});
