import { adminTier, resolveAdminScope, applyScopeFilter } from '../admin-scope';

describe('admin-scope', () => {
  describe('resolveAdminScope', () => {
    it('returns null for a non-admin user', () => {
      expect(resolveAdminScope({ metadata: { roles: ['user'] } })).toBeNull();
      expect(resolveAdminScope({ metadata: {} })).toBeNull();
      expect(resolveAdminScope(undefined)).toBeNull();
    });

    it('returns superadmin for explicit superadmin role', () => {
      const scope = resolveAdminScope({ metadata: { roles: ['superadmin'] } });
      expect(scope).toEqual({ kind: 'superadmin' });
    });

    // Superadmin is a role somebody gave, never a flag beside it.
    it.each([
      [{ isSuperadmin: true }],
      [{ isSuperadmin: true, roles: [] }],
      [{ isSuperadmin: true, isAdmin: true }],
      [{ isSuperadmin: true, roles: ['user', 'admin'], isAdmin: true }],
      [{ roles: 'superadmin' }],
      [{ roles: [['superadmin']] }],
    ])('gives %j no scope at all', (metadata) => {
      expect(resolveAdminScope({ metadata })).toBeNull();
    });

    it('an isSuperadmin flag does not widen a company admin', () => {
      expect(
        resolveAdminScope({ metadata: { isSuperadmin: true, roles: ['admin'], companyId: 'acme' } }),
      ).toEqual({ kind: 'scoped', companyId: 'acme' });
    });

    it('returns scoped admin for admin with companyId', () => {
      const scope = resolveAdminScope({
        metadata: { isAdmin: true, companyId: 'co_acme' },
      });
      expect(scope).toEqual({ kind: 'scoped', companyId: 'co_acme' });
    });

    it('returns scoped admin when admin role + companyId via roles array', () => {
      const scope = resolveAdminScope({
        metadata: { roles: ['admin'], companyId: 'co_beta' },
      });
      expect(scope).toEqual({ kind: 'scoped', companyId: 'co_beta' });
    });

    // `admin` is a company's word. With no company it used to be read as the
    // platform's operator; it now resolves to nothing (fail closed).
    it('gives an admin without companyId no scope at all', () => {
      expect(resolveAdminScope({ metadata: { isAdmin: true } })).toBeNull();
      expect(resolveAdminScope({ metadata: { roles: ['admin'] } })).toBeNull();
    });

    it('gives an admin with an empty-string companyId no scope at all', () => {
      const scope = resolveAdminScope({
        metadata: { isAdmin: true, companyId: '' },
      });
      expect(scope).toBeNull();
    });

    it('never reads an organisation role off the principal', () => {
      // What a self-registered owner's or another org's admin's token says.
      const stranger = {
        kind: 'user',
        metadata: { didPublicKey: 'k' },
        roles: ['owner', 'admin', 'superadmin'],
        org_role: 'owner',
        platform_role: 'superadmin',
        scope: new Set(['admin']),
      };
      expect(resolveAdminScope(stranger)).toBeNull();
    });

    it('refuses the admin scope on every machine token: there is no machine operator', () => {
      const scope = new Set(['admin']);
      expect(resolveAdminScope({ kind: 'machine', scope, dynamicClient: true })).toBeNull();
      expect(resolveAdminScope({ kind: 'machine', scope, delegated: true })).toBeNull();
      expect(resolveAdminScope({ kind: 'machine', scope })).toBeNull();
      expect(resolveAdminScope({ kind: 'machine', scope, companyId: 'acme' })).toBeNull();
    });
  });

  describe('adminTier', () => {
    it.each([
      [{ roles: ['superadmin'] }, 'superadmin'],
      [{ roles: ['superadmin'], companyId: 'acme' }, 'superadmin'],
      [{ isSuperadmin: true }, null],
      [{ isSuperadmin: true, isAdmin: true }, 'unscoped'],
      [{ isSuperadmin: true, roles: ['admin'], companyId: 'acme' }, 'company'],
      [{ roles: ['admin'] }, 'unscoped'],
      [{ isAdmin: true, companyId: '' }, 'unscoped'],
      [{ roles: ['admin'], companyId: 'acme' }, 'company'],
      [{ roles: ['user'] }, null],
      [null, null],
    ])('%j -> %s', (metadata, tier) => {
      expect(adminTier(metadata as Record<string, unknown> | null)).toBe(tier);
    });
  });

  describe('applyScopeFilter', () => {
    it('does not touch the where-clause for superadmin', () => {
      const where: Record<string, unknown> = { event: 'token.issued.client_credentials' };
      applyScopeFilter({ kind: 'superadmin' }, where);
      expect(where).toEqual({ event: 'token.issued.client_credentials' });
    });

    it('overrides any pre-set companyId for scoped admin', () => {
      // URL tampering test — a scoped admin must not be able to widen
      // visibility by passing a different companyId in the query.
      const where: Record<string, unknown> = { companyId: 'co_other', event: 'X' };
      applyScopeFilter({ kind: 'scoped', companyId: 'co_mine' }, where);
      expect(where.companyId).toBe('co_mine');
      expect(where.event).toBe('X');
    });

    it('adds companyId when not present', () => {
      const where: Record<string, unknown> = {};
      applyScopeFilter({ kind: 'scoped', companyId: 'co_x' }, where);
      expect(where).toEqual({ companyId: 'co_x' });
    });
  });
});
