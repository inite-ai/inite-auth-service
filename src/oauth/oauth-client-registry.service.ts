import { redirectHostsOf } from './redirect-hosts';
import { isSelfRegisteredClientId } from './oauth-scopes.registry';
import { Inject, Injectable, BadRequestException, Optional, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { OAuthClient, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RegisterClientDto } from './dto/register-client.dto';
import { validateDcrClientKeys } from './dcr-jwks.util';
import { dcrSupportedScopes } from './oauth-scopes.registry';
import { dcrError } from './oauth-errors';
import { assertDcrDisplayUris, displayUriOrNull, redirectUriProblem } from './client-uri-policy';
import { ClientMetadataDocuments, type DocumentRow, isMetadataDocumentClientId, unstoredClient } from './client-metadata-document';
import { metadataRefusal } from './client-metadata-refusal';
import type { SafeFetchOptions } from '../common/safe-fetch';
import { SettingsService } from '../common/settings/settings.service';
import { metadataDocumentPolicy } from './client-metadata-policy';
import { emitSecurityEvent } from '../security-events/emit';
import { assertNotSuspended, isSuspended, softwareFingerprint, softwareIdOf, suspendedSameSoftware } from './client-suspension';

/** safeFetch options for client metadata documents (tests inject a resolver). */
export const CLIENT_METADATA_FETCH_OPTIONS = Symbol('CLIENT_METADATA_FETCH_OPTIONS');

/** Input contract for the programmatic registerClient (not public DCR). */
export interface RegisterClientInput {
  clientId: string;
  clientSecret: string;
  name: string;
  redirectUris: string[];
  allowedScopes?: string[];
}

// Grants open RFC 7591 registration may request. Excludes token-exchange and
// device_code (privilege-escalating — operator-provisioned only).
const DCR_ALLOWED_GRANTS = ['authorization_code', 'refresh_token', 'client_credentials'];

/**
 * Grants this server implements but will not hand to a self-registered client,
 * with the reason a caller is told.
 *
 * Kept apart from "grants we do not implement" on purpose. A client asking for
 * something that does not exist can be quietly narrowed; a client asking for
 * something that exists and is deliberately withheld is making a mistake it
 * needs to hear about, because the endpoint it is heading for will refuse it
 * and the two events are far enough apart to be hard to connect.
 *
 * That is not hypothetical. `/.well-known/oauth-authorization-server` lists
 * device_code under `grant_types_supported` — correctly: RFC 8414 describes
 * the server, not any one client. A caller reads that, registers asking for
 * it, gets `201`, and only finds out at `/device_authorization`, which tells
 * it the grant is not allowed for the client this same server issued moments
 * earlier.
 */
const DCR_WITHHELD_GRANTS: Record<string, string> = {
  'urn:ietf:params:oauth:grant-type:device_code':
    'the device grant is provisioned by an operator, not through open registration',
  'urn:ietf:params:oauth:grant-type:token-exchange':
    'token exchange is provisioned by an operator, not through open registration',
};
const DCR_DEFAULT_GRANTS = ['authorization_code', 'refresh_token'];
const DCR_SUPPORTED_SCOPES = dcrSupportedScopes();
const DCR_DEFAULT_SCOPES = ['openid', 'profile', 'email'];
const DCR_MAX_REDIRECT_URIS = 10;

/**
 * Pre-computed bcrypt hash of a static random string. Used as a
 * timing-equaliser target when validateClient finds no client row —
 * we still pay one bcrypt.compare so the no-client path takes the
 * same wall time as the wrong-secret path. Stops timing-channel
 * enumeration of valid client_ids.
 */
const TIMING_DUMMY_HASH = '$2a$10$CwTycUXWue0Thq9StjUM0u..wfBpO5SQEihKK5xrxAGl0F3PaMtsm';

/** RFC 8252 §7.3 — loopback hosts for native/CLI app redirects. */
function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '::1' ||
    hostname === 'localhost'
  );
}

