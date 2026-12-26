/**
 * Long-lived opaque API keys ("ik_…") for vertical resource access.
 *
 * Closes the gap verticals worked around with env-baked static key tables
 * (brain's BRAIN_API_KEYS): keys are issued per tenant (optionally bound to
 * a user), carry an audience + scope set, and are verified by resource
 * servers through RFC 7662 introspection — the introspection answer uses
 * the same claim shape as our JWTs (sub/org/org_id/scope/aud), so
 * @inite/auth-resource resolves keys and tokens identically.
 *
 * The raw key is returned exactly once at issuance; only its SHA-256 is
 * stored (O(1) unique lookup, DB leak alone can't be replayed as a key
 * listing — though unlike refresh tokens there's no HMAC secret, because
 * introspection callers are already authenticated confidential clients).
 */

import { Injectable, BadRequestException, ForbiddenException, NotFoundException, Optional } from '@nestjs/common';
import { ApiKey, User } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { supportedScopes } from './oauth-scopes.registry';
import {
  ACCOUNT_STATE_SELECT,
  isAccountDisabled,
  type AccountStateRow,
} from '../account/account-state';
import { isAdminLevelScope, PLATFORM_SCOPES } from './admin-scopes';
import { SettingsService } from '../common/settings/settings.service';
import { refusal } from '../common/problem/refusal';
import { heldWithoutEmail } from '../auth/email-required';
import { hasUnverifiedPasswordEmail, verifiedEmailRequired } from '../auth/verified-email';

const KEY_PREFIX = 'ik_';
/** Chars of the raw key kept in clear for operator display ("ik_a1b2c3"). */
const DISPLAY_PREFIX_LENGTH = 9;

export interface IssueApiKeyInput {
  name: string;
  /** The caller is a platform operator; only then may the key hold admin-level scopes. */
  byPlatformOperator?: boolean;
  /** Tenant the key belongs to (Organization.companyId). */
  companyId: string;
  /** RFC 8707 audience the key is valid for, e.g. 'brain'. */
  audience: string;
  scopes: string[];
  /**
   * ABAC policy set names the vertical resolves for this key — answered
   * as the `policy` member of the introspection response. Names use the
   * verticals' policy-set charset; semantics live vertical-side.
   */
  policyNames?: string[];
  /** Optional owner user (UUID) — introspection then answers sub=user.did. */
  userId?: string;
  /** The person issuing the key, when a person does (the admin API's operator). */
  issuedByUserId?: string;
  expiresAt?: Date;
}

/** Mirror of the verticals' policy-set naming rules (brain policy-store). */
const VALID_POLICY_NAME = /^[a-z][a-z0-9_-]{1,63}$/;
const MAX_POLICY_NAMES = 8;

function hashKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

/** Public row shape — keyHash never leaves the service. */
function toPublicRow(key: ApiKey): Omit<ApiKey, 'keyHash'> {
  const { keyHash: _keyHash, ...publicRow } = key;
  return publicRow;
}

