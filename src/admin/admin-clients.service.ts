import { Injectable, BadRequestException, ConflictException } from "@nestjs/common";
import * as bcrypt from "bcryptjs";
import * as crypto from "crypto";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { validateDcrClientKeys } from "../oauth/dcr-jwks.util";
import { sanitizeCustomClaims } from "../oauth/custom-claims";
import { stripClientSecret } from "../common/sanitize";
import { assertClientUris } from "../oauth/client-uri-policy";

const AUTH_METHODS = ['client_secret_post', 'private_key_jwt', 'none'];

/** Input shape for the token-endpoint auth method + key material. */
export interface ClientAuthMethodInput {
  tokenEndpointAuthMethod?: string;
  jwks?: unknown;
  jwksUri?: string | null;
}

/**
 * customClaims are sanitized at write time too (not only at issuance) so
 * the admin sees exactly what tokens will carry; an all-invalid input
 * stores NULL rather than dead weight.
 */
function customClaimsField(raw: unknown): { customClaims: Prisma.InputJsonValue | Prisma.NullTypes.JsonNull } {
  const clean = sanitizeCustomClaims(raw);
  return {
    customClaims: Object.keys(clean).length > 0 ? clean : Prisma.JsonNull,
  };
}

/**
 * OAuth-client lifecycle management (list / read / create / update / rotate /
 * delete), split out of AdminService to keep both within the size gate.
 */
/**
 * A dynamically registered client (`dcr_*`) registered itself — a third
 * party by construction — and can never be marked first-party.
 */
function firstPartyField(clientId: string, requested: boolean): boolean {
  if (requested && clientId.startsWith('dcr_')) {
    throw new BadRequestException('A dynamically registered client cannot be first-party');
  }
  return requested;
}

@Injectable()
export class AdminClientsService {
  constructor(private readonly prisma: PrismaService) {}

  async getAllOAuthClients() {
    const clients = await this.prisma.oAuthClient.findMany({
      orderBy: { createdAt: 'desc' },
    });

    return clients.map(stripClientSecret);
  }

  async getOAuthClientById(clientId: string) {
    const client = await this.prisma.oAuthClient.findUnique({
      where: { clientId },
    });

    if (!client) return null;

    const [totalCodes, totalTokens, activeTokens] = await Promise.all([
      this.prisma.authorizationCode.count({ where: { clientId } }),
      this.prisma.refreshToken.count({ where: { clientId } }),
      this.prisma.refreshToken.count({ where: { clientId, revoked: false } }),
    ]);

    return {
      ...stripClientSecret(client),
      stats: {
        totalAuthCodes: totalCodes,
        totalTokens,
        activeTokens,
      },
    };
  }

  /**
   * Resolve + validate the token-endpoint auth method into Prisma fields.
   * Returns {} when no method is supplied so callers leave the columns
   * untouched. `private_key_jwt` requires public jwks/jwks_uri (validated),
   * `none` marks the client public.
   */
  private authMethodFields(input: ClientAuthMethodInput): Prisma.OAuthClientUncheckedCreateInput | Record<string, never> {
    const method = input.tokenEndpointAuthMethod;
    if (!method) return {};
    if (!AUTH_METHODS.includes(method)) {
      throw new BadRequestException(`Unsupported token_endpoint_auth_method: ${method}`);
    }
    validateDcrClientKeys({ method, jwks: input.jwks, jwksUri: input.jwksUri ?? undefined });
    return {
      tokenEndpointAuthMethod: method,
      isPublic: method === 'none',
      jwks: input.jwks != null ? (input.jwks as Prisma.InputJsonValue) : Prisma.JsonNull,
      jwksUri: input.jwksUri ?? null,
    } as Prisma.OAuthClientUncheckedCreateInput;
  }

  async createOAuthClient(data: {
    name: string;
    clientId: string;
    redirectUris: string[];
    allowedScopes?: string[];
    allowedGrants?: string[];
    companyId?: string | null;
    allowedAudiences?: string[];
    backchannelLogoutUri?: string | null;
    customClaims?: unknown;
    firstParty?: boolean;
    machineOperator?: boolean;
    operatorClaims?: boolean;
  } & ClientAuthMethodInput) {
    // No script, data or file URI is ever registered (client-uri-policy.ts).
    assertClientUris(data);
    const clientSecret = crypto.randomBytes(32).toString('base64url');
    const clientSecretHash = await bcrypt.hash(clientSecret, 10);

    const client = await this.prisma.oAuthClient.create({
      data: {
        clientId: data.clientId,
        name: data.name,
        redirectUris: data.redirectUris,
        clientSecretHash,
        allowedScopes: data.allowedScopes ?? ['openid', 'profile', 'email'],
        // Prisma uses the schema default when the field is omitted, so we
        // only set allowedGrants explicitly when the operator picked one.
        ...(data.allowedGrants && data.allowedGrants.length > 0
          ? { allowedGrants: data.allowedGrants }
          : {}),
        allowedAudiences: data.allowedAudiences ?? [],
        companyId: data.companyId ?? null,
        backchannelLogoutUri: data.backchannelLogoutUri ?? null,
        // A client an administrator registers is, by default, one of the
        // deployment's own apps — no consent screen. Untick it for a partner.
        firstParty: firstPartyField(data.clientId, data.firstParty ?? true),
        // Operator power is opt-in per client (oauth/operator-client.ts).
        machineOperator: data.machineOperator === true,
        operatorClaims: data.operatorClaims === true,
        ...customClaimsField(data.customClaims),
        ...this.authMethodFields(data),
      },
    });

    return {
      ...stripClientSecret(client),
      clientSecret,
      message: 'Save this client secret - it will not be shown again!',
    };
  }

