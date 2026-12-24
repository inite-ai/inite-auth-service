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
