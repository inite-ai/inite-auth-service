/** Reads one configuration value: ConfigService and SettingsService both do. */
type Reader = (key: string) => string | undefined;

const DEFAULT_ORIGIN = 'http://localhost:3000';

/**
 * The host the sign-in pages are served from: the authority of RP_ORIGIN.
 *
 * A wallet is shown, and compares with the site that asked, the host of the
 * page (EIP-4361 `domain`, the TON Connect proof's `domain`). That is not
 * RP_ID: a passkey's RP ID may be a parent domain of the page (`example.com`
 * for pages on `auth.example.com`), and a wallet has no such rule.
 */
export function siteHost(read: Reader): string {
  const origin = read('RP_ORIGIN') || DEFAULT_ORIGIN;
  try {
    return new URL(origin).host;
  } catch {
    return new URL(DEFAULT_ORIGIN).host;
  }
}

/** RP_ORIGIN as written, for the `URI` line of a message. */
export function siteOrigin(read: Reader): string {
  return read('RP_ORIGIN') || DEFAULT_ORIGIN;
}
