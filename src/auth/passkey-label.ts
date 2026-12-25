/**
 * What a passkey is called in the account's list when nobody named it: the
 * browser and system it was created with ("Safari on iOS"). A person tells
 * their passkeys apart by where they made them; the credential itself carries
 * nothing readable.
 */
const PLATFORMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/iPhone|iPad|iPod/i, 'iOS'],
  [/Android/i, 'Android'],
  [/CrOS/i, 'ChromeOS'],
  [/Macintosh|Mac OS/i, 'macOS'],
  [/Windows/i, 'Windows'],
  [/Linux/i, 'Linux'],
];

// Order matters: Edge and Opera also say "Chrome", Chrome also says "Safari".
const BROWSERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];

const first = (table: ReadonlyArray<readonly [RegExp, string]>, ua: string): string | null =>
  table.find(([pattern]) => pattern.test(ua))?.[1] ?? null;

export function passkeyLabel(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const ua = userAgent.slice(0, 512);
  const platform = first(PLATFORMS, ua);
  const browser = first(BROWSERS, ua);
  if (browser && platform) return `${browser} on ${platform}`;
  return browser ?? platform;
}
