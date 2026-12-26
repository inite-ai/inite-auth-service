import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { ConflictException } from '@nestjs/common';
import { IdentityService } from '../identity.service';
import { IdentityEmailService } from '../identity-email.service';
import { EmailAttachService } from '../email-attach.service';
import { ChangeEmailDto } from '../dto/change-email.dto';
import { mailedTokenHash } from '../pending-email-change';
import { ScimUsersService } from '../../scim/scim-users.service';
import { AdminService } from '../../admin/admin.service';
import { UnverifiedAccountsService } from '../../account/unverified-accounts.service';
import { MailBudgetService } from '../../common/mail-budget/mail-budget.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { fakeSignupPolicy } from '../../common/signup/signup-policy.test-fixture';
import { openMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { withChangeTransaction } from '../../security-events/security-events.test-fixture';
import { usersTable, type StoredUser } from '../../common/email-identity.test-fixture';

/**
 * The places that write an address or ask whether one is free: a new
 * account, a change of address, a first address, a directory's
 * provisioning, an operator's edit. An address that differs from a stored
 * one by case only is the stored one: it opens no second account and is not
 * free, and what is written is in lower case.
 */
const SPELLINGS: Array<[string, string]> = [
  ['user@example.com', 'User@Example.com'],
  ['User@Example.com', 'user@example.com'],
];
const TWINS = [{ email: 'User@Example.com' }, { email: 'USER@Example.com' }];

function identityOver(table: ReturnType<typeof usersTable>) {
  let n = 0;
  const did = { generateDid: async () => ({ did: `did:key:new${++n}`, publicKey: 'k' }) };
  return new IdentityService(table.prisma as never, did as never, {} as never);
}

describe('a new account', () => {
  it('has its address in lower case, and none when none is given', async () => {
    const table = usersTable();
    const identity = identityOver(table);
    await identity.createIdentity(' New@Example.COM ', 'N');
    await identity.createIdentity();
    expect(table.rows.map((r) => r.email)).toEqual(['new@example.com', undefined]);
  });

  it.each(SPELLINGS)(
    'is refused like a second row when %s is stored and %s is asked',
    async (stored, asked) => {
      const table = usersTable([{ email: stored }]);
      await expect(identityOver(table).createIdentity(asked)).rejects.toMatchObject({
        code: 'P2002',
      });
      expect(table.rows).toHaveLength(1);
    },
  );

  it('is found afterwards by any spelling', async () => {
    const table = usersTable([{ email: 'User@Example.com' }]);
    await expect(identityOver(table).getIdentityByEmail('USER@EXAMPLE.COM')).resolves.toMatchObject(
      { id: 'u1' },
    );
  });
});

describe('a change of address', () => {
  function build(seed: Array<Partial<StoredUser>>) {
    const table = usersTable(seed);
    const updateMany = jest.fn(
      async ({ where, data }: { where: { id: string }; data: Partial<StoredUser> }) => {
        const row = table.rows.find((r) => r.id === where.id);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    );
    const prisma = {
      ...table.prisma,
      user: { ...table.user, updateMany, findFirst: jest.fn(async () => null) },
    };
    const mail = {
      sendEmailChangeVerification: jest.fn(async () => true),
      sendEmailChangeNotice: jest.fn(async () => true),
      sendAlreadyRegistered: jest.fn(async () => true),
    };
    const service = new IdentityEmailService(
      prisma as never,
      mail as never,
      { get: () => 'https://login.example' } as never,
      {} as never,
      { endSessions: jest.fn(async () => undefined), proveEmail: async () => true } as never,
      fakeSignupPolicy(),
      openMailBudget(),
      {
        countChangeRequest: async () => undefined,
        codeIssued: async () => undefined,
        wrongCode: async () => undefined,
      } as never,
    );
    return { service, table, mail };
  }
  const me = { email: 'me@example.com' };

  it('the request body is read in lower case', () => {
    expect(
      plainToInstance(ChangeEmailDto, { newEmail: ' New@Example.COM ', password: 'p' }).newEmail,
    ).toBe('new@example.com');
  });

  it.each(SPELLINGS)(
    'to an address stored as %s, asked as %s, gets no link: the address is taken',
    async (stored, asked) => {
      const { service, table, mail } = build([me, { email: stored }]);
      await service.requestEmailChange('u1', asked, '');
      await new Promise((resolve) => setImmediate(resolve));
      expect(table.rows[0]?.pendingEmailTokenHash).toBeNull();
      expect(mail.sendEmailChangeVerification).not.toHaveBeenCalled();
    },
  );

  it('to a third spelling of two twins gets no link: the address is taken', async () => {
    const { service, table, mail } = build([me, ...TWINS]);
    await service.requestEmailChange('u1', 'user@example.com', '');
    await new Promise((resolve) => setImmediate(resolve));
    expect(table.rows[0]?.pendingEmailTokenHash).toBeNull();
    expect(mail.sendEmailChangeVerification).not.toHaveBeenCalled();
  });

  it('to a free address waits in lower case, with a link', async () => {
    const { service, table, mail } = build([me]);
    await service.requestEmailChange('u1', 'New@Example.COM', '');
    await new Promise((resolve) => setImmediate(resolve));
    expect(table.rows[0]?.pendingEmail).toBe('new@example.com');
    expect(table.rows[0]?.pendingEmailTokenHash).toEqual(expect.any(String));
    expect(mail.sendEmailChangeVerification).toHaveBeenCalledTimes(1);
  });

  it('completes in lower case, and not onto an address another account took in another case meanwhile', async () => {
    const pending = {
      pendingEmailTokenHash: mailedTokenHash('tok'),
      pendingEmailExpires: new Date(Date.now() + 60_000),
    };
    const free = build([{ ...me, ...pending, pendingEmail: 'New@Example.COM' }]);
    free.table.user.findUnique.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) =>
        where.pendingEmailTokenHash ? (free.table.rows[0] ?? null) : null,
    );
    await free.service.verifyEmail('tok', { sessionUserId: 'u1' });
    expect(free.table.rows[0]?.email).toBe('new@example.com');

    const taken = build([
      { ...me, ...pending, pendingEmail: 'new@example.com' },
      { email: 'New@Example.com' },
    ]);
    taken.table.user.findUnique.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) =>
        where.pendingEmailTokenHash ? (taken.table.rows[0] ?? null) : null,
    );
    await expect(taken.service.verifyEmail('tok', { sessionUserId: 'u1' })).rejects.toThrow(
      'Email is already in use',
    );
    expect(taken.table.rows[0]?.email).toBe('me@example.com');
  });
});

