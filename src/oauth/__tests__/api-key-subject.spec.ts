import { ApiKeysService } from '../api-keys.service';
import { ADMIN_LEVEL_SCOPES } from '../admin-scopes';
import { supportedScopes } from '../oauth-scopes.registry';
import { REQUIRE_EMAIL_SINCE } from '../../auth/email-required';
import { REQUIRE_VERIFIED_EMAIL } from '../../auth/verified-email';
import { refusalMark } from '../../common/problem/refusal';
import { fakeSettings } from '../../common/settings/settings.test-fixture';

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

/**
 * An account under the e-mail hold gets no token until its address is
 * verified (or, for an account created without one, added). An API key is a
 * token that does not expire, so the hold covers it too: for the person the
 * key would name, and for the person issuing it.
 */
describe('API key: an account under the e-mail hold mints none', () => {
  const SINCE = '2026-12-01T00:00:00.000Z';
  const base = { disabledAt: null, lockoutUntil: null, failedLoginCount: 0 };
  const people: Record<string, Record<string, unknown>> = {
    verified: { ...base, email: 'a@example.com', emailVerified: true, passwordHash: 'hash' },
    unverified: { ...base, email: 'b@example.com', emailVerified: false, passwordHash: 'hash' },
    noAddress: { ...base, email: null, emailVerified: false, passwordHash: null, createdAt: new Date('2026-12-02T00:00:00Z') },
    noAddressBefore: { ...base, email: null, emailVerified: false, passwordHash: null, createdAt: new Date('2026-11-01T00:00:00Z') },
  };
  function build(env: Record<string, string> = {}) {
    const prisma = {
      organization: { findUnique: jest.fn(async () => ({ id: 'org1', companyId: 'acme' })) },
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          people[where.id] ? { id: where.id, ...people[where.id] } : null,
        ),
      },
      membership: { findUnique: jest.fn(async () => ({ status: 'active' })) },
      oAuthIdentity: { findFirst: jest.fn(async () => null) },
      apiKey: { create: jest.fn(async ({ data }: { data: object }) => ({ id: 'k1', ...data })) },
    };
    const settings = fakeSettings({ [REQUIRE_EMAIL_SINCE]: SINCE, ...env });
    return { service: new ApiKeysService(prisma as never, settings), prisma };
  }
  const plain = supportedScopes().find((s) => !ADMIN_LEVEL_SCOPES.includes(s) && s !== 'admin') as string;
  const input = { name: 'k', companyId: 'acme', audience: 'api', scopes: [plain] };
  const refused = async (run: Promise<unknown>): Promise<unknown> =>
    run.then(
      () => {
        throw new Error('a key was issued');
      },
      (e: unknown) => e,
    );

  it.each([
    ['a password account whose address is not verified', 'unverified'],
    ['an account created without an address', 'noAddress'],
  ])('names no %s', async (_name, who) => {
    const { service, prisma } = build();
    const e = await refused(service.issue({ ...input, userId: who }));
    expect(e).toMatchObject({ status: 400, message: 'userId must have a verified e-mail address' });
    expect(refusalMark(e)).toMatchObject({ code: 'email_unverified' });
    expect(prisma.apiKey.create).not.toHaveBeenCalled();
  });

  it.each([
    ['a password account whose address is not verified', 'unverified'],
    ['an account created without an address', 'noAddress'],
  ])('is not issued by %s, for itself or for the organisation', async (_name, who) => {
    const { service, prisma } = build();
    for (const key of [input, { ...input, userId: 'verified' }]) {
      const e = await refused(service.issue({ ...key, issuedByUserId: who }));
      expect(e).toMatchObject({ status: 400 });
      expect(refusalMark(e)).toMatchObject({ code: 'email_unverified' });
    }
    expect(prisma.apiKey.create).not.toHaveBeenCalled();
  });

  it('is issued by and for accounts the hold does not cover', async () => {
    const { service } = build();
    await expect(
      service.issue({ ...input, userId: 'verified', issuedByUserId: 'verified' }),
    ).resolves.toMatchObject({ rawKey: expect.stringMatching(/^ik_/) });
    // Created before the rule's line: nothing is taken from it.
    await expect(
      service.issue({ ...input, userId: 'noAddressBefore', issuedByUserId: 'noAddressBefore' }),
    ).resolves.toBeDefined();
  });

  it('follows the settings that turn the two rules off', async () => {
    const off = build({ [REQUIRE_VERIFIED_EMAIL]: 'false', SIGNUP_REQUIRE_EMAIL_FOR_TOKENS: 'false' });
    await expect(off.service.issue({ ...input, userId: 'unverified' })).resolves.toBeDefined();
    await expect(off.service.issue({ ...input, issuedByUserId: 'noAddress' })).resolves.toBeDefined();
  });

  it('without settings to ask, the verified-address rule is on', async () => {
    const prisma = build().prisma;
    const service = new ApiKeysService(prisma as never);
    await expect(service.issue({ ...input, userId: 'unverified' })).rejects.toThrow('verified e-mail');
  });
});