@Injectable()
export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaService,
    // Optional: unit fixtures build this service over the database alone; the
    // verified-address rule is then on, as it is by default.
    @Optional() private readonly settings?: SettingsService,
  ) {}

  /** Issue a key. The raw value is in the response and never retrievable again. */
  async issue(
    input: IssueApiKeyInput,
  ): Promise<{ apiKey: Omit<ApiKey, 'keyHash'>; rawKey: string }> {
    this.assertIssueInput(input);
    const organization = await this.prisma.organization.findUnique({
      where: { companyId: input.companyId },
    });
    if (!organization) {
      throw new BadRequestException(`Unknown companyId "${input.companyId}"`);
    }
    if (input.issuedByUserId) {
      const issuer = await this.prisma.user.findUnique({ where: { id: input.issuedByUserId } });
      await this.refuseHeld(issuer, 'An API key is issued once your e-mail address is verified');
    }
    if (input.userId) await this.assertOwner(input.userId, organization.id);
    // Admin-level and platform scopes are a platform operator's to hand out.
    const elevated = input.scopes.filter((s) => isAdminLevelScope(s) || PLATFORM_SCOPES.includes(s));
    if (elevated.length > 0 && !input.byPlatformOperator) {
      throw new ForbiddenException(`Only a platform operator issues a key with: ${elevated.join(', ')}`);
    }

    const rawKey = KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
    const apiKey = await this.prisma.apiKey.create({
      data: {
        keyHash: hashKey(rawKey),
        prefix: rawKey.slice(0, DISPLAY_PREFIX_LENGTH),
        name: input.name,
        organizationId: organization.id,
        userId: input.userId ?? null,
        audience: input.audience,
        scopes: input.scopes,
        policyNames: input.policyNames ?? [],
        expiresAt: input.expiresAt ?? null,
      },
    });
    return { apiKey: toPublicRow(apiKey), rawKey };
  }

  /** Tenant-scoped listing (companyId undefined = superadmin, all tenants). */
  async list(
    companyId?: string,
  ): Promise<Array<Omit<ApiKey, 'keyHash'> & { companyId: string }>> {
    const rows = await this.prisma.apiKey.findMany({
      where: companyId ? { organization: { companyId } } : {},
      orderBy: { createdAt: 'desc' },
      include: { organization: { select: { companyId: true } } },
    });
    return rows.map((row) => {
      const { organization, ...key } = row;
      return { ...toPublicRow(key), companyId: organization.companyId };
    });
  }

  /**
   * Revoke a key. `companyId` bounds the operation for scoped admins — a
   * scoped operator cannot revoke another tenant's key by guessing ids.
   */
  async revoke(id: string, companyId?: string): Promise<Omit<ApiKey, 'keyHash'>> {
    const result = await this.prisma.apiKey.updateMany({
      where: {
        id,
        revoked: false,
        ...(companyId ? { organization: { companyId } } : {}),
      },
      data: { revoked: true, revokedAt: new Date() },
    });
    if (result.count === 0) {
      throw new NotFoundException('API key not found or already revoked');
    }
    const row = await this.prisma.apiKey.findUnique({ where: { id } });
    return toPublicRow(row!);
  }

  /**
   * RFC 7662 resolution for the introspection endpoint. Returns the claim
   * set for an active key, or null (introspection then answers
   * `{active:false}` — never why, per spec).
   */
  async introspectionClaims(rawKey: string): Promise<Record<string, unknown> | null> {
    if (!rawKey.startsWith(KEY_PREFIX)) return null;
    const key = await this.prisma.apiKey.findUnique({
      where: { keyHash: hashKey(rawKey) },
      include: { organization: true, user: { select: { did: true, ...ACCOUNT_STATE_SELECT } } },
    });
    if (!key || key.revoked) return null;
    if (key.expiresAt && key.expiresAt < new Date()) return null;
    if (!(await this.ownerStands(key))) return null;

    this.touchLastUsed(key.id);
    return {
      sub: key.user?.did ?? key.organization.companyId,
      org: key.organization.companyId,
      org_id: key.organizationId,
      aud: key.audience,
      client_id: key.audience,
      scope: key.scopes.join(' '),
      // ABAC policy sets the vertical resolves for this key — same
      // claim name as on JWTs, so resource-side parsing is uniform.
      ...(key.policyNames.length > 0 ? { policy: key.policyNames } : {}),
      token_type: 'api_key',
      iat: Math.floor(key.createdAt.getTime() / 1000),
      ...(key.expiresAt ? { exp: Math.floor(key.expiresAt.getTime() / 1000) } : {}),
    };
  }

  /**
   * Resolve the owner up front — a dangling userId would otherwise surface
   * as an FK violation (500) instead of a clean 400. Introspection answers
   * `sub` = this person inside this tenant, so the person has to be one of
   * the tenant's own, and usable.
   */
  private async assertOwner(userId: string, organizationId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BadRequestException(`Unknown userId "${userId}"`);
    if (isAccountDisabled(user) || !(await this.isActiveMember(userId, organizationId))) {
      throw new BadRequestException('userId must be an active member of the organization');
    }
    await this.refuseHeld(user, 'userId must have a verified e-mail address');
  }

  /**
   * A key issued for a person is as good as that person's account, and as
   * that person's place in the tenant: the answer says `sub` = this person
   * inside this organisation, which holds only while they are an active
   * member of it. Asked on every use, so the key stops whichever way the
   * membership ended. The writes that end a membership also revoke the key
   * (organizations/membership-end.ts), so it stays stopped when the person
   * is taken back; this check is what holds for a write that did not.
   */
  private async ownerStands(key: {
    userId: string | null;
    organizationId: string;
    user: AccountStateRow | null;
  }): Promise<boolean> {
    if (isAccountDisabled(key.user)) return false;
    return !key.userId || this.isActiveMember(key.userId, key.organizationId);
  }

  private async isActiveMember(userId: string, organizationId: string): Promise<boolean> {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { status: true },
    });
    return membership?.status === 'active';
  }

  /**
   * An account under the e-mail hold gets no token (verified-email.ts,
   * email-required.ts), and so no key either, which would be a token that
   * does not expire: neither as the key's owner nor as the one issuing it.
   */
  private async refuseHeld(user: User | null, message: string): Promise<void> {
    const unverified = verifiedEmailRequired(this.settings) && hasUnverifiedPasswordEmail(user);
    if (unverified || (await heldWithoutEmail(this.prisma, this.settings, user))) {
      throw refusal(new BadRequestException(message), 'email_unverified');
    }
  }

  private assertIssueInput(input: IssueApiKeyInput): void {
    if (!input.name?.trim()) throw new BadRequestException('name is required');
    if (!input.audience?.trim()) throw new BadRequestException('audience is required');
    if (!input.scopes?.length) throw new BadRequestException('scopes are required');
    const known = supportedScopes();
    const unknown = input.scopes.filter((s) => !known.includes(s));
    if (unknown.length > 0) {
      throw new BadRequestException(`Unknown scope(s): ${unknown.join(', ')}`);
    }
    const policyNames = input.policyNames ?? [];
    if (policyNames.length > MAX_POLICY_NAMES) {
      throw new BadRequestException(`At most ${MAX_POLICY_NAMES} policy sets per key`);
    }
    const badNames = policyNames.filter((n) => !VALID_POLICY_NAME.test(n));
    if (badNames.length > 0) {
      throw new BadRequestException(`Invalid policy set name(s): ${badNames.join(', ')}`);
    }
  }

  /** Fire-and-forget usage stamp — introspection latency must not pay a write. */
  private touchLastUsed(id: string): void {
    void this.prisma.apiKey
      .update({ where: { id }, data: { lastUsedAt: new Date() } })
      .catch(() => undefined);
  }
}
