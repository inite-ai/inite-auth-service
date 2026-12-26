import {
  formatEmailTwins,
  groupTwins,
  maskEmail,
  readEmailTwins,
  type TwinAccount,
} from '../email-twins';

/**
 * The operator's read of accounts that share an address in two spellings
 * (scripts/email-twins.ts). It shows which accounts, never the address, and
 * it writes nothing.
 */
describe('the address as the operator sees it', () => {
  it('keeps the first character of the local part and the domain', () => {
    expect(maskEmail('Some.One@Example.com')).toBe('S***@Example.com');
    expect(maskEmail('a@example.com')).toBe('a***@example.com');
  });

  it('never shows the rest of the local part, whatever it holds', () => {
    expect(maskEmail('"odd@local"@example.com')).toBe('"***@example.com');
    expect(maskEmail('no-at-sign')).toBe('n***');
    expect(maskEmail('')).toBe('***');
  });
});

describe('grouping accounts whose addresses differ by case only', () => {
  const row = (id: string, email: string, at: number) => ({ id, email, createdAt: new Date(at) });

  it('puts the spellings of one address together, oldest first, and leaves single addresses out', () => {
    const groups = groupTwins([
      row('c', 'USER@example.com', 3),
      row('x', 'alone@example.com', 1),
      row('a', 'User@Example.com', 1),
      row('b', 'user@example.com', 2),
      row('p', 'Pair@example.com', 5),
      row('q', 'pair@Example.com', 4),
    ]);
    expect(groups.map((g) => g.map((r) => r.id))).toEqual([
      ['q', 'p'],
      ['a', 'b', 'c'],
    ]);
  });

  it('folds case and surrounding space only: dots, plus tags and look-alike characters stay apart', () => {
    expect(
      groupTwins([
        row('a', 'first.last@example.com', 1),
        row('b', 'firstlast@example.com', 2),
        row('c', 'first.last+tag@example.com', 3),
        row('d', 'a_b@example.com', 4),
        row('e', 'aXb@example.com', 5),
      ]),
    ).toEqual([]);
  });

  it('is empty for no rows', () => {
    expect(groupTwins([])).toEqual([]);
  });
});

describe('the report', () => {
  const account = (over: Partial<TwinAccount>): TwinAccount => ({
    id: 'id-1',
    email: 'User@Example.com',
    createdAt: new Date('2026-01-02T03:04:05Z'),
    lastSeenAt: null,
    emailVerified: true,
    disabled: false,
    memberships: 0,
    activeRefreshTokens: 0,
    passkeys: 0,
    wallets: 0,
    linkedIdentities: 0,
    ...over,
  });

  it('says "no twins" when no address is shared, with the count of addresses still in capitals', () => {
    expect(formatEmailTwins({ groups: [], storedWithCapitals: 0 })).toEqual([
      'addresses stored with a capital letter: 0',
      'no twins',
    ]);
  });

  it('prints one line per account with what distinguishes it, and no address in full', () => {
    const lines = formatEmailTwins({
      storedWithCapitals: 2,
      groups: [
        [
          account({
            memberships: 2,
            activeRefreshTokens: 3,
            passkeys: 1,
            lastSeenAt: new Date('2026-12-01T10:00:00Z'),
          }),
          account({
            id: 'id-2',
            email: 'USER@Example.com',
            emailVerified: false,
            disabled: true,
            wallets: 1,
            linkedIdentities: 2,
          }),
        ],
      ],
    });
    expect(lines).toEqual([
      'addresses stored with a capital letter: 2',
      'addresses held by more than one account: 1',
      'group 1: 2 accounts',
      '  id-1  U***@Example.com  created 2026-01-02  last seen 2026-12-01  verified  active  memberships 2  refresh tokens 3  passkeys 1  wallets 0  identities 0',
      '  id-2  U***@Example.com  created 2026-01-02  last seen never  unverified  disabled  memberships 0  refresh tokens 0  passkeys 0  wallets 1  identities 2',
    ]);
    expect(lines.join('\n')).not.toMatch(/user@example\.com/i);
  });

  it('is read with queries only, and counts the live refresh tokens and the last use per account', async () => {
    const now = new Date('2026-12-25T00:00:00Z');
    const later = new Date('2027-01-01T00:00:00Z');
    const users = [
      {
        id: 'a',
        email: 'User@Example.com',
        createdAt: new Date(1),
        emailVerified: true,
        disabledAt: null,
        _count: { memberships: 1, passkeys: 2, wallets: 0, oauthIdentities: 1 },
      },
      {
        id: 'b',
        email: 'user@example.com',
        createdAt: new Date(2),
        emailVerified: false,
        disabledAt: new Date(3),
        _count: { memberships: 0, passkeys: 0, wallets: 1, oauthIdentities: 0 },
      },
    ];
    const tokens = [
      {
        userId: 'a',
        revoked: false,
        expiresAt: later,
        createdAt: new Date('2026-11-01T00:00:00Z'),
        lastUsedAt: new Date('2026-12-20T00:00:00Z'),
      },
      {
        userId: 'a',
        revoked: true,
        expiresAt: later,
        createdAt: new Date('2026-12-22T00:00:00Z'),
        lastUsedAt: null,
      },
      {
        userId: 'a',
        revoked: false,
        expiresAt: new Date('2026-12-01T00:00:00Z'),
        createdAt: new Date('2026-10-01T00:00:00Z'),
        lastUsedAt: null,
      },
    ];
    const $queryRaw = jest
      .fn()
      .mockResolvedValueOnce([{ count: 1 }])
      .mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }]);
    // Nothing but reads exists on this client: a write would have nothing to call.
    const db = {
      $queryRaw,
      user: { findMany: jest.fn(async () => users) },
      refreshToken: { findMany: jest.fn(async () => tokens) },
    };
    const report = await readEmailTwins(db as never, now);
    expect(report.storedWithCapitals).toBe(1);
    expect(report.groups).toEqual([
      [
        expect.objectContaining({
          id: 'a',
          memberships: 1,
          passkeys: 2,
          linkedIdentities: 1,
          activeRefreshTokens: 1,
          lastSeenAt: new Date('2026-12-22T00:00:00Z'),
          disabled: false,
        }),
        expect.objectContaining({
          id: 'b',
          wallets: 1,
          activeRefreshTokens: 0,
          lastSeenAt: null,
          disabled: true,
          emailVerified: false,
        }),
      ],
    ]);
    for (const [sql] of $queryRaw.mock.calls as Array<[TemplateStringsArray]>) {
      expect(sql.join('?')).toMatch(/^\s*SELECT/);
      expect(sql.join('?')).not.toMatch(/\b(UPDATE|DELETE|INSERT|ALTER|DROP)\b/i);
    }
    expect(db.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['a', 'b'] } } }),
    );
  });
});
