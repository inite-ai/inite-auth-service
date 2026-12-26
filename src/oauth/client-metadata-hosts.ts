/**
 * Which hosts may name a Client ID Metadata Document (client-metadata-document.ts).
 *
 * `allowlist` (the default): only a host on CLIENT_ID_METADATA_DOCUMENT_ALLOWED_HOSTS
 * is fetched. `open`: any public https host, as before the list existed.
 * `off`: no URL client_id is accepted. The deny-list wins in every mode.
 */
export const METADATA_DOCUMENT_MODES = ['allowlist', 'open', 'off'] as const;
export type MetadataDocumentMode = (typeof METADATA_DOCUMENT_MODES)[number];

/**
 * The hosts the known MCP clients publish their documents on, each one read
 * and checked when it was added:
 *   claude.ai   https://claude.ai/oauth/mcp-oauth-client-metadata (Claude),
 *               https://claude.ai/oauth/claude-code-client-metadata (Claude Code)
 *   chatgpt.com https://chatgpt.com/oauth/client.json and
 *               https://chatgpt.com/oauth/{callback_id}/client.json (ChatGPT)
 *   vscode.dev  https://vscode.dev/oauth/client-metadata.json (Visual Studio Code)
 */
export const DEFAULT_ALLOWED_HOSTS = ['claude.ai', 'chatgpt.com', 'vscode.dev'] as const;

const normal = (host: string): string => host.trim().toLowerCase().replace(/\.$/, '');

/** Is `host` a denied host or a subdomain of one? */
export function isDeniedHost(host: string, denied: readonly string[]): boolean {
  const name = normal(host);
  return denied.some((entry) => {
    const d = normal(entry).replace(/^\*?\./, '');
    return d.length > 0 && (name === d || name.endsWith(`.${d}`));
  });
}

/**
 * Is `host` on the allow-list? An entry is one exact host name, or `*.suffix`
 * for every subdomain of `suffix` (not `suffix` itself). Nothing else is a
 * pattern: `*`, `*.` and `*.com`-style single labels match no host.
 */
export function isAllowedHost(host: string, allowed: readonly string[]): boolean {
  const name = normal(host);
  if (!name) return false;
  return allowed.some((entry) => {
    const e = normal(entry);
    if (!e.startsWith('*.')) return e === name;
    const suffix = e.slice(2);
    return suffix.includes('.') && !suffix.includes('*') && name.endsWith(`.${suffix}`);
  });
}

/** The switches a host is held to (the settings behind them: client-metadata-policy.ts). */
export interface HostPolicy {
  mode(): MetadataDocumentMode;
  deniedHosts(): string[];
  allowedHosts(): string[];
}

/** Why nothing is fetched from `host` under these switches, or null when it may be. */
export function hostRefusal(
  host: string,
  policy: HostPolicy,
): 'documents_disabled' | 'host_denied' | 'host_not_allowed' | null {
  const mode = policy.mode();
  if (mode === 'off') return 'documents_disabled';
  if (isDeniedHost(host, policy.deniedHosts())) return 'host_denied';
  return mode === 'open' || isAllowedHost(host, policy.allowedHosts()) ? null : 'host_not_allowed';
}

/** The host of a client_id URL, for a security event: never the path or the query. */
export function hostOfClientId(clientId: string): string {
  try {
    return new URL(clientId).hostname.toLowerCase().slice(0, 255);
  } catch {
    return 'invalid';
  }
}