@Injectable()
export class OAuthClientRegistryService {
  private readonly documents: ClientMetadataDocuments;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(CLIENT_METADATA_FETCH_OPTIONS) fetchOptions: Partial<SafeFetchOptions> = {},
    // Optional: unit fixtures build the registry without settings; documents
    // are then accepted as the registry defaults say (the listed hosts only).
    @Optional() settings?: SettingsService,
  ) {
    this.documents = new ClientMetadataDocuments(prisma, metadataDocumentPolicy(settings), { fetchOptions });
  }

  /**
   * An https client_id is its own registration (client-metadata-document.ts):
   * the document is read before the row, so the row says what the document
   * says. Null for a client_id that is not a document URL, and for one whose
   * stored row stands on its own.
   */
  private async readMetadataDocument(clientId: string): Promise<DocumentRow | null> {
    if (!isMetadataDocumentClientId(clientId)) return null;
    try {
      return await this.documents.resolve(clientId);
    } catch (err) {
      throw metadataRefusal(clientId, err);
    }
  }

  /**
   * A document client nobody has approved yet has no row: it is what its
   * document says (client-metadata-row.ts). Not when a row exists and is not
   * active, and not when a secret is presented: such a client has none.
   */
  private async unstoredDocumentClient(clientId: string, document: DocumentRow | null): Promise<OAuthClient | null> {
    if (!document) return null;
    const stored = await this.prisma.oAuthClient.findUnique({ where: { clientId }, select: { id: true } });
    return stored ? null : unstoredClient(clientId, document);
  }

  /**
   * Keep the row of a metadata-document client: called where the first
   * authorization code for it is issued (OAuthService), that is, once a
   * person has approved it. A no-op for every other client and for a row
   * that exists.
   */
  async keepMetadataDocumentClient(clientId: string): Promise<void> {
    if (!isMetadataDocumentClientId(clientId)) return;
    try {
      if (!(await this.documents.persist(clientId))) return;
    } catch (err) {
      throw metadataRefusal(clientId, err);
    }
    emitSecurityEvent({ event: 'client.registered', clientId, via: 'metadata_document' });
  }

  /**
   * Validate OAuth client (no secret required — for authorize endpoint)
   */
  async validateClient(clientId: string): Promise<OAuthClient>;
  /**
   * Validate OAuth client with secret (required — for token endpoint)
   */
  async validateClient(clientId: string, clientSecret: string): Promise<OAuthClient>;
  async validateClient(clientId: string, clientSecret?: string): Promise<OAuthClient> {
    // Also with a secret presented: a document client has none, and the
    // mode and the host lists apply however it is addressed.
    const document = await this.readMetadataDocument(clientId);
    const client = await this.prisma.oAuthClient.findFirst({
      where: { clientId, active: true },
    });

    if (!client) {
      const unstored = clientSecret ? null : await this.unstoredDocumentClient(clientId, document);
      if (unstored) return unstored;
      // Pay one bcrypt round even on the no-client path so an
      // attacker can't distinguish "client unknown" from "wrong
      // secret" via response timing. Use a fixed dummy hash so the
      // CPU cost is constant regardless of input.
      if (clientSecret) {
        await bcrypt.compare(clientSecret, TIMING_DUMMY_HASH);
      }
      throw new UnauthorizedException('Invalid client');
    }
    // The operator's kill switch (client-suspension.ts), on every path that
    // names a client: this method is the one door to a client row.
    assertNotSuspended(client);

    if (clientSecret) {
      const matchesCurrent = await bcrypt.compare(clientSecret, client.clientSecretHash);

      // Grace-period acceptance: during a rotation window, the prior
      // secret is still honoured until previousSecretExpiresAt. Run
      // the compare unconditionally when the column is present so an
      // attacker can't time-distinguish "current matched" from
      // "previous matched".
      let matchesPrevious = false;
      const previousHash = client.previousSecretHash;
      const previousExp = client.previousSecretExpiresAt;
      if (previousHash && previousExp && previousExp > new Date()) {
        matchesPrevious = await bcrypt.compare(clientSecret, previousHash);
      } else if (previousHash) {
        // Expired but still in column — pay the bcrypt cost to keep
        // timing constant, then ignore the result.
        await bcrypt.compare(clientSecret, previousHash);
      }

      if (!matchesCurrent && !matchesPrevious) {
        throw new UnauthorizedException('Invalid client credentials');
      }
    }

    return client;
  }

  /**
   * Is the client a token names suspended? For introspection (RFC 7662): a
   * token issued to a suspended client is not active, whoever asks.
   */
  async isClientSuspended(clientId: unknown): Promise<boolean> {
    if (typeof clientId !== 'string' || !clientId) return false;
    const row = await this.prisma.oAuthClient.findUnique({ where: { clientId }, select: { suspendedAt: true } });
    return isSuspended(row);
  }

  /**
   * Validate OAuth client at the token endpoint.
   *
   * Confidential clients (`isPublic=false`) must present a matching
   * `client_secret`. Public clients (`isPublic=true`, e.g. CLIs and
   * native apps) skip the secret — their authentication is bound to
   * the grant: PKCE for authorization_code, the device_code itself
   * for the device flow. Per RFC 6749 §2.1 + RFC 7636.
   *
   * The grant-specific branches in the controller still enforce their
   * own checks (code_verifier must match the original challenge, the
   * device_code must be approved, etc.) so dropping the secret here
   * doesn't loosen the overall guarantees.
   */
  async validateClientWithSecret(clientId: string, clientSecret: string): Promise<OAuthClient> {
    if (!clientSecret) {
      const client = await this.validateClient(clientId);
      if (!client.isPublic) {
        const byKey = client.tokenEndpointAuthMethod === 'private_key_jwt';
        throw new UnauthorizedException(byKey ? 'client must authenticate with private_key_jwt' : 'client_secret is required');
      }
      return client;
    }
    return this.validateClient(clientId, clientSecret);
  }

  /**
   * Validate that the client supports the requested grant type
   */
  validateGrantType(client: OAuthClient, grantType: string): void {
    if (!client.allowedGrants || !client.allowedGrants.includes(grantType)) {
      throw new BadRequestException(`Grant type "${grantType}" is not allowed for this client`);
    }
  }

  /**
   * Get public client info (for consent page)
   */
  async getClientInfo(clientId: string): Promise<{
    clientId: string;
    name: string;
    logoUrl?: string | null;
    privacyPolicyUrl?: string | null;
    termsOfServiceUrl?: string | null;
    verified: boolean;
    redirectHosts: string[];
  }> {
    const client = await this.validateClient(clientId);
    // Only the deployment's own applications are vouched for. Anyone else
    // chose their own name and logo: the screen says so, shows where the
    // person will be sent, and does not load a stranger's image.
    const verified = client.firstParty === true && !isSelfRegisteredClientId(client.clientId);
    return {
      clientId: client.clientId,
      name: client.name,
      verified,
      redirectHosts: redirectHostsOf(client.redirectUris),
      // Only what the consent screen may render: https, whatever the row
      // holds; and no image chosen by a stranger.
      logoUrl: verified ? displayUriOrNull(client.logoUrl) : null,
      privacyPolicyUrl: displayUriOrNull(client.privacyPolicyUrl),
      termsOfServiceUrl: displayUriOrNull(client.termsOfServiceUrl),
    };
  }

  /**
   * Validate redirect URI.
   *
   * Standard rule: exact match against the client's registered list.
   * RFC 8252 §7.3 exception: when both the requested URI and *some*
   * registered URI use a loopback hostname (`127.0.0.1`, `[::1]`,
   * `localhost`), the port is ignored at match time because native /
   * CLI apps bind a random ephemeral port at runtime.
   */
  validateRedirectUri(client: OAuthClient, redirectUri: string): boolean {
    if (client.redirectUris.includes(redirectUri)) return true;

    let requested: URL;
    try {
      requested = new URL(redirectUri);
    } catch {
      return false;
    }
    if (!isLoopbackHost(requested.hostname)) return false;

    return client.redirectUris.some((registered) => {
      try {
        const r = new URL(registered);
        return (
          isLoopbackHost(r.hostname) &&
          r.hostname === requested.hostname &&
          r.protocol === requested.protocol &&
          r.pathname === requested.pathname
        );
      } catch {
        return false;
      }
    });
  }

  /**
   * Register an OAuth client (programmatic / seeder path — distinct from the
   * public RFC 7591 registerDynamicClient).
   */
  async registerClient(input: RegisterClientInput): Promise<OAuthClient> {
    const { clientId, clientSecret, name, redirectUris } = input;
    const allowedScopes = input.allowedScopes ?? ['openid', 'profile', 'email'];
    const clientSecretHash = await bcrypt.hash(clientSecret, 10);

    return await this.prisma.oAuthClient.create({
      data: {
        clientId,
        clientSecretHash,
        name,
        redirectUris,
        allowedScopes,
        allowedGrants: ['authorization_code', 'refresh_token'],
        active: true,
      },
    });
  }

  /**
   * RFC 7591 Dynamic Client Registration (open, unauthenticated).
   * Security boundary: grants/scopes are intersected against hard
   * allow-lists, public clients never receive a secret, redirect_uris
   * are required for authorization_code and capped. Returns the row
   * plus the plaintext secret (null for public) for one-time display.
   */
  async registerDynamicClient(
    meta: RegisterClientDto,
  ): Promise<{ client: OAuthClient; clientSecret: string | null }> {
    const method = meta.token_endpoint_auth_method ?? 'client_secret_post';
    const isPublic = method === 'none';
    validateDcrClientKeys({ method, jwks: meta.jwks, jwksUri: meta.jwks_uri });
    const allowedGrants = this.sanitizeGrants(meta.grant_types, isPublic);
    const allowedScopes = this.sanitizeScopes(meta.scope);
    const redirectUris = this.sanitizeRedirectUris(meta.redirect_uris, allowedGrants);
    assertDcrDisplayUris(meta);
    const name = meta.client_name || 'Dynamically Registered Client';
    const software = await this.softwareIdentity({ softwareId: meta.software_id, name, redirectUris });
    const clientId = 'dcr_' + crypto.randomBytes(16).toString('hex');
    // private_key_jwt clients are confidential but authenticate by key, so
    // they get no usable plaintext secret (keyless like public clients).
    const keyless = isPublic || method === 'private_key_jwt';
    const { clientSecret, clientSecretHash } = await this.buildSecret(keyless);
    const client = await this.prisma.oAuthClient.create({
      data: {
        clientId,
        clientSecretHash,
        name,
        redirectUris,
        ...software,
        allowedScopes,
        allowedGrants,
        isPublic,
        tokenEndpointAuthMethod: method,
        jwks: (meta.jwks as Prisma.InputJsonValue) ?? Prisma.JsonNull,
        jwksUri: meta.jwks_uri ?? null,
        active: true,
        logoUrl: meta.logo_uri ?? null,
        privacyPolicyUrl: meta.policy_uri ?? null,
        termsOfServiceUrl: meta.tos_uri ?? null,
      },
    });
    emitSecurityEvent({
      event: 'client.registered',
      clientId,
      via: 'dcr',
      details: { grants: allowedGrants, scopes: allowedScopes, authMethod: method, isPublic },
    });
    return { client, clientSecret };
  }

  /**
   * What this registration says about the software it is, kept on the row.
   * A registration that repeats the identity of a suspended client is
   * refused: registering again must not be the way around a suspension. Both
   * marks are the caller's own words, so this stops a client that does not
   * change them, not one that does.
   */
  private async softwareIdentity(input: {
    softwareId: string | undefined;
    name: string;
    redirectUris: string[];
  }): Promise<{ softwareId: string | null; softwareFingerprint: string }> {
    const identity = { softwareId: softwareIdOf(input.softwareId), softwareFingerprint: softwareFingerprint(input) };
    const suspended = await this.prisma.oAuthClient.findFirst({
      where: suspendedSameSoftware(identity),
      select: { id: true },
    });
    if (suspended) {
      throw dcrError('invalid_client_metadata', 'registration of this software is suspended on this server');
    }
    return identity;
  }

  private sanitizeGrants(requested: string[] | undefined, isPublic: boolean): string[] {
    // Say no to a withheld grant rather than dropping it and answering 201.
    // RFC 7591 permits either, and this file already prefers the explicit
    // refusal — see the client_credentials check below.
    const withheld = (requested ?? []).filter((g) => g in DCR_WITHHELD_GRANTS);
    const first = withheld[0];
    if (first) {
      throw dcrError(
        'invalid_client_metadata',
        `grant_type "${first}" is not available through dynamic registration: ${DCR_WITHHELD_GRANTS[first]}`,
      );
    }
    const valid = (requested ?? []).filter((g) => DCR_ALLOWED_GRANTS.includes(g));
    const grants = valid.length > 0 ? [...new Set(valid)] : [...DCR_DEFAULT_GRANTS];
    if (grants.includes('client_credentials') && isPublic) {
      throw dcrError('invalid_client_metadata', 'confidential client required for client_credentials');
    }
    return grants;
  }

  private sanitizeScopes(scope: string | undefined): string[] {
    const requested = (scope ?? '').split(/\s+/).filter(Boolean);
    const valid = [...new Set(requested.filter((s) => DCR_SUPPORTED_SCOPES.includes(s)))];
    return valid.length > 0 ? valid : [...DCR_DEFAULT_SCOPES];
  }

  private sanitizeRedirectUris(uris: string[] | undefined, grants: string[]): string[] {
    const list = uris ?? [];
    if (grants.includes('authorization_code') && list.length === 0) {
      throw dcrError('invalid_redirect_uri', 'redirect_uris is required for the authorization_code grant');
    }
    if (list.length > DCR_MAX_REDIRECT_URIS) {
      throw dcrError('invalid_redirect_uri', `redirect_uris cannot exceed ${DCR_MAX_REDIRECT_URIS} entries`);
    }
    // https, or http on a loopback; no fragment, no credentials (client-uri-policy.ts).
    for (const uri of list) {
      const problem = redirectUriProblem(uri);
      if (problem) throw dcrError('invalid_redirect_uri', `a redirect_uri ${problem}`);
    }
    return list;
  }

  // Keyless clients (public via PKCE, or private_key_jwt) store a random
  // unusable hash but discard the plaintext — no shared-secret auth.
  private async buildSecret(
    keyless: boolean,
  ): Promise<{ clientSecret: string | null; clientSecretHash: string }> {
    const raw = crypto.randomBytes(32).toString('base64url');
    const clientSecretHash = await bcrypt.hash(raw, 10);
    return { clientSecret: keyless ? null : raw, clientSecretHash };
  }
}