describe('a first address for an account that has none', () => {
  function build(seed: Array<Partial<StoredUser>>) {
    const table = usersTable([{ email: null }, ...seed]);
    const mail = {
      sendEmailChangeVerification: jest.fn(async () => true),
      sendAlreadyRegistered: jest.fn(async () => true),
    };
    const service = new EmailAttachService(
      table.prisma as never,
      mail as never,
      { get: () => 'https://auth.example' } as never,
      fakeSettings({}),
      fakeSignupPolicy(),
      openMailBudget(),
      { countChangeRequest: async () => undefined, codeIssued: async () => undefined } as never,
    );
    return { service, table, mail };
  }

  it.each(SPELLINGS)(
    'stored as %s, asked as %s: nothing waits and the owner is told',
    async (stored, asked) => {
      const { service, table, mail } = build([{ email: stored }]);
      await service.request('u1', asked);
      expect(table.rows[0]?.pendingEmail).toBeUndefined();
      expect(mail.sendAlreadyRegistered).toHaveBeenCalledTimes(1);
      expect(mail.sendEmailChangeVerification).not.toHaveBeenCalled();
    },
  );

  it('a free address waits in lower case', async () => {
    const { service, table } = build([]);
    await service.request('u1', 'New@Example.COM');
    expect(table.rows[0]?.pendingEmail).toBe('new@example.com');
  });
});

