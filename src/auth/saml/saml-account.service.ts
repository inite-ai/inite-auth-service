import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { IdentityService } from '../../identity/identity.service';
import { assertAccountActive } from '../../account/account-state';
import { resolveAdminScope } from '../../admin/admin-scope';
import { logAccountCreated } from '../../common/signup/account-created';
import type { NormalizedProfile } from '../federation/contracts/normalized-profile';
import { refusal } from '../../common/problem/refusal';
import { emailTaken, findUserByEmail, normaliseEmail } from '../../common/email-identity';

/**
 * Which account a SAML assertion signs in.
 *
 * A connection belongs to one tenant and carries that tenant's certificate,
 * so what it asserts is the tenant's word and reaches the tenant's people
 * only:
 *  - an account already linked to this connection, or one whose address the
 *    assertion names, is signed in only while it is an active member of the
 *    connection's organisation;
 *  - a platform operator is never signed in or linked this way;
 *  - an address the assertion names for the first time opens a new account
 *    that is a member of the organisation. Its address is NOT marked
 *    verified: the tenant's identity provider has not proven it to this
 *    server, and the owner's own proof later starts from a clean account.
 */
@Injectable()
export class SamlAccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityService,
  ) {}

  async resolve(
    connection: { companyId: string },
    profile: NormalizedProfile,
  ): Promise<{ id: string }> {
    const org = await this.prisma.organization.findUnique({
      where: { companyId: connection.companyId },
      select: { id: true },
    });
    if (!org) throw refused();

    const where = {
      provider_providerSubject: { provider: profile.provider, providerSubject: profile.subject },
    };
    const linked = await this.prisma.oAuthIdentity.findUnique({ where, include: { user: true } });
    if (linked) {
      await this.assertTenantAccount(linked.user, org.id);
      await this.prisma.oAuthIdentity.update({ where: { id: linked.id }, data: snapshot(profile) });
      return { id: linked.user.id };
    }

    const byEmail = profile.email
      ? await findUserByEmail(this.prisma, profile.email)
      : null;
    if (byEmail) {
      await this.assertTenantAccount(byEmail, org.id);
      await this.link(byEmail.id, profile);
      return { id: byEmail.id };
    }
    // Accounts that have the address in other spellings only: none is linked and no further one is made.
    if (profile.email && (await emailTaken(this.prisma, profile.email))) throw refused();

    const user = await this.identity.createIdentity(
      profile.email ?? undefined,
      profile.displayName ?? undefined,
    );
    logAccountCreated({ door: 'saml', userId: user.id, contactProven: Boolean(profile.email) });
    await this.prisma.membership.create({
      data: { userId: user.id, organizationId: org.id, role: 'member', status: 'active' },
    });
    await this.link(user.id, profile);
    return { id: user.id };
  }

  private async assertTenantAccount(
    user: Parameters<typeof assertAccountActive>[0] & { id: string; metadata?: unknown },
    organizationId: string,
  ): Promise<void> {
    assertAccountActive(user);
    // Any admin scope, platform-wide or scoped: neither is reached by a tenant's assertion.
    if (resolveAdminScope({ metadata: user.metadata as Record<string, unknown> | null }))
      throw refused();
    const membership = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId: user.id, organizationId } },
      select: { status: true },
    });
    if (membership?.status !== 'active') throw refused();
  }

  private async link(userId: string, profile: NormalizedProfile): Promise<void> {
    await this.prisma.oAuthIdentity.create({
      data: {
        userId,
        provider: profile.provider,
        providerSubject: profile.subject,
        ...snapshot(profile),
      },
    });
  }
}

const refused = (): ForbiddenException =>
  refusal(new ForbiddenException('This account cannot sign in through this connection'), 'forbidden');

function snapshot(profile: NormalizedProfile) {
  return {
    email: profile.email && normaliseEmail(profile.email),
    // The tenant's assertion, recorded as such on the identity row only.
    emailVerified: profile.emailVerified,
    displayName: profile.displayName,
    avatarUrl: profile.avatarUrl,
    profile: profile.raw as object,
  };
}
