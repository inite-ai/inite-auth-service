/**
 * A client_id that names a Client ID Metadata Document
 * (draft-ietf-oauth-client-id-metadata-document §3): an https URL with a path,
 * no fragment, no credentials and no dot segments. `href === clientId` holds
 * only for a URL already in normal form, which rules out dot segments and
 * other spellings of the same address.
 */
/**
 * The host a document client publishes itself on, for the consent screen
 * (draft §10.6): the one thing about such a client it did not choose the
 * words of. Null for any other client_id.
 */
export function metadataDocumentHost(clientId: string | null | undefined): string | null {
  return isMetadataDocumentClientId(clientId) ? new URL(clientId as string).host : null;
}

export function isMetadataDocumentClientId(clientId: string | null | undefined): boolean {
  if (typeof clientId !== 'string' || clientId.length > 2048 || !clientId.startsWith('https://')) return false;
  try {
    const url = new URL(clientId);
    return url.pathname !== '/' && !url.hash && !url.username && !url.password && url.href === clientId;
  } catch {
    return false;
  }
}
