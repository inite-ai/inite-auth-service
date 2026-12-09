import { Injectable } from '@nestjs/common';
import { AppOrgsCore, ORG_SELECT } from './app-orgs-core.service';
import {
  type AppOrgsCaller,
  AppOrgRefusal,
  hashInviteToken,
  newInviteToken,
  orgViewOf,
  ownedBy,
} from './app-orgs';
import type { AcceptInput, InviteInput } from './app-orgs.input';
import { MEMBERS_MANAGE, assertMay, assertMayHandle } from './app-orgs-actor';
import type { MembershipView } from './app-org-members.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const INVITE_SELECT = {
  id: true,
  email: true,
  role: true,
  expiresAt: true,
  invitedBy: true,
  acceptedAt: true,
  revokedAt: true,
} as const;

export interface IssuedInvite {
  id: string;
  /** The raw token: in this answer only, never stored, never shown again. */
  token: string;
  expiresAt: string;
}
export interface InviteView {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
  invitedBy: string | null;
}

const noInvite = () => new AppOrgRefusal(404, 'invite_not_found', 'No such invite');

/** Invites into app orgs (rule 8 of app-orgs.ts). Auth never mails them. */
@Injectable()
export class AppOrgInvitesService {
  constructor(private readonly core: AppOrgsCore) {}

  /** POST /:slug/invites: the token is in this answer and nowhere else. */
  create(caller: AppOrgsCaller, slug: string, input: InviteInput): Promise<IssuedInvite> {
    const actor = caller.actor ?? null;
    const metadata: Record<string, unknown> = { slug, role: input.role, ttlDays: input.ttlDays };
    return this.core.audited(caller, { event: 'invite_create', metadata }, async () => {
      const org = await this.core.ownedOrg(caller, slug);
      await this.core.assertRole(org.id, input.role);
      if (actor) await this.assertActor(org.id, actor, input.role);
      const { token, tokenHash } = newInviteToken();
      const row = await this.core.prisma.orgInvite.create({
        data: {
          organizationId: org.id,
          email: input.email,
          role: input.role,
          tokenHash,
          invitedBy: input.invitedBy,
          expiresAt: new Date(Date.now() + input.ttlDays * DAY_MS),
        },
        select: { id: true, expiresAt: true },
      });
      metadata.inviteId = row.id;
      return { id: row.id, token, expiresAt: row.expiresAt.toISOString() };
    });
  }

  /** GET /:slug/invites: pending ones (not accepted, not revoked, not expired). */
  async pending(caller: AppOrgsCaller, slug: string): Promise<InviteView[]> {
    const org = await this.core.ownedOrg(caller, slug);
    const rows = await this.core.prisma.orgInvite.findMany({
      where: {
        organizationId: org.id,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: INVITE_SELECT,
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      role: r.role,
      expiresAt: r.expiresAt.toISOString(),
      invitedBy: r.invitedBy,
    }));
  }

  /** DELETE /:slug/invites/:id: revoke. Already revoked: nothing to do; accepted: invite_used. */
  async revoke(caller: AppOrgsCaller, slug: string, id: string): Promise<void> {
    const actor = caller.actor ?? null;
    const metadata = { slug, inviteId: id };
    await this.core.audited(caller, { event: 'invite_revoke', metadata }, async () => {
      const org = await this.core.ownedOrg(caller, slug);
      const invite = await this.core.prisma.orgInvite.findFirst({
        where: { id, organizationId: org.id },
        select: INVITE_SELECT,
      });
      if (!invite) throw noInvite();
      if (actor) await this.assertActor(org.id, actor, invite.role);
      if (invite.acceptedAt) throw new AppOrgRefusal(409, 'invite_used', 'Already accepted');
      if (invite.revokedAt) return;
      const done = await this.core.prisma.orgInvite.updateMany({
        where: { id, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (done.count !== 1) throw new AppOrgRefusal(409, 'invite_used', 'Already accepted');
    });
  }

  /**
   * POST /invites/accept: the person with DID `sub` joins with the invite's
   * role, if their verified email is the invite's. The invite is marked
   * accepted and the membership written in one transaction, conditional on
   * the invite still being pending, so a token is never used twice.
   */
  accept(caller: AppOrgsCaller, input: AcceptInput): Promise<MembershipView> {
    const metadata: Record<string, unknown> = {};
    return this.core.audited(
      caller,
      { event: 'invite_accept', sub: input.sub, metadata },
      async () => {
        const invite = await this.pendingByToken(caller, input.token);
        Object.assign(metadata, { slug: invite.organization.slug, inviteId: invite.id });
        const user = await this.core.userByDid(input.sub);
        if (!user.emailVerified || !user.email) {
          throw new AppOrgRefusal(403, 'email_unverified', 'This person has no verified email');
        }
        if (user.email.trim().toLowerCase() !== invite.email) {
          throw new AppOrgRefusal(403, 'email_mismatch', 'The invite is for another email');
        }
        const org = invite.organization;
        const now = new Date();
        const row = await this.core.inOrgLock(org.id, async (tx) => {
          const marked = await tx.orgInvite.updateMany({
            where: { id: invite.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
            data: { acceptedBy: input.sub, acceptedAt: now },
          });
          if (marked.count !== 1) throw new AppOrgRefusal(409, 'invite_used', 'Already used');
          await this.core.assertRole(org.id, invite.role, tx);
          return this.core.writeMembership(tx, {
            orgId: org.id,
            userId: user.id,
            role: invite.role,
          });
        });
        const view = orgViewOf(org);
        return { id: view.id, slug: view.slug, tenantId: view.tenantId, role: row.role };
      },
    );
  }

  /**
   * Rule 10 for an invite: inviting someone, or taking the invite back, is a
   * change to who is in the org with that role. The accepting person needs no
   * right of their own: the invite carries the inviter's.
   */
  private async assertActor(orgId: string, did: string, role: string): Promise<void> {
    const actor = await this.core.actorIn(orgId, did);
    assertMay(actor, MEMBERS_MANAGE);
    assertMayHandle(actor, await this.core.grantOf(orgId, role));
  }

  /** The caller's pending invite with this token, else the reason it is not. */
  private async pendingByToken(caller: AppOrgsCaller, token: string) {
    const invite = await this.core.prisma.orgInvite.findUnique({
      where: { tokenHash: hashInviteToken(token) },
      select: { ...INVITE_SELECT, organization: { select: ORG_SELECT } },
    });
    // Another client's invite, or a revoked one, is no invite at all to this caller.
    if (!invite || !ownedBy(invite.organization, caller.clientId) || invite.revokedAt) {
      throw noInvite();
    }
    if (invite.acceptedAt) throw new AppOrgRefusal(409, 'invite_used', 'Already used');
    if (invite.expiresAt.getTime() <= Date.now()) {
      throw new AppOrgRefusal(410, 'invite_expired', 'This invite has expired');
    }
    return invite;
  }
}
