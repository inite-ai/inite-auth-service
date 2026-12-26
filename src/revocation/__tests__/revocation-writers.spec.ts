import { apiKeyTable } from '../../organizations/membership-end.test-fixture';
import { UnauthorizedException } from '@nestjs/common';
import { AccountStateService } from '../../account/account-state.service';
import { ClientSuspensionService } from '../../admin/client-suspension.service';
import { OAuthRevocationsController } from '../../oauth/oauth-revocations.controller';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { withChangeTransaction } from '../../security-events/security-events.test-fixture';

/**
 * Who writes the revocation feed, and who may read it. Every way an
 * account's access ends reaches the feed: a disable closes the account's
 * tokens for good, a password reset only the ones held so far.
 */
const id = '00000000-0000-4000-8000-000000000001';
const did = 'did:key:u1';
const active = {
  id,
  did,
  disabledAt: null,
  disabledReason: null,
  passwordHash: '$2a$10$x',
  lockoutUntil: null,
  failedLoginCount: 0,
};

/** Both services take the feed by property injection. */
function inject<T extends object>(service: T, props: object): T {
  return Object.assign(service, props);
}

function account(user: Record<string, unknown>) {
  const prisma = withChangeTransaction({
    user: { findUnique: jest.fn(async () => user), update: jest.fn(async () => user) },
    refreshToken: { updateMany: jest.fn(async () => ({ count: 2 })) },
    magicLink: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    agent: { updateMany: jest.fn(async () => ({ count: 1 })) },
    apiKey: apiKeyTable(),
  });
  const redis = { set: jest.fn(async () => undefined), get: async () => null };
  const audit = {
    record: jest.fn(async () => undefined),
    recordRow: jest.fn(async () => undefined),
  };
  const feed = {
    accountDisabled: jest.fn(async () => true),
    sessionsEnded: jest.fn(async () => true),
  };
  const ssf = { emit: jest.fn(async () => undefined) };
  const service = inject(new AccountStateService(prisma as never, redis as never, audit as never), {
    feed,
    ssf,
  });
  return { service, prisma, redis, audit, feed, ssf };
}

describe('what writes the revocation feed', () => {
  it('disable closes the subject, once the change is stored', async () => {
    const { service, feed, prisma } = account(active);
    feed.accountDisabled.mockImplementation(async () => {
      // The closing mark is written after the transaction, not inside it.
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.user.update).toHaveBeenCalled();
      return true;
    });
    await service.disable(id, { actor: 'did:key:op', reason: 'fraud' });
    expect(feed.accountDisabled).toHaveBeenCalledWith(did, expect.any(Number));
  });

  it('a disable that cannot be stored closes nothing', async () => {
    const { service, feed, prisma } = account(active);
    prisma.user.update.mockRejectedValueOnce(new Error('db down'));
    await expect(service.disable(id, { actor: 'did:key:op' })).rejects.toThrow('db down');
    expect(feed.accountDisabled).not.toHaveBeenCalled();
  });

  it('ending sessions (a password reset, an e-mail change, revoke-sessions) lists the tokens held so far', async () => {
    const { service, feed } = account(active);
    expect(await service.endSessions(id)).toEqual({ refreshTokensRevoked: 2, feedWritten: true });
    expect(feed.sessionsEnded).toHaveBeenCalledWith(did, expect.any(Number));
    expect(feed.accountDisabled).not.toHaveBeenCalled();
  });

  it('signalDisabled repeats everything disable does after the state, and changes no state', async () => {
    const { service, prisma, redis, feed, ssf, audit } = account({
      ...active,
      disabledAt: new Date(),
    });
    expect(await service.signalDisabled(id, { actor: 'cli:scripts/account' })).toEqual({
      signalled: true,
      feedWritten: true,
    });
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
    expect(prisma.agent.updateMany).toHaveBeenCalled();
    expect(redis.set).toHaveBeenCalledWith(
      `session:cutoff:${id}`,
      expect.any(String),
      expect.any(Number),
    );
    expect(feed.accountDisabled).toHaveBeenCalledWith(did, expect.any(Number));
    expect(ssf.emit).toHaveBeenCalledWith(expect.objectContaining({ subject: did }));
    expect(audit.recordRow).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'admin.user.disabled',
        metadata: expect.objectContaining({ again: true }),
      }),
    );
  });

  it('signalDisabled refuses an account that is not disabled', async () => {
    const { service, feed } = account(active);
    await expect(service.signalDisabled(id)).rejects.toThrow('not disabled');
    expect(feed.accountDisabled).not.toHaveBeenCalled();
  });

  it('suspending a client lists the client', async () => {
    const row = {
      clientId: 'inite-x',
      name: 'X',
      redirectUris: [],
      suspendedAt: null,
      softwareFingerprint: 'f',
      softwareId: null,
    };
    const prisma = withChangeTransaction({
      oAuthClient: {
        findUnique: jest.fn(async () => row),
        update: jest.fn(async () => row),
        count: jest.fn(async () => 0),
      },
      refreshToken: {
        updateMany: jest.fn(async () => ({ count: 0 })),
        findMany: jest.fn(async () => []),
      },
      agent: {
        updateMany: jest.fn(async () => ({ count: 0 })),
        findMany: jest.fn(async () => []),
      },
      authorizationCode: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    });
    const feed = { clientSuspended: jest.fn(async () => true) };
    const service = inject(
      new ClientSuspensionService(
        prisma as never,
        { recordRow: jest.fn(async () => undefined) } as never,
      ),
      { feed },
    );
    await service.suspend('inite-x', { actor: 'did:key:op', reason: 'abuse' });
    expect(feed.clientSuspended).toHaveBeenCalledWith('inite-x', expect.any(Number));
  });
});

describe('GET /v1/oauth/revocations: who may read', () => {
  const page = { entries: [] };
  function controller(
    settings: Record<string, string>,
    client: { isPublic: boolean } | Error = { isPublic: false },
  ) {
    const feed = { read: jest.fn(async () => page) };
    const registry = {
      validateClientWithSecret: jest.fn(async () => {
        if (client instanceof Error) throw client;
        return client;
      }),
    };
    return {
      c: new OAuthRevocationsController(feed as never, registry as never, fakeSettings(settings)),
      feed,
      registry,
    };
  }
  const basic = (id: string, secret: string) =>
    `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;

  it('anyone, by default: the entries are hashes', async () => {
    const { c, feed } = controller({});
    expect(await c.revocations('e.1', undefined)).toBe(page);
    expect(feed.read).toHaveBeenCalledWith('e.1');
  });

  it('with REVOCATION_FEED_REQUIRES_CLIENT a reader without credentials is refused', async () => {
    const { c } = controller({ REVOCATION_FEED_REQUIRES_CLIENT: 'true' });
    await expect(c.revocations(undefined, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(c.revocations(undefined, 'Bearer x')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('credentials are checked whenever they are sent, form-decoded', async () => {
    const { c, registry } = controller({ REVOCATION_FEED_REQUIRES_CLIENT: 'true' });
    expect(await c.revocations(undefined, basic('inite-rent', 's%20e%3Acret'))).toBe(page);
    expect(registry.validateClientWithSecret).toHaveBeenCalledWith('inite-rent', 's e:cret');
  });

  it('a wrong secret and a public client are refused even while the feed is open', async () => {
    const wrong = controller({}, new UnauthorizedException());
    await expect(wrong.c.revocations(undefined, basic('a', 'b'))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    const pub = controller({}, { isPublic: true });
    await expect(pub.c.revocations(undefined, basic('a', ''))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
