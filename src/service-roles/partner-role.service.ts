import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { changeWithSecurityEvents, type ChangeTx } from '../security-events/must-write';
import type { SecurityEvent } from '../security-events/catalogue';
import { emailMatches } from '../common/email-identity';
import {
  PARTNER_ROLE_SCOPE,
  type PartnerRoleCaller,
  type PartnerRoleInput,
  type PartnerRoleView,
  PartnerRoleRefusal,
  partnerRolesOf,
  rolesAfter,
  sameRoles,
  storedRoles,
} from './partner-role';

const USER_SELECT = { id: true, did: true, metadata: true, updatedAt: true } as const;
/** A concurrent write to the same row moved updatedAt: read again, this many times. */
const ATTEMPTS = 3;

type UserRow = { id: string; did: string | null; metadata: unknown; updatedAt: Date };

/**
 * The database side of the partner role door (rules in partner-role.ts).
 * Writes users.metadata.roles of one account and nothing else.
 */
@Injectable()
export class PartnerRoleService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly audit?: OAuthAuditService,
  ) {}

  async apply(caller: PartnerRoleCaller, input: PartnerRoleInput): Promise<PartnerRoleView> {
    try {
      for (let attempt = 1; ; attempt++) {
        const user = await this.findByEmail(input.email);
        const before = storedRoles(user.metadata);
        const after = rolesAfter(before, input.code, input.action);
        const changed = !sameRoles(before, after);
        if (changed && !(await this.change(caller, input, { user, before, after }))) {
          if (attempt < ATTEMPTS) continue;
          throw new PartnerRoleRefusal(409, 'conflict', 'The account changed meanwhile; try again');
        }
        await this.record(caller, input, { sub: user.did, changed });
        return { userId: user.id, roles: partnerRolesOf(after), changed };
      }
    } catch (err) {
      if (err instanceof PartnerRoleRefusal)
        await this.record(caller, input, { refused: err.code });
      throw err;
    }
  }

  /** Rule 2: one account with this verified address, case-insensitive. */
  private async findByEmail(email: string): Promise<UserRow> {
    // Compared as text (common/email-identity.ts): `_` and `%` in an address match themselves only.
    const ids = (await emailMatches(this.prisma, email)).map((m) => m.id);
    const rows = await this.prisma.user.findMany({
      where: { id: { in: ids }, emailVerified: true },
      select: USER_SELECT,
      take: 2,
    });
    if (rows.length === 0) {
      throw new PartnerRoleRefusal(404, 'no-account', 'No account has this verified email');
    }
    if (rows.length > 1) {
      throw new PartnerRoleRefusal(
        409,
        'ambiguous-account',
        'More than one account has this email',
      );
    }
    return rows[0]!;
  }

  /**
   * The write and its security event in one transaction (must-write.ts): a
   * role that cannot be recorded is not granted or taken. False when a
   * concurrent write won, and then nothing was written at all.
   */
  private change(
    caller: PartnerRoleCaller,
    input: PartnerRoleInput,
    roles: { user: UserRow; before: string[]; after: string[] },
  ): Promise<boolean> {
    const event: SecurityEvent = {
      event: 'privilege.service_role_changed',
      actor: { kind: 'machine', clientId: caller.clientId },
      clientId: caller.clientId,
      subjectUserId: roles.user.id,
      details: {
        door: 'partner_role',
        change: input.action,
        partnerCode: input.code,
        old: partnerRolesOf(roles.before),
        new: partnerRolesOf(roles.after),
      },
    };
    return changeWithSecurityEvents(
      this.prisma,
      (tx) => this.write(tx, roles.user, roles.after),
      (written) => (written ? [event] : []),
    );
  }

  /**
   * Rule 4: metadata.roles only, every other key kept. Conditional on the
   * row's updatedAt, so a write that raced this one (an admin edit, another
   * grant) is never overwritten with a stale copy of the metadata.
   */
  private async write(tx: ChangeTx, user: UserRow, roles: string[]): Promise<boolean> {
    const metadata =
      user.metadata && typeof user.metadata === 'object' && !Array.isArray(user.metadata)
        ? (user.metadata as Record<string, unknown>)
        : {};
    const res = await tx.user.updateMany({
      where: { id: user.id, updatedAt: user.updatedAt },
      data: { metadata: { ...metadata, roles } as Prisma.InputJsonValue },
    });
    return res.count === 1;
  }

  /**
   * One audit row per call: success without `refused`, else the refusal code.
   * No email in it. A call that changed a role has its security event
   * already (`change`); a refusal or a call that changed nothing gets a
   * best-effort one from the audit mapping.
   */
  private record(
    caller: PartnerRoleCaller,
    input: PartnerRoleInput,
    outcome: { sub?: string | null; changed?: boolean; refused?: string },
  ) {
    const audit = this.audit;
    if (!audit) return Promise.resolve();
    const row = {
      event: 'service.user.partner_role',
      clientId: caller.clientId,
      sub: outcome.sub ?? null,
      scopes: [PARTNER_ROLE_SCOPE],
      success: !outcome.refused,
      errorMessage: outcome.refused ?? null,
      metadata: {
        action: input.action,
        code: input.code,
        ...(outcome.changed === undefined ? {} : { changed: outcome.changed }),
      },
    };
    return outcome.changed ? audit.recordRow(row) : audit.record(row);
  }
}
