import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { AuthorizationDetailsService } from '../authorization-details.service';
import { DeviceFlowService } from '../device-flow.service';
import { OAuthService } from '../oauth.service';

/**
 * The wallet rule: an agent gets the person's wallet only on a consent
 * approved with a passkey, with limits. It used to be applied where the flow
 * entered through GET /authorize; it now sits in the single code valve and
 * in the device grant, so the `wallet:pay` scope is never granted bare.
 */
describe('wallet:pay is never granted without the wallet grant and a passkey', () => {
  function oauth() {
    const prisma = {
      user: { findUnique: jest.fn(async () => ({ id: 'u1', emailVerified: true })) },
      oAuthClient: { findUnique: jest.fn(async () => ({ clientId: 'dcr_x', companyId: null })) },
      authorizationCode: { create: jest.fn() },
    };
    const service = new OAuthService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      new AuthorizationDetailsService(fakeSettings({ RAR_ENABLED: 'true' })),
    );
    return { prisma, service };
  }
  const request = {
    userId: 'u1',
    clientId: 'dcr_x',
    redirectUri: 'https://agent.example/cb',
    scope: 'openid wallet:pay',
    codeChallenge: 'c',
    codeChallengeMethod: 'S256',
  };

  it('refuses a code for the bare scope from a password session', async () => {
    const { prisma, service } = oauth();
    await expect(service.createAuthorizationCode({ ...request, amr: ['pwd'] })).rejects.toMatchObject({
      response: { error: 'insufficient_user_authentication', acr_values: 'phr' },
    });
    expect(prisma.authorizationCode.create).not.toHaveBeenCalled();
  });

  it('refuses it with no session strength recorded at all', async () => {
    const { prisma, service } = oauth();
    await expect(service.createAuthorizationCode(request)).rejects.toMatchObject({
      response: { error: 'insufficient_user_authentication' },
    });
    expect(prisma.authorizationCode.create).not.toHaveBeenCalled();
  });

  it('with a passkey, the code carries the wallet grant and its limits, not the bare scope', async () => {
    const { prisma, service } = oauth();
    await service.createAuthorizationCode({ ...request, amr: ['fido'] });
    const row = prisma.authorizationCode.create.mock.calls[0][0].data;
    expect(row.authorizationDetails).toEqual([
      expect.objectContaining({
        type: 'inite_wallet',
        limits: { currency: 'USD', per_payment: '10', daily: '20', monthly: '50' },
      }),
    ]);
  });

  it('the device grant refuses the scope: its screen shows no limits and asks for no passkey', async () => {
    const prisma = { deviceAuthorization: { create: jest.fn(), findUnique: jest.fn(async () => null) } };
    await expect(
      new DeviceFlowService(prisma as never).issue({
        client: { clientId: 'inite-cli', allowedAudiences: [] } as never,
        scope: 'openid wallet:pay',
        verificationUri: 'https://auth.example/device',
      }),
    ).rejects.toMatchObject({ response: { error: 'invalid_scope' } });
    expect(prisma.deviceAuthorization.create).not.toHaveBeenCalled();
  });
});