describe("a directory's provisioning (SCIM)", () => {
  function build(seed: Array<Partial<StoredUser>>) {
    const table = usersTable(seed);
    const membership = {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: { userId: string } }) => ({
        id: 'm1',
        externalId: null,
        ...data,
      })),
    };
    const prisma = {
      ...table.prisma,
      organization: { findUnique: async () => ({ id: 'org-1', companyId: 'co-1' }) },
      membership,
    };
    const service = new ScimUsersService(prisma as never, identityOver(table), {
      emit: jest.fn(),
    } as never);
    return { service, table, membership };
  }

  it.each(SPELLINGS)(
    'stored as %s, userName %s: the member is that account, and no other is made',
    async (stored, userName) => {
      const { service, table, membership } = build([{ email: stored }]);
      const created = await service.createUser('co-1', { userName }, 'https://auth.example');
      expect(created.id).toBe('u1');
      expect(membership.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 'u1' }),
      });
      expect(table.rows).toHaveLength(1);
    },
  );

  it('a new userName is stored in lower case', async () => {
    const { service, table } = build([]);
    const created = await service.createUser(
      'co-1',
      { userName: 'New@Example.COM' },
      'https://auth.example',
    );
    expect([table.rows[0]?.email, created.userName]).toEqual([
      'new@example.com',
      'new@example.com',
    ]);
  });

  it('a third spelling of two twins is a conflict: neither is provisioned and none is made', async () => {
    const { service, table, membership } = build(TWINS);
    await expect(
      service.createUser('co-1', { userName: 'user@example.com' }, 'https://auth.example'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(table.rows).toHaveLength(2);
    expect(membership.create).not.toHaveBeenCalled();
  });
});

describe("an operator's edit of an address", () => {
  function build(seed: Array<Partial<StoredUser>>) {
    const table = usersTable(seed);
    const prisma = withChangeTransaction({
      ...table.prisma,
      user: { ...table.user, count: jest.fn(async () => 2) },
    });
    return { service: new AdminService(prisma as never, {} as never), table };
  }

  it('is stored in lower case', async () => {
    const { service, table } = build([{ email: 'me@example.com' }]);
    await service.updateUser('u1', { email: 'New@Example.COM' });
    expect(table.rows[0]?.email).toBe('new@example.com');
  });

  it.each(SPELLINGS)(
    'onto an address another account has as %s, typed %s, is refused like a second row',
    async (stored, typed) => {
      const { service, table } = build([{ email: 'me@example.com' }, { email: stored }]);
      await expect(service.updateUser('u1', { email: typed })).rejects.toMatchObject({
        code: 'P2002',
      });
      expect(table.rows[0]?.email).toBe('me@example.com');
    },
  );

  it('an edit that repeats the address a twin already has leaves it as stored', async () => {
    const { service, table } = build(TWINS);
    await service.updateUser('u1', { email: 'User@Example.com', name: 'N' });
    expect(table.rows[0]).toMatchObject({ email: 'User@Example.com', name: 'N' });
  });
});

describe('what is asked about a mailbox', () => {
  it.each(SPELLINGS)(
    'mail to %s typed as %s goes to a proven address, uncounted',
    async (stored, typed) => {
      const table = usersTable([{ email: stored, emailVerified: true }]);
      const budget = new MailBudgetService(
        table.prisma as never,
        {} as never,
        fakeSettings({}),
        {} as never,
      );
      await expect(budget.isProven(typed)).resolves.toBe(true);
      await expect(budget.isProven('other@example.com')).resolves.toBe(false);
    },
  );

  it.each(SPELLINGS)(
    '"not me" for %s, from a mail sent to %s, removes that waiting account',
    async (stored, mailed) => {
      const table = usersTable([{ email: stored, emailVerified: false }]);
      const deleteMany = jest.fn(async (_args: { where: { id: string } }) => ({ count: 1 }));
      const prisma = { ...table.prisma, user: { ...table.user, deleteMany } };
      const service = new UnverifiedAccountsService(prisma as never, fakeSettings({}));
      await expect(service.removePending(mailed)).resolves.toBe(true);
      expect(deleteMany.mock.calls[0]?.[0].where).toMatchObject({ id: 'u1' });
    },
  );
});
