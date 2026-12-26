import { ownClientLogo, safeExternalHref, safeRedirectUrl } from '../frontend/lib/safeUrl';

/**
 * The sign-in UI's only ways to turn a handed-over URL into a navigation or
 * a link (frontend/lib/safeUrl.ts). The frontend has no test runner of its
 * own, and the helper has no imports, so it is held here.
 */
describe('the sign-in UI never navigates to or links a script, data or file URI', () => {
  const REFUSED = [
    'javascript:alert(document.domain)//',
    'JavaScript:alert(1)',
    '\tjavascript:alert(1)',
    ' javascript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'blob:https://auth.example/1',
    'ftp://example.com/cb',
    'cursor://callback',
    '//evil.example/cb',
    '/relative',
    'evil.example/cb',
    'https://user:pw@evil.example/cb',
    '',
    null,
    undefined,
    42,
  ];

  it.each(REFUSED)('refuses %p as a redirect back to a client', (value) => {
    expect(safeRedirectUrl(value)).toBeNull();
  });

  it.each([...REFUSED, 'http://127.0.0.1:8080/logo.png', 'http://example.com/logo.png'])(
    'refuses %p as a logo, policy or terms link',
    (value) => {
      expect(safeExternalHref(value)).toBeNull();
    },
  );

  it('refuses plain http to anything but a loopback address', () => {
    expect(safeRedirectUrl('http://example.com/cb')).toBeNull();
    expect(safeRedirectUrl('http://127.0.0.1.evil.example/cb')).toBeNull();
  });

  it('follows https and loopback redirects, query intact', () => {
    expect(safeRedirectUrl('https://app.example/cb?code=abc&state=xyz')).toBe(
      'https://app.example/cb?code=abc&state=xyz',
    );
    expect(safeRedirectUrl('http://127.0.0.1:53124/callback?code=abc')).toBe(
      'http://127.0.0.1:53124/callback?code=abc',
    );
    expect(safeRedirectUrl('http://localhost:3000/cb')).toBe('http://localhost:3000/cb');
    expect(safeRedirectUrl('http://[::1]:9/cb')).toBe('http://[::1]:9/cb');
  });

  it('links an https logo, policy or terms page', () => {
    expect(safeExternalHref('https://app.example/privacy')).toBe('https://app.example/privacy');
  });

  it('loads a logo only for one of the deployment’s own applications, never one a self-registered client chose', () => {
    const logoUrl = 'https://cdn.example/logo.png';
    expect(ownClientLogo({ clientId: 'inite-billing', firstParty: true, logoUrl })).toBe(logoUrl);
    expect(ownClientLogo({ clientId: 'partner-app', firstParty: false, logoUrl })).toBeNull();
    expect(ownClientLogo({ clientId: 'partner-app', logoUrl })).toBeNull();
    // Whatever the row says: a client that registered itself is nobody's own.
    expect(ownClientLogo({ clientId: 'https://app.example/client.json', firstParty: true, logoUrl })).toBeNull();
    expect(ownClientLogo({ clientId: 'dcr_0123', firstParty: true, logoUrl })).toBeNull();
    expect(ownClientLogo({ clientId: 'inite-billing', firstParty: true, logoUrl: 'javascript:alert(1)' })).toBeNull();
    expect(ownClientLogo({ clientId: 'inite-billing', firstParty: true, logoUrl: null })).toBeNull();
  });
});
