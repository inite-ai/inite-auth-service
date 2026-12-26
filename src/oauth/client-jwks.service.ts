import { Inject, Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { OAuthClient } from '@prisma/client';
import * as jose from 'jose';
import { BlockedFetch, checkUrl, safeFetch, SafeFetchOptions } from '../common/safe-fetch';
import { SettingsService } from '../common/settings/settings.service';
import { hostRefusal } from './client-metadata-hosts';
import { metadataDocumentPolicy } from './client-metadata-policy';

/** Extra safeFetch options for the remote key fetch (tests inject a resolver). */
export const CLIENT_JWKS_FETCH_OPTIONS = Symbol('CLIENT_JWKS_FETCH_OPTIONS');

/**
 * Resolves the verification key set for a client, from either an inline RFC
 * 7517 JWK Set (`jwks`) or a remote `jwks_uri`. Shared by private_key_jwt
 * client authentication (RFC 7523) and signed request objects (JAR, RFC 9101).
 *
 * SSRF hardening: a `jwks_uri` is a URL the client chose (DCR lets anyone
 * register one), so it is fetched only through `safeFetch`: https, ports
 * 80/443, no address that is not public (checked at connect time, so a name
 * resolving to 127.0.0.1 or 169.254.169.254 is refused), no redirects (jose's
 * own fetch never followed them either), 3 s for the whole fetch, 64 KiB of
 * JSON at most. jose's remote key set caches keys, cools down between
 * refetches and re-fetches on a kid miss; one set is kept per URI so that
 * caching actually holds across requests.
 *
 * The `jwks_uri` of a client made from a Client ID Metadata Document
 * (client-metadata-document.ts) is fetched the way its document is: port 443
 * only, through the relay when one is set, and only from a host the
 * client-host lists accept at the moment of the fetch.
 */
@Injectable()
export class ClientJwksService {
  private static readonly REMOTE_TIMEOUT_MS = 3000;
  private static readonly MAX_JWKS_BYTES = 64 * 1024;
  private static readonly MAX_CACHED_SETS = 500;

  private readonly remoteSets = new Map<string, jose.JWTVerifyGetKey>();
  private readonly documents: ReturnType<typeof metadataDocumentPolicy>;

  constructor(
    @Optional()
    @Inject(CLIENT_JWKS_FETCH_OPTIONS)
    private readonly fetchOptions: Partial<SafeFetchOptions> = {},
    // Optional: unit fixtures build the service without settings; a document
    // client's keys are then fetched as the registry defaults say.
    @Optional() settings?: SettingsService,
  ) {
    this.documents = metadataDocumentPolicy(settings);
  }

  resolveKeySet(client: OAuthClient): jose.JWTVerifyGetKey {
    if (client.jwks && typeof client.jwks === 'object') {
      return jose.createLocalJWKSet(client.jwks as unknown as jose.JSONWebKeySet);
    }
    if (client.jwksUri) return this.remoteSet(client.jwksUri, client.metadataDocument === true);
    throw new UnauthorizedException('client has no registered keys');
  }

  /** What a fetch for a document client adds to the rules: 443 only, and the relay. Read per fetch. */
  private documentRules(): Partial<SafeFetchOptions> {
    return { ports: [443], proxy: this.documents.proxyUrl() || undefined };
  }

  /** `ofDocument`: the client was made from a metadata document, and its key host is held to the lists. */
  private remoteSet(jwksUri: string, ofDocument: boolean): jose.JWTVerifyGetKey {
    const rules = ofDocument ? this.documentRules() : {};
    let url: URL;
    try {
      url = checkUrl(jwksUri, { requireHttps: true, ...rules, ...this.fetchOptions });
      // On every use, before the cache: a host taken off the list is not read again.
      const refused = ofDocument ? hostRefusal(url.hostname, this.documents) : null;
      if (refused) throw new BlockedFetch('address', `${url.hostname} is not an accepted client host`);
    } catch (err) {
      const why = err instanceof BlockedFetch ? err.message : 'invalid URL';
      throw new UnauthorizedException(`client jwks_uri refused (${why})`);
    }
    // One set per URI and kind: the two kinds are fetched under different rules.
    const key = `${ofDocument ? 'document' : 'registered'} ${jwksUri}`;
    const cached = this.remoteSets.get(key);
    if (cached) return cached;
    const set = jose.createRemoteJWKSet(url, {
      timeoutDuration: ClientJwksService.REMOTE_TIMEOUT_MS,
      [jose.customFetch]: (href, init) =>
        this.fetchJwks(href, init, ofDocument ? this.documentRules() : {}),
    });
    if (this.remoteSets.size >= ClientJwksService.MAX_CACHED_SETS) {
      const oldest = this.remoteSets.keys().next().value;
      if (oldest !== undefined) this.remoteSets.delete(oldest);
    }
    this.remoteSets.set(key, set);
    return set;
  }

  /** jose's fetch, through safeFetch. Any refusal surfaces as a jose error. */
  private async fetchJwks(
    href: string,
    init: { headers: Headers; signal: AbortSignal },
    rules: Partial<SafeFetchOptions>,
  ): Promise<Response> {
    const res = await safeFetch(href, {
      requireHttps: true,
      maxRedirects: 0,
      maxBytes: ClientJwksService.MAX_JWKS_BYTES,
      timeoutMs: ClientJwksService.REMOTE_TIMEOUT_MS,
      json: true,
      headers: Object.fromEntries(init.headers.entries()),
      signal: init.signal,
      ...rules,
      ...this.fetchOptions,
    });
    return new Response(new Uint8Array(res.body), { status: res.status });
  }
}