  async updateOAuthClient(
    clientId: string,
    data: Partial<{
      name: string;
      redirectUris: string[];
      allowedScopes: string[];
      allowedGrants: string[];
      companyId: string | null;
      allowedAudiences: string[];
      active: boolean;
      logoUrl: string;
      privacyPolicyUrl: string;
      termsOfServiceUrl: string;
      backchannelLogoutUri: string | null;
      customClaims: unknown;
      firstParty: boolean;
      machineOperator: boolean;
      operatorClaims: boolean;
    }> & ClientAuthMethodInput,
  ) {
    // Separate the auth-method inputs (validated + mapped) from the plain
    // column updates so the raw jwks/method values aren't written unchecked.
    assertClientUris(data);
    const { tokenEndpointAuthMethod, jwks, jwksUri, customClaims, firstParty, ...rest } = data;
    const firstPartyFields = firstParty !== undefined ? { firstParty: firstPartyField(clientId, firstParty) } : {};
    const authFields = this.authMethodFields({ tokenEndpointAuthMethod, jwks, jwksUri });
    const claimFields =
      customClaims !== undefined ? customClaimsField(customClaims) : {};
    try {
      const client = await this.prisma.oAuthClient.update({
        where: { clientId },
        data: { ...rest, ...claimFields, ...authFields, ...firstPartyFields },
      });
      return stripClientSecret(client);
    } catch {
      return null;
    }
  }

  /**
   * Rotate a client secret with an optional grace window.
   *
   * Default behaviour: previous secret stays valid for 24h after
   * rotation so deployed callers can roll forward without an outage.
   * Pass `force: true` to revoke the old secret immediately — used
   * when the old value is known to be compromised.
   *
   * Grace window is capped at 7 days. Anything longer should be
   * handled by issuing a brand-new client instead, so the audit
   * trail stays clean.
   */
  async rotateClientSecret(
    clientId: string,
    opts: { graceWindowSeconds?: number; force?: boolean } = {},
  ) {
    const client = await this.prisma.oAuthClient.findUnique({
      where: { clientId },
    });

    if (!client) return null;

    const newSecret = crypto.randomBytes(32).toString('base64url');
    const newSecretHash = await bcrypt.hash(newSecret, 10);

    const maxGraceSeconds = 7 * 24 * 60 * 60;
    const requested = opts.graceWindowSeconds ?? 24 * 60 * 60;
    const graceSeconds = Math.min(Math.max(requested, 0), maxGraceSeconds);

    const data: Prisma.OAuthClientUpdateInput = {
      clientSecretHash: newSecretHash,
    };
    if (opts.force || graceSeconds === 0) {
      data.previousSecretHash = null;
      data.previousSecretExpiresAt = null;
    } else {
      data.previousSecretHash = client.clientSecretHash;
      data.previousSecretExpiresAt = new Date(Date.now() + graceSeconds * 1000);
    }

    await this.prisma.oAuthClient.update({
      where: { clientId },
      data,
    });

    return {
      clientId,
      clientSecret: newSecret,
      graceWindowSeconds: opts.force ? 0 : graceSeconds,
      previousSecretExpiresAt: data.previousSecretExpiresAt ?? null,
      message:
        opts.force
          ? 'Secret rotated. Previous secret revoked immediately. Save this secret — it will not be shown again.'
          : `Secret rotated. Previous secret accepted for ${graceSeconds}s. Save this secret — it will not be shown again.`,
    };
  }

  async deleteOAuthClient(clientId: string) {
    // A suspended row is what keeps the client refused: deleted, an https
    // client_id would be read again from its document, and a self-registered
    // client's software could register again (oauth/client-suspension.ts).
    const row = await this.prisma.oAuthClient.findUnique({ where: { clientId }, select: { suspendedAt: true } });
    if (row?.suspendedAt) {
      throw new ConflictException('A suspended client cannot be deleted; resume it first');
    }
    // Atomic: dropping the client invalidates its auth codes + refresh tokens.
    // Run all three in one transaction so a mid-delete crash can't leave the
    // client alive with its grants already revoked (or vice-versa). The schema
    // also cascades, but the explicit deletes keep the intent visible.
    await this.prisma.$transaction([
      this.prisma.authorizationCode.deleteMany({ where: { clientId } }),
      this.prisma.refreshToken.deleteMany({ where: { clientId } }),
      this.prisma.oAuthClient.delete({ where: { clientId } }),
    ]);
    return { success: true };
  }
}
