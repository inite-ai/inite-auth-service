import { Injectable, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { OAuthClient, Organization, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../common/settings/settings.service';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { MetricsService } from '../common/metrics.service';
import { DEMO_ORG_ID, type DemoPersona } from '../organizations/demo-tenant';
import { clientDemoPersonas } from '../organizations/demo-personas';
import { ConsentService } from './consent.service';
import { TokenRequestBody } from './dto/oauth-requests';
import { AuditCtx } from './token-support';
import { TokenMintService } from '../tokens/token-mint.service';
import { findUserByEmail } from '../common/email-identity';
import { DemoGrantBudget } from './demo-grant-budget.service';
import {
  DemoRefused,
  DEMO_ISSUED_TOKEN_TYPE,
  DEMO_TOKEN_TTL_SECONDS,
  demoInvalidGrant,
  demoPersonaKey,
  demoScopes,
  demoUnauthorizedClient,
} from './demo-grant';

export interface DemoGrantInput {
  body: TokenRequestBody;
  client: OAuthClient;
  ctx: AuditCtx;
}

export interface DemoTokenResponse {
  access_token: string;
  issued_token_type: string;
  token_type: 'Bearer';
  expires_in: number;
  scope: string;
}

const isDemoMarked = (metadata: unknown): boolean =>
  (metadata as { isDemo?: unknown } | null)?.isDemo === true;

interface PersonaRow {
  passwordHash: string | null;
  metadata: unknown;
  _count: { passkeys: number; oauthIdentities: number; wallets: number };
}

/**
 * Marked as this persona and holding no credential of any kind. A persona a
 * client declared is also marked with that client: one product's `agent` is
 * never another's.
 */
function isCredentiallessPersona(user: PersonaRow, persona: DemoPersona): boolean {
  const meta = user.metadata as { isDemo?: unknown; persona?: unknown; demoClient?: unknown } | null;
  const credentials = user._count.passkeys + user._count.oauthIdentities + user._count.wallets;
  const ofItsClient = persona.client === undefined ? meta?.demoClient === undefined : meta?.demoClient === persona.client;
  return !user.passwordHash && credentials === 0 && meta?.isDemo === true && meta.persona === persona.key && ofItsClient;
}

/**
 * The demo grant (demo-grant.ts): `demo:<persona>` → a read-only, two-hour
 * access token of that persona in the demo org, for a first-party
 * confidential client, while DEMO_GRANT_ENABLED is on (the default; "false"
 * turns it off). The persona is one the client may ask for: the family's
 * three, or the ones its registration declares
 * (organizations/demo-personas.ts). No refresh token and no
 * id_token ever: the response has no field for either, whatever the
 * request's scope says (offline_access included).
 */
@Injectable()
export class DemoGrantService {
  private readonly tokenMint: TokenMintService;

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    jwtService: JwtService,
    configService: ConfigService,
    private readonly settings: SettingsService,
    private readonly audit: OAuthAuditService,
    private readonly metrics: MetricsService,
    // Optional: unit fixtures build this service without it, and it then
    // mints over the JwtService it was given (TokenMintService.over).
    @Optional() tokenMint?: TokenMintService,
    // Optional for the same reason; without it only the address is limited.
    @Optional() private readonly budget?: DemoGrantBudget,
  ) {
    this.tokenMint = tokenMint ?? TokenMintService.over({ jwt: jwtService, config: configService, settings });
  }

  async issue(input: DemoGrantInput): Promise<DemoTokenResponse> {
    const { client, ctx } = input;
    const named = demoPersonaKey(input.body.subject_token);
    // The client has authenticated: its own budget is counted from here.
    await this.budget?.spend(client.clientId);
    try {
      const { persona, scopes } = this.assertAllowed(client, named);
      const user = await this.demoUser(persona);
      const response = this.sign({ ...user, persona: persona.key, client, scopes });
      this.metrics.tokensIssued.inc({ grant_type: 'token_exchange_demo' });
      await this.audit.record({
        event: 'token.issued.demo',
        clientId: client.clientId,
        sub: user.user.did,
        companyId: user.org.companyId,
        scopes,
        audience: client.clientId,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
        success: true,
        metadata: { persona: persona.key, expiresIn: DEMO_TOKEN_TTL_SECONDS },
      });
      return response;
    } catch (e: unknown) {
      if (!(e instanceof DemoRefused)) throw e;
      this.metrics.tokenFailures.inc({ grant_type: 'token_exchange_demo', reason: e.reason });
      await this.audit.record({
        event: 'token.failed.demo',
        clientId: client.clientId,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
        success: false,
        errorMessage: e.reason,
        metadata: { persona: named },
      });
      throw e.response;
    }
  }

  /** The flag, the client and the persona's key; returns what to grant. */
  private assertAllowed(client: OAuthClient, key: string | null): { persona: DemoPersona; scopes: string[] } {
    if (!this.settings.flag('DEMO_GRANT_ENABLED')) {
      throw new DemoRefused('disabled', demoInvalidGrant());
    }
    // isFirstParty already refuses a dcr_* client whatever its column says.
    const confidential = !client.isPublic && client.tokenEndpointAuthMethod !== 'none';
    if (!ConsentService.isFirstParty(client) || !confidential) {
      throw new DemoRefused('client_not_first_party', demoUnauthorizedClient());
    }
    const scopes = demoScopes(client.clientId);
    if (!scopes) throw new DemoRefused('client_no_scope', demoUnauthorizedClient());
    if (!key) throw new DemoRefused('unknown_persona', demoInvalidGrant());
    const offered = clientDemoPersonas(client);
    if (!offered) throw new DemoRefused('client_personas_invalid', demoInvalidGrant());
    const persona = offered.find((p) => p.key === key);
    if (!persona) {
      // Declared personas are the whole list; without a declaration the key is simply not one.
      throw new DemoRefused(client.demoPersonas == null ? 'unknown_persona' : 'persona_not_declared', demoInvalidGrant());
    }
    return { persona, scopes };
  }

  /**
   * The persona's user and its demo org, checked from the rows rather than
   * trusted from the name: the user is marked as that persona, holds no
   * credential, and is an active member of the one demo org, which is itself
   * marked `isDemo`. A real person who somehow got the address gets nothing.
   * A persona a client declared holds exactly the org role declared for it:
   * a membership row that says more is refused, not issued.
   */
  private async demoUser(persona: DemoPersona): Promise<{ user: User; org: Organization; role: string }> {
    const user = await findUserByEmail(this.prisma, persona.email, {
      include: {
        memberships: {
          where: { organizationId: DEMO_ORG_ID, status: 'active' },
          include: { organization: true },
        },
        _count: { select: { passkeys: true, oauthIdentities: true, wallets: true } },
      },
    });
    const membership = user?.memberships[0];
    if (
      !user ||
      !isCredentiallessPersona(user, persona) ||
      !membership ||
      membership.organization.id !== DEMO_ORG_ID ||
      !isDemoMarked(membership.organization.metadata) ||
      (persona.client !== undefined && membership.role !== persona.orgRole)
    ) {
      throw new DemoRefused('persona_not_demo', demoInvalidGrant());
    }
    return { user, org: membership.organization, role: membership.role };
  }

  /** The persona's token (tokens/demo-token-claims.ts) and the response that carries it. */
  private sign(input: {
    user: User;
    org: Organization;
    role: string;
    persona: string;
    client: OAuthClient;
    scopes: string[];
  }): DemoTokenResponse {
    return {
      access_token: this.tokenMint.demo(input),
      issued_token_type: DEMO_ISSUED_TOKEN_TYPE,
      token_type: 'Bearer',
      expires_in: DEMO_TOKEN_TTL_SECONDS,
      scope: input.scopes.join(' '),
    };
  }
}
