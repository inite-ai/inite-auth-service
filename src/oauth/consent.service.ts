import { assertId } from '../auth/require-person';
import { ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { ERASED_REPLAY, keptPairsIn } from './refresh-grace';
import { PrismaService } from '../prisma/prisma.service';
import { refuseDemoPersona } from '../auth/demo-boundary';
import { refuseUnverifiedEmail } from '../auth/verified-email';
import { SettingsService } from '../common/settings/settings.service';
import { refuseDisabledAccount } from '../account/account-state';
import { PersonalWorkspaceService } from './personal-workspace.service';
import { asksForOrganisation, entitledScope } from './scope-entitlement';
import { isSelfRegisteredClientId, STANDARD_SCOPES } from './oauth-scopes.registry';
import { emitSecurityEvent } from '../security-events/emit';

const PUBLIC_CLIENT_CONSENT_REQUIRED = 'PUBLIC_CLIENT_CONSENT_REQUIRED';
/** What any client may be told about the person without asking again. */
const IDENTITY_BASELINE = new Set<string>(STANDARD_SCOPES);

export interface ConsentQuestion {
  userId: string;
  clientId: string;
  /** The normalised, space-separated scope being requested. */
  scope: string;
  /** RFC 9396 grants, if the request carries any. */
  authorizationDetails?: unknown;
}

/** What a request still has to ask the person (ConsentService.pending). */
export interface PendingConsent {
  required: boolean;
  /** Requested scopes this person has not approved for this client. */
  newScopes: string[];
  /** Requested scopes an earlier approval already covers. */
  approvedScopes: string[];
}

export interface ConnectedApp {
  clientId: string;
  name: string;
  logoUrl: string | null;
  scopes: string[];
  grantedAt: Date;
  updatedAt: Date;
}

/**
 * Whether a person has to be asked before an application gets a code.
 *
 * Not for INITE's own applications (`firstParty`), and not when the person
 * has already approved every scope now requested. Always for a request that
 * carries RFC 9396 authorization_details: those are specific to the request
 * (this agent, these tools), so an earlier yes does not cover them.
 */
@Injectable()
export class ConsentService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly settings?: SettingsService,
    @Optional() private readonly workspaces?: PersonalWorkspaceService,
  ) {}

  static isFirstParty(client: { clientId: string; firstParty?: boolean | null }): boolean {
    // A self-registered client (dcr_*, metadata document) is a third party by construction.
    return !!client.firstParty && !isSelfRegisteredClientId(client.clientId);
  }

  static scopesOf(scope: string | null | undefined): string[] {
    return (scope ?? '').split(/\s+/).filter(Boolean);
  }

  async isRequired(q: ConsentQuestion): Promise<boolean> {
    return (await this.pending(q)).required;
  }

  /**
   * What is left to ask of a request. A later request for more scopes
   * (step-up) is asked only about the ones this person has not approved for
   * this client yet: `newScopes`. `approvedScopes` are the requested scopes
   * an earlier approval already covers; nothing is asked about them again.
   */
  async pending(q: ConsentQuestion): Promise<PendingConsent> {
    const client = await this.prisma.oAuthClient.findUnique({
      where: { clientId: q.clientId },
      select: { clientId: true, firstParty: true, isPublic: true, tokenEndpointAuthMethod: true },
    });
    // Nothing is asked about a scope no token for this person can carry
    // (scope-entitlement.ts): record() would not remember it either.
    const scope = client ? await this.grantable(q.userId, q.clientId, q.scope) : q.scope;
    const asked = ConsentService.scopesOf(scope);
    if (!client) return { required: true, newScopes: asked, approvedScopes: [] };
    const silent = ConsentService.isFirstParty(client) && !this.publicClientMustAsk(client, scope);
    // RFC 9396 details are specific to the request: an earlier yes does not cover them.
    if (silent && !q.authorizationDetails) return { required: false, newScopes: [], approvedScopes: asked };

    const consent = await this.prisma.oAuthConsent.findUnique({
      where: { userId_clientId: { userId: q.userId, clientId: q.clientId } },
      select: { scopes: true },
    });
    const approved = new Set(consent?.scopes ?? []);
    const newScopes = asked.filter((s) => !approved.has(s));
    return {
      required: !!q.authorizationDetails || !consent || newScopes.length > 0,
      newScopes,
      approvedScopes: asked.filter((s) => approved.has(s)),
    };
  }

  /**
   * The first-party skip is for a client that can prove it is itself. A
   * public client has no secret: anyone can present its client_id (RFC 9700
   * §2.1, OAuth 2.1 §7.5.2 — a native or CLI client with a loopback
   * redirect is not authenticated), so "ours" on the row does not say who is
   * asking. Such a client is answered silently only for the identity
   * baseline; anything more is asked, and remembered like any other
   * approval. PUBLIC_CLIENT_CONSENT_REQUIRED turns the rule off; it is on
   * when unset, and on when there are no settings to ask.
   */
  private publicClientMustAsk(
    client: { isPublic?: boolean | null; tokenEndpointAuthMethod?: string | null },
    scope: string | null | undefined,
  ): boolean {
    const unauthenticated = client.isPublic === true || client.tokenEndpointAuthMethod === 'none';
    if (!unauthenticated) return false;
    if (this.settings && !this.settings.flag(PUBLIC_CLIENT_CONSENT_REQUIRED)) return false;
    return ConsentService.scopesOf(scope).some((s) => !IDENTITY_BASELINE.has(s));
  }

  /** For a path that cannot show the screen: refuse what would need it (OIDC `consent_required`). */
  async assertNothingToAsk(q: ConsentQuestion): Promise<void> {
    if (!(await this.isRequired(q))) return;
    throw new ForbiddenException({
      error: 'consent_required',
      error_description: 'This request needs the consent screen',
    });
  }

  /** Remember an approval, adding its scopes to any given before. */
  async record(userId: string, clientId: string, scope: string): Promise<void> {
    // An absent id would drop out of the filter and widen it to everyone.
    assertId(userId, 'userId');
    assertId(clientId, 'clientId');
    // A demo persona approves nothing (demo-boundary.ts).
    await refuseDemoPersona(this.prisma, userId);
    await refuseDisabledAccount(this.prisma, userId);
    // Nor does a password account with an unverified address (verified-email.ts).
    await refuseUnverifiedEmail(this.prisma, this.settings, userId);
    // Only what a token for this person can carry is remembered as approved
    // (scope-entitlement.ts): the record never says more than was granted.
    const scopes = ConsentService.scopesOf(await this.grantable(userId, clientId, scope));
    const existing = await this.prisma.oAuthConsent.findUnique({
      where: { userId_clientId: { userId, clientId } },
      select: { scopes: true },
    });
    const merged = [...new Set([...(existing?.scopes ?? []), ...scopes])];
    await this.prisma.oAuthConsent.upsert({
      where: { userId_clientId: { userId, clientId } },
      create: { userId, clientId, scopes: merged },
      update: { scopes: merged },
    });
  }

  /** The approved scope without what needs an organisation the person's token will not name. */
  private async grantable(userId: string, clientId: string, scope: string): Promise<string> {
    if (!this.settings || !asksForOrganisation(this.settings, scope)) return scope;
    const memberships = await this.prisma.membership.count({ where: { userId, status: 'active' } });
    const named =
      memberships > 0 ||
      (await this.workspaces?.applies({ user: { id: userId }, scope, clientId })) === true;
    return entitledScope(this.settings, scope, named).scope;
  }

  /** The applications a person has let in, newest first. */
  async list(userId: string): Promise<ConnectedApp[]> {
    // An absent id would drop out of the filter and widen it to everyone.
    assertId(userId, 'userId');
    const rows = await this.prisma.oAuthConsent.findMany({
      where: { userId },
      include: { client: { select: { name: true, logoUrl: true } } },
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map((r) => ({
      clientId: r.clientId,
      name: r.client.name,
      logoUrl: r.client.logoUrl,
      scopes: r.scopes,
      grantedAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  /**
   * Disconnect an application: forget the consent and revoke its refresh
   * tokens, so it has to ask again rather than carry on quietly.
   */
  async revoke(userId: string, clientId: string): Promise<{ revokedTokens: number }> {
    // An absent id would drop out of the filter and widen it to everyone.
    assertId(userId, 'userId');
    assertId(clientId, 'clientId');
    const [, tokens] = await this.prisma.$transaction([
      this.prisma.oAuthConsent.deleteMany({ where: { userId, clientId } }),
      this.prisma.refreshToken.updateMany({
        where: { userId, clientId, revoked: false },
        data: { revoked: true, revokedAt: new Date() },
      }),
      // No pair kept for the refresh reuse grace outlives the revoke.
      this.prisma.refreshToken.updateMany({
        where: keptPairsIn({ userId, clientId }),
        data: ERASED_REPLAY,
      }),
    ]);
    emitSecurityEvent({
      event: 'consent.revoked',
      subjectUserId: userId,
      actor: { kind: 'person', userId },
      clientId,
      details: { revokedTokens: tokens.count },
    });
    return { revokedTokens: tokens.count };
  }
}
