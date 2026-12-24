import { fakeSettings } from '../../common/settings/settings.test-fixture';
import {
  asOrdinaryUser,
  hasFreshPasskey,
  isOperatorAccount,
  operatorNeedsPasskey,
  passkeyAtFromClaims,
  passkeyClaims,
} from '../operator-assurance';
import { sessionAuthn } from '../session/session-authn';

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);
const ON = fakeSettings({ OPERATOR_REQUIRES_PASSKEY: 'true' });
const operator = { metadata: { roles: ['superadmin'] } };

/**
 * Issue #363: operator power follows a recent passkey ceremony, never the
 * account alone, once OPERATOR_REQUIRES_PASSKEY is on.
 */
describe('operator power needs a recent passkey', () => {
  it('is off by default: an operator is never held back', () => {
    expect(operatorNeedsPasskey(fakeSettings({}), operator, undefined)).toBe(false);
  });

  it('holds back an operator with no passkey ceremony, or one older than the age', () => {
    expect(operatorNeedsPasskey(ON, operator, { amr: ['pwd'] })).toBe(true);
    expect(operatorNeedsPasskey(ON, operator, { passkeyAt: ago(12 * 3600 + 60) })).toBe(true);
    expect(operatorNeedsPasskey(ON, operator, { passkeyAt: ago(60) })).toBe(false);
  });

  it('never concerns an account that is no operator', () => {
    expect(
      operatorNeedsPasskey(ON, { metadata: { roles: ['admin'], companyId: 'c1' } }, undefined),
    ).toBe(false);
    expect(operatorNeedsPasskey(ON, { metadata: null }, undefined)).toBe(false);
  });

  it('reads the age from OPERATOR_PASSKEY_MAX_AGE and refuses a time from the future', () => {
    const short = fakeSettings({ OPERATOR_PASSKEY_MAX_AGE: '5m' });
    expect(hasFreshPasskey(short, { passkeyAt: ago(4 * 60) })).toBe(true);
    expect(hasFreshPasskey(short, { passkeyAt: ago(6 * 60) })).toBe(false);
    expect(hasFreshPasskey(short, { passkeyAt: new Date(Date.now() + 3600_000) })).toBe(false);
    expect(hasFreshPasskey(short, { passkeyAt: new Date(NaN) })).toBe(false);
  });

  it('takes the operator signal, and nothing else, out of the account', () => {
    const user = {
      id: 'u1',
      metadata: { isSuperadmin: true, roles: ['superadmin', 'partner'], plan: 'x' },
    };
    const plain = asOrdinaryUser(user as never) as typeof user;
    expect(isOperatorAccount(plain)).toBe(false);
    expect(plain.metadata).toEqual({ roles: ['partner'], plan: 'x' });
    expect(user.metadata.isSuperadmin).toBe(true); // the row itself is untouched
  });

  it('reads a ceremony from a token only when it says fido and auth_time', () => {
    expect(passkeyAtFromClaims({ amr: ['fido'], auth_time: 1000 })).toEqual(new Date(1_000_000));
    expect(passkeyAtFromClaims({ amr: ['pwd'], auth_time: 1000 })).toBeNull();
    expect(passkeyAtFromClaims({ amr: ['fido'] })).toBeNull();
    expect(passkeyClaims({ amr: ['pwd'], passkeyAt: new Date(2_000_000) })).toEqual({
      amr: ['pwd', 'fido'],
      auth_time: 2000,
    });
    expect(passkeyClaims({ amr: ['pwd'] })).toBeNull();
  });
});

describe('a session passkey ceremony counts only for the account that performed it', () => {
  const at = Math.floor(Date.now() / 1000);

  it('is read for the same account while the session still says fido', () => {
    const authn = sessionAuthn({
      userId: 'u1',
      amr: ['fido', 'mfa'],
      passkeyAuth: { userId: 'u1', at },
    });
    expect(authn.passkeyAt).toEqual(new Date(at * 1000));
  });

  it('is ignored when another account was bound to the session in place', () => {
    expect(
      sessionAuthn({ userId: 'u2', amr: ['fido'], passkeyAuth: { userId: 'u1', at } }).passkeyAt,
    ).toBeUndefined();
  });

  it('is ignored once a weaker sign-in replaced the session amr', () => {
    expect(
      sessionAuthn({ userId: 'u1', amr: ['pwd'], passkeyAuth: { userId: 'u1', at } }).passkeyAt,
    ).toBeUndefined();
    expect(sessionAuthn({ userId: 'u1', amr: ['pwd'] })).toEqual({ amr: ['pwd'] });
    expect(sessionAuthn(undefined)).toEqual({ amr: [] });
  });
});
