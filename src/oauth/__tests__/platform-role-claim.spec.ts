import { platformRoleClaim } from '../platform-role-claim';

describe('platformRoleClaim', () => {
  it('names the platform superadmin from the role in user metadata', () => {
    expect(platformRoleClaim({ metadata: { roles: ['superadmin'] } } as never)).toEqual({ platform_role: 'superadmin' });
  });

  // The flag used to make an operator of every product out of a field the console never showed.
  it.each([
    [{ isSuperadmin: true }],
    [{ isSuperadmin: true, isAdmin: true, roles: ['user', 'admin'] }],
    [{ isAdmin: true }],
  ])('says nothing for %j: only the role makes a platform operator', (metadata) => {
    expect(platformRoleClaim({ metadata } as never)).toEqual({});
  });

  it('gives nothing to a scoped admin or a plain user', () => {
    expect(platformRoleClaim({ metadata: { roles: ['admin'], companyId: 'c1' } } as never)).toEqual({});
    expect(platformRoleClaim({ metadata: { roles: ['user'] } } as never)).toEqual({});
    expect(platformRoleClaim({ metadata: null } as never)).toEqual({});
  });
});
