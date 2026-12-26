import {
  addressTakenError,
  chooseMatch,
  emailMatches,
  emailTaken,
  emailToStore,
  findUserByEmail,
  normaliseEmail,
  type EmailDb,
} from '../email-identity';
import { emailLookup, usersTable } from '../email-identity.test-fixture';

const db = (table: ReturnType<typeof usersTable>): EmailDb => table.prisma as unknown as EmailDb;

/**
 * An address is one account in whatever case it is typed. Accounts made
 * before that rule may differ by case only: each is still found by its own
 * spelling, and nothing else finds either.
 */
describe('the stored form of an address', () => {
  it('is the address without surrounding space, in lower case', () => {
    expect(normaliseEmail('  User@Example.COM ')).toBe('user@example.com');
  });

  it('folds nothing else: dots, plus tags and other letters stay', () => {
    expect(normaliseEmail('First.Last+Tag@Example.com')).toBe('first.last+tag@example.com');
    expect(normaliseEmail('a_b%c@example.com')).toBe('a_b%c@example.com');
  });
});

describe('finding an account by its address', () => {
  it.each([
    ['user@example.com', 'User@Example.com'],
    ['User@Example.com', 'user@example.com'],
    ['User@Example.com', 'USER@EXAMPLE.COM'],
    ['user@example.com', ' user@example.com '],
  ])('an address stored as %s is found when typed as %s', async (stored, typed) => {
    const table = usersTable([{ email: stored }, { email: 'other@example.com' }]);
    await expect(findUserByEmail(db(table), typed)).resolves.toMatchObject({
      id: 'u1',
      email: stored,
    });
  });

  it('asks for the exact spelling first, on the unique index, and nothing more when it is there', async () => {
    const table = usersTable([{ email: 'user@example.com' }]);
    await findUserByEmail(db(table), 'user@example.com');
    expect(table.user.findUnique).toHaveBeenCalledTimes(1);
    expect(table.prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('passes the select or include on, whichever way the account was found', async () => {
    const table = usersTable([{ email: 'User@Example.com' }]);
    await findUserByEmail(db(table), 'user@example.com', { select: { id: true } });
    expect(table.user.findUnique).toHaveBeenNthCalledWith(1, {
      where: { email: 'user@example.com' },
      select: { id: true },
    });
    expect(table.user.findUnique).toHaveBeenNthCalledWith(2, {
      where: { id: 'u1' },
      select: { id: true },
    });
  });

  it('finds nobody for an address no account has, and for an empty one without asking', async () => {
    const table = usersTable([{ email: 'user@example.com' }]);
    await expect(findUserByEmail(db(table), 'nobody@example.com')).resolves.toBeNull();
    await expect(findUserByEmail(db(table), '   ')).resolves.toBeNull();
    await expect(emailTaken(db(table), '   ')).resolves.toBe(false);
  });
});

describe('two accounts whose addresses differ by case only', () => {
  const twins = () => usersTable([{ email: 'User@Example.com' }, { email: 'USER@Example.com' }]);

  it('each is found by its own exact spelling', async () => {
    await expect(findUserByEmail(db(twins()), 'User@Example.com')).resolves.toMatchObject({
      id: 'u1',
    });
    await expect(findUserByEmail(db(twins()), 'USER@Example.com')).resolves.toMatchObject({
      id: 'u2',
    });
  });

  it('a third spelling finds neither, and is free for nobody', async () => {
    await expect(findUserByEmail(db(twins()), 'user@example.com')).resolves.toBeNull();
    await expect(findUserByEmail(db(twins()), 'uSER@example.com')).resolves.toBeNull();
    await expect(emailTaken(db(twins()), 'user@example.com')).resolves.toBe(true);
  });

  it('where one of them is stored in lower case, any other spelling means that one', async () => {
    const table = usersTable([{ email: 'User@Example.com' }, { email: 'user@example.com' }]);
    await expect(findUserByEmail(db(table), 'USER@EXAMPLE.COM')).resolves.toMatchObject({
      id: 'u2',
    });
    await expect(findUserByEmail(db(table), 'User@Example.com')).resolves.toMatchObject({
      id: 'u1',
    });
  });

  it('the choice among matches is exact, then lower case, then the only one', () => {
    const a = { id: 'a', email: 'User@Example.com' };
    const b = { id: 'b', email: 'user@example.com' };
    const c = { id: 'c', email: 'USER@example.com' };
    expect(chooseMatch([a, b, c], 'User@Example.com')).toBe(a);
    expect(chooseMatch([a, b, c], 'uSeR@example.com')).toBe(b);
    expect(chooseMatch([a], 'uSeR@example.com')).toBe(a);
    expect(chooseMatch([a, c], 'uSeR@example.com')).toBeNull();
    expect(chooseMatch([], 'user@example.com')).toBeNull();
  });
});

describe('whether an address is taken', () => {
  it('is yes in any case, and no for the account that has it when that account asks', async () => {
    const table = usersTable([{ email: 'User@Example.com' }]);
    await expect(emailTaken(db(table), 'user@example.com')).resolves.toBe(true);
    await expect(emailTaken(db(table), 'user@example.com', 'u1')).resolves.toBe(false);
    await expect(emailTaken(db(table), 'free@example.com')).resolves.toBe(false);
  });

  it('an address to store is lower-cased, refused like a second row when another account has it', async () => {
    const table = usersTable([{ email: 'User@Example.com' }, { email: 'other@example.com' }]);
    const other = { id: 'u2', email: 'other@example.com' };
    await expect(emailToStore(db(table), 'New@Example.com', other)).resolves.toBe(
      'new@example.com',
    );
    await expect(emailToStore(db(table), 'user@example.com', other)).rejects.toMatchObject({
      code: 'P2002',
    });
    expect(addressTakenError().meta).toEqual({ target: ['email'] });
  });

  it('the address an account already has is given back as stored, twin or not', async () => {
    const table = usersTable([{ email: 'User@Example.com' }, { email: 'USER@Example.com' }]);
    await expect(
      emailToStore(db(table), 'User@Example.com', { id: 'u1', email: 'User@Example.com' }),
    ).resolves.toBe('User@Example.com');
  });
});

describe('the look-up compares text, never a pattern', () => {
  it('is one statement with lower() and =, the address bound as a value', async () => {
    const $queryRaw = jest.fn(async (..._args: unknown[]) => []);
    await emailMatches({ $queryRaw } as unknown as EmailDb, ' A_b%@Example.com ');
    const [sql, ...values] = $queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const text = sql.join('?').replace(/\s+/g, ' ').trim();
    expect(text).toBe(
      'SELECT "id", "email" FROM "users" WHERE lower("email") = ? OR "email" = ? OR "email" = ? ' +
        'ORDER BY ("email" = ?) DESC, ("email" = ?) DESC, "createdAt" ASC LIMIT 5',
    );
    expect(text).not.toMatch(/like/i);
    expect(values).toEqual([
      'a_b%@example.com',
      'A_b%@Example.com',
      'a_b%@example.com',
      'A_b%@Example.com',
      'a_b%@example.com',
    ]);
  });

  it('`_` and `%` in an address match themselves only', async () => {
    const table = usersTable([
      { email: 'aXb@example.com' },
      { email: '100abc@example.com' },
      { email: 'anyone@example.com' },
    ]);
    await expect(findUserByEmail(db(table), 'a_b@example.com')).resolves.toBeNull();
    await expect(findUserByEmail(db(table), '100%@example.com')).resolves.toBeNull();
    await expect(emailTaken(db(table), '%@example.com')).resolves.toBe(false);
    await expect(emailTaken(db(table), '______@example.com')).resolves.toBe(false);
  });

  it('the stub answers nothing but this look-up', async () => {
    const other = emailLookup() as unknown as (sql: TemplateStringsArray) => Promise<unknown>;
    await expect(other(Object.assign(['SELECT 1'], { raw: ['SELECT 1'] }))).rejects.toThrow(
      'e-mail look-up only',
    );
  });
});
