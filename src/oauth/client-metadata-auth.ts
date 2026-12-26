import type { Prisma } from '@prisma/client';
import { BlockedFetch, checkUrl } from '../common/safe-fetch-address';
import { MetadataDocumentError } from './contracts/metadata-document.error';

/**
 * How a Client ID Metadata Document says its client authenticates at the
 * token endpoint (draft-ietf-oauth-client-id-metadata-document §4.1, §5).
 *
 *   - `token_endpoint_auth_methods_supported` is read first; the singular
 *     `token_endpoint_auth_method` only when the plural is absent. With
 *     neither, the method is `none`: the RFC 7591 default
 *     (`client_secret_basic`) is never applied.
 *   - A method built on a shared secret, in either property, refuses the
 *     document: a public document cannot carry a secret.
 *   - This server takes `private_key_jwt` and `none`. A document that
 *     declares `private_key_jwt` makes a client that must authenticate with
 *     it, also when it declares `none` beside it; a document that declares
 *     neither is refused.
 *   - `jwks` and `jwks_uri` never come together, and neither may hold private
 *     key material. A `private_key_jwt` client carries exactly one of them.
 */

export const DOCUMENT_AUTH_METHODS = ['private_key_jwt', 'none'] as const;
export type DocumentAuthMethod = (typeof DOCUMENT_AUTH_METHODS)[number];

export interface DocumentAuth {
  method: DocumentAuthMethod;
  /** The inline JWK Set of a `private_key_jwt` client, or null. */
  jwks: Prisma.JsonObject | null;
  /** The `jwks_uri` of a `private_key_jwt` client, or null. */
  jwksUri: string | null;
}

export interface AuthMetadata {
  token_endpoint_auth_method?: unknown;
  token_endpoint_auth_methods_supported?: unknown;
  jwks?: unknown;
  jwks_uri?: unknown;
  client_secret?: unknown;
  client_secret_expires_at?: unknown;
}

const MAX_JWKS_KEYS = 20;
const MAX_URI_LENGTH = 2048;
/** RFC 7518 §6: the members of a JWK that are private, and the symmetric key. */
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];
/** client_secret_basic, client_secret_post, client_secret_jwt and any later one of the family. */
const usesSharedSecret = (method: string): boolean => method.startsWith('client_secret');

const invalid = (message: string): MetadataDocumentError => new MetadataDocumentError(message);

/** The methods the document declares: the plural when present, else the singular, else `none`. */
function declaredMethods(doc: AuthMetadata): string[] {
  const { token_endpoint_auth_method: one, token_endpoint_auth_methods_supported: many } = doc;
  if (one !== undefined && typeof one !== 'string') {
    throw invalid('token_endpoint_auth_method must be a string');
  }
  if (many === undefined) return [one ?? 'none'];
  if (!Array.isArray(many) || !many.every((m): m is string => typeof m === 'string')) {
    throw invalid('token_endpoint_auth_methods_supported must be a list of method names');
  }
  // OpenID RP Metadata Choices §2: the singular is one of the plural.
  if (one !== undefined && !many.includes(one)) {
    throw invalid(
      'token_endpoint_auth_method must be one of token_endpoint_auth_methods_supported',
    );
  }
  return one === undefined ? many : [...many, one];
}

function chosenMethod(doc: AuthMetadata): DocumentAuthMethod {
  // §4.1: there is no way to share a secret through a public document.
  if (doc.client_secret !== undefined || doc.client_secret_expires_at !== undefined) {
    throw invalid('a metadata document must not carry client_secret');
  }
  const declared = declaredMethods(doc);
  if (declared.some(usesSharedSecret)) {
    throw invalid('a metadata document must not declare a method based on a shared secret');
  }
  const method = DOCUMENT_AUTH_METHODS.find((m) => declared.includes(m));
  if (!method) {
    throw invalid(
      'none of the declared token endpoint authentication methods is supported here (private_key_jwt, none)',
    );
  }
  return method;
}

/** A JWK Set of public keys only. */
function publicJwks(raw: unknown): Prisma.JsonObject {
  const keys = (raw as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_JWKS_KEYS) {
    throw invalid(`jwks must be a JWK Set of 1-${MAX_JWKS_KEYS} keys`);
  }
  for (const key of keys as unknown[]) {
    if (!key || typeof key !== 'object' || Array.isArray(key)) {
      throw invalid('jwks must be a JWK Set of key objects');
    }
    const jwk = key as Record<string, unknown>;
    if (jwk.kty === 'oct' || PRIVATE_MEMBERS.some((member) => jwk[member] !== undefined)) {
      throw invalid('jwks must hold public keys only');
    }
  }
  return raw as Prisma.JsonObject;
}

/**
 * A `jwks_uri` this server would fetch: https on port 443, no credentials, no
 * fragment, not a literal private address or an internal name. What the name
 * resolves to is checked when it is fetched (client-jwks.service.ts).
 */
function fetchableJwksUri(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > MAX_URI_LENGTH) {
    throw invalid('jwks_uri must be an https URL');
  }
  try {
    if (checkUrl(raw, { requireHttps: true, ports: [443] }).hash) throw new Error('fragment');
  } catch (err) {
    throw invalid(
      `jwks_uri is not accepted${err instanceof BlockedFetch ? `: ${err.message}` : ''}`,
    );
  }
  return raw;
}

/** How the client of this document authenticates. Throws MetadataDocumentError with the reason. */
export function authOf(doc: AuthMetadata): DocumentAuth {
  const method = chosenMethod(doc);
  if (doc.jwks !== undefined && doc.jwks_uri !== undefined) {
    throw invalid('jwks and jwks_uri must not both be present');
  }
  // Checked whatever the method is: a document never publishes a private key.
  const jwks = doc.jwks === undefined ? null : publicJwks(doc.jwks);
  const jwksUri = doc.jwks_uri === undefined ? null : fetchableJwksUri(doc.jwks_uri);
  // A public client is given no keys: nothing of its is fetched or verified.
  if (method === 'none') return { method, jwks: null, jwksUri: null };
  if (!jwks && !jwksUri) throw invalid('a private_key_jwt client must publish jwks or jwks_uri');
  return { method, jwks, jwksUri };
}
