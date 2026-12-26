const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/**
 * Does every redirect URI of the client lead to this device (RFC 8252 §7.3)?
 * Then nothing but the person's own machine receives the code, and any
 * program on it can present this client's id: the consent screen says so.
 */
export function onlyLoopbackRedirects(uris: readonly string[] | null | undefined): boolean {
  const list = uris ?? [];
  return (
    list.length > 0 &&
    list.every((uri) => {
      try {
        return LOOPBACK_HOSTS.has(new URL(uri).hostname);
      } catch {
        return false;
      }
    })
  );
}

/** The distinct hosts a client's redirect URIs lead to, for the consent screen. */
export function redirectHostsOf(uris: readonly string[] | null | undefined): string[] {
  const hosts = new Set<string>();
  for (const uri of uris ?? []) {
    try {
      hosts.add(new URL(uri).host);
    } catch {
      // A custom scheme or a malformed entry: shown as it is, never hidden.
      hosts.add(uri);
    }
  }
  return [...hosts].slice(0, 5);
}
