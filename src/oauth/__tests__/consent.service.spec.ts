import { ConsentService } from '../consent.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';

function prismaMock(opts: {
  client?: { clientId: string; firstParty: boolean; isPublic?: boolean; tokenEndpointAuthMethod?: string } | null;
  consent?: { scopes: string[] } | null;
  user?: { email: string | null; metadata: unknown };
}) {
  return {
    user: {
      findUnique: jest.fn().mockResolvedValue(opts.user ?? { email: 'a@example.com', metadata: null }),
    },
    oAuthClient: { findUnique: jest.fn().mockResolvedValue(opts.client ?? null) },
    oAuthConsent: {
      findUnique: jest.fn().mockResolvedValue(opts.consent ?? null),
      upsert: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockReturnValue('delete-op'),
      findMany: jest.fn().mockResolvedValue([]),
    },
    refreshToken: {
      // The revoke itself, or the erase of the refresh reuse grace's kept pairs.
      updateMany: jest.fn(({ where }: { where: { revoked?: boolean } }) =>
        where.revoked === false ? 'revoke-op' : 'erase-op',
      ),
    },
    $transaction: jest.fn().mockResolvedValue([{ count: 1 }, { count: 3 }]),
  };
}

const ask = { userId: 'u1', clientId: 'app', scope: 'openid profile email' };

describe('ConsentService.isRequired', () => {
  it('does not ask for a first-party client', async () => {
    const svc = new ConsentService(
      prismaMock({ client: { clientId: 'inite-billing', firstParty: true } }) as never,
    );
    await expect(svc.isRequired({ ...ask, clientId: 'inite-billing' })).resolves.toBe(false);
  });

  it('asks a dynamically registered client even if it is marked first-party', async () => {
    const svc = new ConsentService(
      prismaMock({ client: { clientId: 'dcr_abc', firstParty: true } }) as never,
    );
    await expect(svc.isRequired({ ...ask, clientId: 'dcr_abc' })).resolves.toBe(true);
  });

  it('asks when there is no consent on record', async () => {
    const svc = new ConsentService(
      prismaMock({ client: { clientId: 'app', firstParty: false } }) as never,
    );
    await expect(svc.isRequired(ask)).resolves.toBe(true);
  });

  it('does not ask again for scopes already approved', async () => {
    const svc = new ConsentService(
      prismaMock({
        client: { clientId: 'app', firstParty: false },
        consent: { scopes: ['openid', 'profile', 'email', 'offline_access'] },
      }) as never,
    );
    await expect(svc.isRequired(ask)).resolves.toBe(false);
  });

  it('asks again when a new scope is requested', async () => {
    const svc = new ConsentService(
      prismaMock({
        client: { clientId: 'app', firstParty: false },
        consent: { scopes: ['openid'] },
      }) as never,
    );
    await expect(svc.isRequired(ask)).resolves.toBe(true);
  });

  it('always asks for a request carrying authorization_details', async () => {
    const svc = new ConsentService(
      prismaMock({ client: { clientId: 'inite-billing', firstParty: true } }) as never,
    );
    await expect(
      svc.isRequired({ ...ask, clientId: 'inite-billing', authorizationDetails: '[{"type":"x"}]' }),
    ).resolves.toBe(true);
  });

  it('asks for an unknown client', async () => {
    const svc = new ConsentService(prismaMock({ client: null }) as never);
    await expect(svc.isRequired(ask)).resolves.toBe(true);
  });
});

