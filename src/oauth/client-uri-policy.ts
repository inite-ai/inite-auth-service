import { BadRequestException } from '@nestjs/common';
import { dcrError } from './oauth-errors';

/**
 * Which URIs a client may hand this server, in one place.
 *
 * A redirect URI is where the browser is sent with a code; a logo, policy or
 * terms URI is rendered on the consent screen. Both are written by whoever
 * registers the client, so neither may be anything a browser would run or
 * read locally (`javascript:`, `data:`, `vbscript:`, `file:`, `blob:`), carry
 * credentials, or (for a redirect) a fragment (RFC 6749 §3.1.2).
 *
 *   redirect: `https:`, or `http:` on a loopback literal (RFC 8252 §7.3)
 *   display:  `https:` only
 *
 * Private-use schemes of native apps (RFC 8252 §7.1) are not admitted: no
 * registration path accepted them before, and the consent screen only ever
 * navigates to the two forms above.
 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);
const MAX_URI_LENGTH = 2048;

function parse(uri: unknown): URL | null {
  if (typeof uri !== 'string' || !uri || uri.length > MAX_URI_LENGTH) return null;
  // A URL parser forgives whitespace and control characters; a registered
  // value is compared as a string later, so refuse them here.
   
  if (/[\u0000-\u0020\u007f]/.test(uri)) return null;
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

/** Why this redirect URI cannot be registered, or null when it can. */
export function redirectUriProblem(uri: unknown): string | null {
  const url = parse(uri);
  if (!url) return 'is not an absolute URI';
  if (url.username || url.password) return 'must not carry credentials';
  if (url.hash || String(uri).includes('#')) return 'must not carry a fragment';
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return null;
  return 'must be https, or http on a loopback address';
}

export function isRegistrableRedirectUri(uri: unknown): boolean {
  return redirectUriProblem(uri) === null;
}

/** A logo, privacy-policy or terms URI the consent screen may render: https only. */
export function isDisplayUri(uri: unknown): boolean {
  const url = parse(uri);
  return !!url && url.protocol === 'https:' && !url.username && !url.password;
}

/** The value if it may be rendered, else null: for rows written before the rule. */
export function displayUriOrNull(uri: unknown): string | null {
  return isDisplayUri(uri) ? (uri as string) : null;
}

/** The host a redirect URI sends the browser to, for the consent screen. */
export function redirectHostOf(uri: string): string | null {
  return parse(uri)?.host ?? null;
}

export interface ClientUriFields {
  redirectUris?: unknown;
  logoUrl?: unknown;
  privacyPolicyUrl?: unknown;
  termsOfServiceUrl?: unknown;
}

const DISPLAY_FIELDS = ['logoUrl', 'privacyPolicyUrl', 'termsOfServiceUrl'] as const;

/**
 * The first violation among a client's URI fields, as `[field, reason]`, or
 * null. Fields left out, null or empty are not checked: an update names only
 * what it changes, and an empty string clears a display field.
 */
export function clientUriViolation(fields: ClientUriFields): [string, string] | null {
  if (fields.redirectUris !== undefined && fields.redirectUris !== null) {
    if (!Array.isArray(fields.redirectUris)) return ['redirectUris', 'must be a list'];
    for (const uri of fields.redirectUris) {
      const problem = redirectUriProblem(uri);
      if (problem) return ['redirectUris', problem];
    }
  }
  for (const field of DISPLAY_FIELDS) {
    const value = fields[field];
    if (value === undefined || value === null || value === '') continue;
    if (!isDisplayUri(value)) return [field, 'must be an https URL'];
  }
  return null;
}

/** The admin API's refusal: a 400 that names the field, never the value. */
export function assertClientUris(fields: ClientUriFields): void {
  const violation = clientUriViolation(fields);
  if (violation) throw new BadRequestException(`${violation[0]} ${violation[1]}`);
}

/** RFC 7591: the same display rule for a dynamic registration, in its error shape. */
export function assertDcrDisplayUris(meta: { logo_uri?: unknown; policy_uri?: unknown; tos_uri?: unknown }): void {
  for (const field of ['logo_uri', 'policy_uri', 'tos_uri'] as const) {
    const value = meta[field];
    if (value === undefined || value === null || value === '') continue;
    if (!isDisplayUri(value)) throw dcrError('invalid_client_metadata', `${field} must be an https URL`);
  }
}
