import { siteHost, siteOrigin } from '../site-host';

const reader = (values: Record<string, string>) => (key: string) => values[key];

/** The host a wallet is shown: the page's, not the passkey RP ID. */
describe('siteHost', () => {
  it('is the authority of RP_ORIGIN, whatever RP_ID says', () => {
    const read = reader({ RP_ID: 'example.com', RP_ORIGIN: 'https://auth.example.com' });
    expect(siteHost(read)).toBe('auth.example.com');
    expect(siteOrigin(read)).toBe('https://auth.example.com');
  });

  it('keeps a port that is not the default one', () => {
    expect(siteHost(reader({ RP_ORIGIN: 'http://localhost:3000' }))).toBe('localhost:3000');
    expect(siteHost(reader({ RP_ORIGIN: 'https://auth.example.com:443/' }))).toBe(
      'auth.example.com',
    );
  });

  it('falls back to the development origin when unset or unreadable', () => {
    expect(siteHost(reader({}))).toBe('localhost:3000');
    expect(siteHost(reader({ RP_ORIGIN: 'not a url' }))).toBe('localhost:3000');
    expect(siteOrigin(reader({}))).toBe('http://localhost:3000');
  });
});
