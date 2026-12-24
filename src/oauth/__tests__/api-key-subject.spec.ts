import { ApiKeysService } from '../api-keys.service';
import { ADMIN_LEVEL_SCOPES } from '../admin-scopes';
import { supportedScopes } from '../oauth-scopes.registry';

/**
 * A key issued for a person answers introspection as that person inside the
 * key's tenant, so the person must be an active member of it; admin-level
 * scopes on a key are a platform operator's to hand out.
 */
describe('API key: who it may name and what it may hold', () => {
  const user = { id: 'u1', disabledAt: null, passwordHash: null, lockoutUntil: null, failedLoginCount: 0 };
  function build(membership: { status: string } | null, row: Record<string, unknown> = user) {
    const prisma = {
      organization: { findUnique: jest.fn(async () => ({ id: 'org1', companyId: 'acme' })) },
      user: { findUnique: jest.fn(async () => row) },
      membership: { findUnique: jest.fn(async () => membership) },
      apiKey: { create: jest.fn(async ({ data }: { data: object }) => ({ id: 'k1', ...data })) },
    };
    return { service: new ApiKeysService(prisma as never), prisma };
  }
  const plain = supportedScopes().find((s) => !ADMIN_LEVEL_SCOPES.includes(s) && s !== 'admin') as string;
  const input = { name: 'k', companyId: 'acme', audience: 'api', scopes: [plain], userId: 'u1' };

  it('refuses a person who is not a member of the tenant', async () => {
    const { service, prisma } = build(null);
    await expect(service.issue(input)).rejects.toThrow('active member');
    expect(prisma.apiKey.create).not.toHaveBeenCalled();
  });

  it('refuses a suspended member and a disabled account', async () => {
    await expect(build({ status: 'suspended' }).service.issue(input)).rejects.toThrow('active member');
    const disabled = build({ status: 'active' }, { ...user, disabledAt: new Date() });
    await expect(disabled.service.issue(input)).rejects.toThrow('active member');
  });

  it('issues for an active member', async () => {
    const { service, prisma } = build({ status: 'active' });
    await expect(service.issue(input)).resolves.toMatchObject({ rawKey: expect.stringMatching(/^ik_/) });
    expect(prisma.apiKey.create).toHaveBeenCalled();
  });

  it('admin-level scopes: a platform operator only', async () => {
    const elevated = { ...input, userId: undefined, scopes: [ADMIN_LEVEL_SCOPES[0] as string] };
    const scoped = build({ status: 'active' });
    await expect(scoped.service.issue(elevated)).rejects.toThrow('Only a platform operator');
    expect(scoped.prisma.apiKey.create).not.toHaveBeenCalled();
    await expect(build(null).service.issue({ ...elevated, byPlatformOperator: true })).resolves.toBeDefined();
  });
});
