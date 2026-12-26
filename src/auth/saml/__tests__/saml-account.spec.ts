import { GUARDS_METADATA } from '@nestjs/common/constants';
import { SamlAccountService } from '../saml-account.service';
import { SamlAdminController } from '../saml-admin.controller';
import { SuperadminGuard } from '../../guards/superadmin.guard';
import { emailLookup } from '../../../common/email-identity.test-fixture';

/**
 * A SAML connection belongs to one tenant: it signs in and links members of
 * that tenant's organisation only, never a platform operator, and only a
 * platform operator creates or deletes a connection.
 */
describe('a tenant SAML connection reaches its own tenant only', () => {
  const profile = {
    provider: 'saml:acme',
    subject: 'nameid-1',
    email: 'person@example.com',
    emailVerified: true,
    displayName: 'P',
    avatarUrl: null,
    raw: {},
  };
  const active = { disabledAt: null, passwordHash: null, lockoutUntil: null, failedLoginCount: 0 };

  function build(opts: {
    linked?: Record<string, unknown> | null;
    byEmail?: Record<string, unknown> | null;
    membership?: { status: string } | null;
    org?: { id: string } | null;
  }) {
    const prisma = {
      organization: { findUnique: jest.fn(async () => (opts.org === undefined ? { id: 'org-acme' } : opts.org)) },
      oAuthIdentity: {
        findUnique: jest.fn(async () => (opts.linked ? { id: 'i1', user: opts.linked } : null)),
        update: jest.fn(async () => ({})),
        create: jest.fn(async () => ({})),
      },
      $queryRaw: emailLookup(),
      user: { findUnique: jest.fn(async () => opts.byEmail ?? null), update: jest.fn() },
      membership: { findUnique: jest.fn(async () => opts.membership ?? null), create: jest.fn(async () => ({})) },
    };
    const identity = { createIdentity: jest.fn(async () => ({ id: 'new-user', emailVerified: false })) };
    const service = new SamlAccountService(prisma as never, identity as never);
    return { service, prisma, identity };
  }
  const REFUSED = 'cannot sign in through this connection';

  it('an address of an account outside the tenant is neither signed in nor linked', async () => {
    const { service, prisma } = build({ byEmail: { id: 'outsider', ...active }, membership: null });
    await expect(service.resolve({ companyId: 'acme' }, profile)).rejects.toThrow(REFUSED);
    expect(prisma.oAuthIdentity.create).not.toHaveBeenCalled();
    expect(prisma.membership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId_organizationId: { userId: 'outsider', organizationId: 'org-acme' } } }),
    );
  });

  it.each([{ isSuperadmin: true }, { isAdmin: true, companyId: 'other' }])('an account that administers (%j) is refused even as a member', async (metadata) => {
    const operator = { id: 'op', metadata, ...active };
    const byEmail = build({ byEmail: operator, membership: { status: 'active' } });
    await expect(byEmail.service.resolve({ companyId: 'acme' }, profile)).rejects.toThrow(REFUSED);
    const linked = build({ linked: operator, membership: { status: 'active' } });
    await expect(linked.service.resolve({ companyId: 'acme' }, profile)).rejects.toThrow(REFUSED);
    expect(byEmail.prisma.oAuthIdentity.create).not.toHaveBeenCalled();
  });

  it('a linked account that left the organisation, or is suspended in it, is refused', async () => {
    const gone = build({ linked: { id: 'u1', ...active }, membership: null });
    await expect(gone.service.resolve({ companyId: 'acme' }, profile)).rejects.toThrow(REFUSED);
    const suspended = build({ linked: { id: 'u1', ...active }, membership: { status: 'suspended' } });
    await expect(suspended.service.resolve({ companyId: 'acme' }, profile)).rejects.toThrow(REFUSED);
  });

  it('a disabled account is refused', async () => {
    const { service } = build({ linked: { id: 'u1', ...active, disabledAt: new Date() }, membership: { status: 'active' } });
    await expect(service.resolve({ companyId: 'acme' }, profile)).rejects.toThrow('Invalid credentials');
  });

  it('an active member is signed in and linked, without the address being marked verified', async () => {
    const { service, prisma } = build({ byEmail: { id: 'member', emailVerified: false, ...active }, membership: { status: 'active' } });
    await expect(service.resolve({ companyId: 'acme' }, profile)).resolves.toEqual({ id: 'member' });
    expect(prisma.oAuthIdentity.create).toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('a new address opens an unverified account that is a member of the organisation', async () => {
    const { service, prisma, identity } = build({});
    await expect(service.resolve({ companyId: 'acme' }, profile)).resolves.toEqual({ id: 'new-user' });
    expect(identity.createIdentity).toHaveBeenCalledWith('person@example.com', 'P');
    expect(prisma.membership.create).toHaveBeenCalledWith({
      data: { userId: 'new-user', organizationId: 'org-acme', role: 'member', status: 'active' },
    });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('a connection whose organisation does not exist signs nobody in', async () => {
    const { service } = build({ org: null });
    await expect(service.resolve({ companyId: 'ghost' }, profile)).rejects.toThrow(REFUSED);
  });

  it('creating and deleting a connection is for platform operators', () => {
    for (const handler of [SamlAdminController.prototype.create, SamlAdminController.prototype.remove]) {
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(SuperadminGuard);
    }
  });
});
