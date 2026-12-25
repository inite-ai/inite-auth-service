import { planGrant, preflight, type SuperadminRow } from '../superadmin-grant';

const row = (over: Partial<SuperadminRow> = {}): SuperadminRow => ({
  id: 'u1',
  email: 'owner@example.com',
  emailVerified: true,
  disabledAt: null,
  metadata: { roles: ['user', 'admin'], isAdmin: true, theme: 'dark' },
  ...over,
});

/**
 * The superadmin grant is the way in when nobody can reach the console, so it
 * must name one account exactly and never invent one.
 */
describe('planGrant', () => {
  it('adds the role and keeps everything else in metadata', () => {
    expect(planGrant([row()], { id: 'u1', email: 'owner@example.com' })).toEqual({
      kind: 'grant',
      id: 'u1',
      metadata: { roles: ['user', 'admin', 'superadmin'], isAdmin: true, theme: 'dark' },
    });
  });

  it('is idempotent', () => {
    const held = row({ metadata: { roles: ['superadmin'] } });
    expect(planGrant([held], { id: 'u1', email: 'owner@example.com' }).kind).toBe('already');
  });

  it.each([
    ['no such id', [row()], { id: 'u2', email: 'owner@example.com' }],
    ['an email that is not that account', [row()], { id: 'u1', email: 'other@example.com' }],
    ['an unverified email', [row({ emailVerified: false })], { id: 'u1', email: 'owner@example.com' }],
    ['a disabled account', [row({ disabledAt: new Date() })], { id: 'u1', email: 'owner@example.com' }],
    ['no email given', [row()], { id: 'u1', email: '' }],
    ['no id given', [row()], { id: '', email: 'owner@example.com' }],
    ['an account with no email', [row({ email: null })], { id: 'u1', email: '' }],
  ])('refuses %s', (_name, rows, target) => {
    expect(planGrant(rows, target).kind).toBe('refuse');
  });

  it('makes a roles array when the account has none', () => {
    expect(planGrant([row({ metadata: null })], { id: 'u1', email: 'owner@example.com' })).toMatchObject({
      metadata: { roles: ['superadmin'] },
    });
  });
});

describe('preflight', () => {
  const role = { roles: ['superadmin'] };

  it('fails while admins exist and nobody can use the role', () => {
    expect(preflight([row()]).ok).toBe(false);
    expect(preflight([row(), row({ id: 'u2', emailVerified: false, metadata: role })]).ok).toBe(false);
    expect(preflight([row(), row({ id: 'u2', disabledAt: new Date(), metadata: role })]).ok).toBe(false);
    // The flag alone is not the role: a build that reads only the role would lock this one out.
    expect(preflight([row({ metadata: { isSuperadmin: true } })]).ok).toBe(false);
  });

  it('passes once a verified, enabled account holds the role, and sorts the rest', () => {
    const result = preflight([
      row(),
      row({ id: 'u2', metadata: role }),
      row({ id: 'u3', metadata: { isSuperadmin: true, roles: ['user'] } }),
      row({ id: 'u4', emailVerified: false, metadata: role }),
      row({ id: 'u5', metadata: { isAdmin: true, companyId: 'acme' } }),
    ]);
    expect(result.ok).toBe(true);
    expect(result.holders.map((r) => r.id)).toEqual(['u2']);
    expect(result.byFlagOnly.map((r) => r.id)).toEqual(['u3']);
    expect(result.idle.map((r) => r.id)).toEqual(['u4']);
    expect(result.unscoped.map((r) => r.id)).toEqual(['u1']);
  });

  it('passes on a fresh database, where create-admin has not run yet', () => {
    expect(preflight([]).ok).toBe(true);
    expect(preflight([row({ metadata: { roles: ['user'] } })]).ok).toBe(true);
  });
});