describe('ConsentService.record / revoke', () => {
  it('adds new scopes to the ones approved before', async () => {
    const prisma = prismaMock({ consent: { scopes: ['openid'] } });
    await new ConsentService(prisma as never).record({ userId: 'u1', clientId: 'app', scope: 'openid email' });
    expect(prisma.oAuthConsent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { scopes: ['openid', 'email'] },
        create: { userId: 'u1', clientId: 'app', scopes: ['openid', 'email'] },
      }),
    );
  });

  it('forgets the consent and revokes the application’s refresh tokens together', async () => {
    const prisma = prismaMock({});
    const result = await new ConsentService(prisma as never).revoke('u1', 'app');
    expect(prisma.$transaction).toHaveBeenCalledWith(['delete-op', 'revoke-op', 'erase-op']);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1', clientId: 'app', revoked: false } }),
    );
    // No pair kept for the refresh reuse grace outlives the disconnect (#287).
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', clientId: 'app', graceReplay: { not: null } },
      data: { graceReplay: null, graceReplayUntil: null },
    });
    expect(result).toEqual({ revokedTokens: 3 });
  });
});

// A demo token was accepted as an ordinary sign-in by Auth's own endpoints;
// a consent recorded that way let later sign-ins skip the screen.
describe('a demo persona approves nothing', () => {
  it.each([
    ['marked isDemo', { email: 'x@example.com', metadata: { isDemo: true } }],
    ['a seeded persona address', { email: 'bruno@demo.invalid', metadata: null }],
  ])('record refuses a user %s and writes no consent', async (_name, user) => {
    const prisma = prismaMock({ user });
    const svc = new ConsentService(prisma as never);
    await expect(svc.record({ userId: 'u-demo', clientId: 'app', scope: 'openid' })).rejects.toMatchObject({
      response: { error: 'access_denied' },
    });
    expect(prisma.oAuthConsent.upsert).not.toHaveBeenCalled();
  });
});

/**
 * A public client has no secret, so anyone can present its client_id (RFC
 * 9700 §2.1): "first-party" on its row does not say who is asking. The
 * consent skip is for a confidential first-party client; a public one is
 * answered silently for the identity baseline only.
 */
describe('a public first-party client asks before product scopes', () => {
  const cli = { clientId: 'inite-cli', firstParty: true, isPublic: true };
  const product = { userId: 'u1', clientId: 'inite-cli', scope: 'openid profile brain:read' };
  const service = (
    client: NonNullable<Parameters<typeof prismaMock>[0]['client']>,
    consent: { scopes: string[] } | null = null,
    env: Record<string, string> = {},
  ) => new ConsentService(prismaMock({ client, consent }) as never, fakeSettings(env));

  it('a product scope through it needs the consent screen', async () => {
    await expect(service(cli).isRequired(product)).resolves.toBe(true);
    await expect(service(cli).assertNothingToAsk(product)).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'consent_required' }),
    });
  });

  it('so does one through a client whose token endpoint asks for no secret', async () => {
    const none = { clientId: 'inite-app', firstParty: true, isPublic: false, tokenEndpointAuthMethod: 'none' };
    await expect(service(none).isRequired({ ...product, clientId: 'inite-app' })).resolves.toBe(true);
  });

  it('an identity-only request through it is still not asked', async () => {
    const identity = { ...product, scope: 'openid profile email offline_access' };
    await expect(service(cli).isRequired(identity)).resolves.toBe(false);
  });

  it('a confidential first-party client is unchanged', async () => {
    const own = { clientId: 'inite-billing', firstParty: true, isPublic: false, tokenEndpointAuthMethod: 'client_secret_post' };
    await expect(service(own).isRequired({ ...product, clientId: 'inite-billing' })).resolves.toBe(false);
  });

  it('an approval on record is honoured, and a wider scope set asks again', async () => {
    const approved = { scopes: ['openid', 'profile', 'brain:read'] };
    await expect(service(cli, approved).isRequired(product)).resolves.toBe(false);
    await expect(
      service(cli, approved).isRequired({ ...product, scope: 'openid profile brain:read brain:write' }),
    ).resolves.toBe(true);
  });

  it('PUBLIC_CLIENT_CONSENT_REQUIRED=false restores the skip for every first-party client', async () => {
    await expect(service(cli, null, { PUBLIC_CLIENT_CONSENT_REQUIRED: 'false' }).isRequired(product)).resolves.toBe(false);
  });
});
