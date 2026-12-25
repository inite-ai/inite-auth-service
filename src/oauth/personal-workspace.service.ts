import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../common/settings/settings.service';
import { DEFAULT_PERSONAL_WORKSPACE_CLIENTS } from '../common/settings/organisation-settings';
import {
  parseClientList,
  personalWorkspaceCompanyId,
  personalWorkspaceSlug,
  requestsProvisioningVertical,
} from './personal-workspace';
import { asksForOrganisation } from './scope-entitlement';
import { isRefusedEmailDomain } from '../common/signup/disposable-email';

/**
 * Give a user with no organisation one, on first contact with a vertical
 * that provisions.
 *
 * Why this exists: the `org` claim is what a resource server reads as the
 * tenant, and a user who signed in from an MCP client has no membership
 * yet. Without a workspace the token carries no org, the resource server
 * has no tenant to scope to, and a correct OAuth flow ends in a 401 the
 * user cannot act on. `sub` cannot stand in — it is a DID, and tenant
 * identifiers are a narrower charset.
 *
 * Deliberately narrow: off unless the operator enables
 * PERSONAL_WORKSPACE_PROVISIONING_ENABLED, and even then only for a
 * request that asks for a provisioning vertical's scopes or comes from a
 * client in PERSONAL_WORKSPACE_CLIENTS. One IdP serves several products;
 * the others keep the old behaviour exactly.
 */
/** Who is signing in, through which client, asking for what. */
export interface WorkspaceRequest {
  user: { id: string };
  scope?: string;
  clientId?: string;
}

@Injectable()
export class PersonalWorkspaceService {
  private readonly logger = new Logger(PersonalWorkspaceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * True when the account has an e-mail address it has verified, and the
   * address is not a disposable-mail one (the sign-up rule and its two
   * lists, read now: an account that got such an address before the rule
   * does not qualify, and an allow-list entry restores it). Fails closed.
   */
  private async hasProvenContact(userId: string): Promise<boolean> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, emailVerified: true },
      });
      if (!user?.email || user.emailVerified !== true) return false;
      return !isRefusedEmailDomain(this.settings, user.email);
    } catch (err) {
      this.logger.warn(
        `personal workspace: contact check failed for user ${userId}: ${(err as Error).message}`,
      );
      return false;
    }
  }

  /**
   * Whether this request ends in a personal workspace for an account that
   * has no organisation. Reads only; provisionFor is the one that writes.
   * Two kinds of request ask for one: a provisioning vertical's (a brain
   * scope, a listed client) and, while product scopes need an organisation
   * (scope-entitlement.ts), any request for a product scope — otherwise a
   * customer with a verified address would lose the scope for want of an
   * organisation nobody can give them.
   */
  async applies(request: WorkspaceRequest): Promise<boolean> {
    if (!this.settings.flag('PERSONAL_WORKSPACE_PROVISIONING_ENABLED')) return false;
    const clients = parseClientList(
      this.settings.value('PERSONAL_WORKSPACE_CLIENTS', DEFAULT_PERSONAL_WORKSPACE_CLIENTS),
    );
    const asked =
      requestsProvisioningVertical(request.scope, request.clientId, clients) ||
      asksForOrganisation(this.settings, request.scope);
    if (!asked) return false;
    // A workspace is a tenant in the products behind it, with whatever they
    // meter. It goes to an account that has proven a contact address, not to
    // one that only exists: PERSONAL_WORKSPACE_REQUIRES_VERIFIED_EMAIL.
    if (!this.settings.flag('PERSONAL_WORKSPACE_REQUIRES_VERIFIED_EMAIL')) return true;
    return this.hasProvenContact(request.user.id);
  }

  /**
   * The workspace for this user, creating it (and an owner membership)
   * when the flag and the requested scopes both call for it. Returns null
   * when provisioning does not apply or could not complete — never
   * throws, because a workspace we failed to create must not fail a
   * login. The caller degrades to a token with no org claim, which is
   * exactly the pre-flag behaviour, and the next request retries.
   *
   * Idempotent by construction: companyId is derived from the user id, so
   * a race loses to the unique index and re-reads instead of forking the
   * tenant.
   */
  async provisionFor(request: WorkspaceRequest): Promise<{ id: string; companyId: string; slug: string } | null> {
    const userId = request.user.id;
    if (!(await this.applies(request))) return null;

    const companyId = personalWorkspaceCompanyId(userId);
    try {
      const organization = await this.prisma.organization.upsert({
        where: { companyId },
        update: {},
        create: {
          companyId,
          slug: personalWorkspaceSlug(userId),
          name: 'Personal workspace',
          metadata: { personal: true, provisionedFor: userId },
        },
        select: { id: true, companyId: true, slug: true },
      });
      await this.prisma.membership.upsert({
        where: {
          userId_organizationId: { userId, organizationId: organization.id },
        },
        update: { status: 'active' },
        create: {
          userId,
          organizationId: organization.id,
          role: 'owner',
          status: 'active',
        },
      });
      return organization;
    } catch (err) {
      this.logger.warn(
        `personal workspace provisioning failed for user ${userId}: ${(err as Error).message}`,
      );
      return null;
    }
  }
}
