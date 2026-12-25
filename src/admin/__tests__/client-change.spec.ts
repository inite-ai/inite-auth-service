import { clientChange } from '../client-change';

/** What `client.updated` says of an operator's edit: the security-relevant fields, before and after. */
describe('the change an edit of a client made', () => {
  const before = {
    name: 'Shop',
    redirectUris: ['https://shop.example/cb'],
    allowedScopes: ['openid', 'profile'],
    active: true,
    firstParty: false,
  };

  it('names each security-relevant field that changed, old and new', () => {
    expect(
      clientChange(before, {
        allowedScopes: ['openid', 'admin:users:read'],
        firstParty: true,
        active: false,
      }),
    ).toEqual({
      old: ['allowedScopes=openid profile', 'active=true', 'firstParty=false'],
      new: ['allowedScopes=admin:users:read openid', 'active=false', 'firstParty=true'],
    });
  });

  it('leaves out a field sent with the value it had, and fields that are not about access', () => {
    expect(
      clientChange(before, { name: 'Shop 2', redirectUris: ['https://shop.example/cb'], logoUrl: 'x' }),
    ).toEqual({ old: [], new: [] });
  });

  it('a client that was not found has nothing before', () => {
    expect(clientChange(null, { active: true })).toEqual({ old: ['active='], new: ['active=true'] });
  });
});
