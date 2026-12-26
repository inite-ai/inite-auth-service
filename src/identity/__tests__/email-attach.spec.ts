import { HttpException } from '@nestjs/common';
import { EmailAttachService } from '../email-attach.service';
import { ATTACH_ANSWER, EmailAttachController } from '../email-attach.controller';
import { IdentityEmailService } from '../identity-email.service';
import { mailedTokenHash } from '../pending-email-change';
import { UnverifiedAccountsService } from '../../account/unverified-accounts.service';
import { EmailRequirementService } from '../../account/email-requirement.service';
import { REQUIRE_EMAIL_FOR_TOKENS, REQUIRE_EMAIL_SINCE } from '../../auth/email-required';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { fakeSignupPolicy } from '../../common/signup/signup-policy.test-fixture';
import { SIGNUP_REFUSED_MESSAGE } from '../../common/signup/signup-policy.service';
import { openMailBudget, spentMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../../security-events/security-events.test-fixture';
import { emailLookup } from '../../common/email-identity.test-fixture';

/**
 * An account created by wallet or Telegram adds its first e-mail address.
 * The address answers to the rules of a password sign-up; the answer never
 * says whether another account has it; and the mailed link completes only
 * in a browser signed in to the account that asked.
 */
const SINCE = '2026-12-01T00:00:00.000Z';
const ACCOUNT = {
  id: 'u1',
  email: null,
  createdAt: new Date('2026-12-02T00:00:00Z'),
  pendingEmail: null,
  pendingEmailExpires: null,
};

let events: CapturedSecurityEvents;
beforeEach(() => (events = captureSecurityEvents()));
afterEach(() => events.restore());

function build(
  opts: {
    account?: Record<string, unknown>;
    taken?: Record<string, unknown> | null;
    budget?: ReturnType<typeof openMailBudget>;
    env?: Record<string, string>;
  } = {},
) {
  const account = opts.account ?? ACCOUNT;
  const prisma = {
    $queryRaw: emailLookup(),
    user: {
      findUnique: jest.fn(async (args: { where: { id?: string; email?: string } }) =>
        args.where.id ? account : (opts.taken ?? null),
      ),
      update: jest.fn(async () => account),
      findMany: jest.fn(async () => []),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    oAuthIdentity: { findFirst: jest.fn(async () => null) },
  };
  const mail = {
    sendEmailChangeVerification: jest.fn(async () => true),
    sendAlreadyRegistered: jest.fn(async () => true),
  };
  const limits = {
    countChangeRequest: jest.fn(async () => undefined),
    codeIssued: jest.fn(async () => undefined),
  };
  const settings = fakeSettings({ [REQUIRE_EMAIL_SINCE]: SINCE, ...opts.env });
  const displace = { displaceForAttach: jest.fn(async () => 0) };
  const service = new EmailAttachService(
    prisma as never,
    mail as never,
    { get: () => 'https://auth.example' } as never,
    settings,
    fakeSignupPolicy(opts.env),
    opts.budget ?? openMailBudget(),
    limits as never,
    displace as never,
  );
  return { service, prisma, mail, limits, displace };
}

describe('asking for a link to a first address', () => {
  it('says whether the step applies, from the same rule the token valves use', async () => {
    await expect(build().service.status('u1')).resolves.toEqual({
      required: true,
      pendingEmail: null,
    });
    const old = { ...ACCOUNT, createdAt: new Date('2026-11-01T00:00:00Z') };
    await expect(build({ account: old }).service.status('u1')).resolves.toMatchObject({
      required: false,
    });
    await expect(
      build({ env: { [REQUIRE_EMAIL_FOR_TOKENS]: 'false' } }).service.status('u1'),
    ).resolves.toMatchObject({ required: false });
  });

  it('stores only the hash of the token and mails a link that says it is an attach', async () => {
    const { service, prisma, mail, displace } = build();
    await service.request('u1', 'owner@example.org');
    const data = (
      prisma.user.update.mock.calls[0] as unknown as [{ data: Record<string, unknown> }]
    )[0].data;
    const link = (
      mail.sendEmailChangeVerification.mock.calls[0] as unknown as [unknown, string]
    )[1];
    const token = new URL(link).searchParams.get('token') as string;
    expect(new URL(link).searchParams.get('type')).toBe('attach');
    expect(data).toMatchObject({
      pendingEmail: 'owner@example.org',
      pendingEmailTokenHash: mailedTokenHash(token),
    });
    expect(JSON.stringify(data)).not.toContain(token);
    // The account's address itself does not change until the link is followed.
    expect(data).not.toHaveProperty('email');
    expect(displace.displaceForAttach).toHaveBeenCalledWith('u1', 'owner@example.org');
  });

  it.each([
    ['a domain of the disposable-mail list', 'x@mailinator.com', {}],
    [
      'a domain the operator blocked',
      'x@blocked.example',
      { SIGNUP_BLOCKED_EMAIL_DOMAINS: 'blocked.example' },
    ],
  ])(
    'refuses %s with the answer a sign-up gets, before anything is counted or mailed',
    async (_what, email, env) => {
      const { service, prisma, mail, limits } = build({ env });
      await expect(service.request('u1', email)).rejects.toMatchObject({
        status: 400,
        message: SIGNUP_REFUSED_MESSAGE,
      });
      expect(limits.countChangeRequest).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(mail.sendEmailChangeVerification).not.toHaveBeenCalled();
      expect(events.records).toEqual([
        expect.objectContaining({
          event: 'signup.refused',
          door: 'email-change',
          reason: 'disposable_domain',
        }),
      ]);
    },
  );

  it('an address another account has: the same answer, nothing stored, and its verified owner is told by mail', async () => {
    const { service, prisma, mail } = build({ taken: { emailVerified: true, disabledAt: null } });
    await expect(service.request('u1', 'taken@example.org')).resolves.toBeUndefined();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(mail.sendEmailChangeVerification).not.toHaveBeenCalled();
    expect(mail.sendAlreadyRegistered).toHaveBeenCalledWith('taken@example.org');
  });

  it('an address an unverified sign-up is waiting on: the same answer, and no mail at all', async () => {
    const { service, prisma, mail } = build({ taken: { emailVerified: false, disabledAt: null } });
    await expect(service.request('u1', 'waiting@example.org')).resolves.toBeUndefined();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(mail.sendAlreadyRegistered).not.toHaveBeenCalled();
  });

  it('the controller answers the same words in every one of those cases', async () => {
    for (const taken of [null, { emailVerified: true, disabledAt: null }]) {
      const controller = new EmailAttachController(build({ taken }).service);
      await expect(controller.request('u1', { email: 'someone@example.org' })).resolves.toEqual(
        ATTACH_ANSWER,
      );
    }
    const spent = new EmailAttachController(build({ budget: spentMailBudget() }).service);
    await expect(spent.request('u1', { email: 'someone@example.org' })).resolves.toEqual(
      ATTACH_ANSWER,
    );
  });

  it('over the budget for mail to unproven addresses nothing is stored or sent', async () => {
    const { service, prisma, mail } = build({ budget: spentMailBudget() });
    await service.request('u1', 'owner@example.org');
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(mail.sendEmailChangeVerification).not.toHaveBeenCalled();
  });

  it("counts against the account's daily number of requests, and stops there", async () => {
    const { service, limits, prisma } = build();
    limits.countChangeRequest.mockRejectedValue(new HttpException('later', 429));
    await expect(service.request('u1', 'owner@example.org')).rejects.toMatchObject({ status: 429 });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('is not a way to change an address the account already has', async () => {
    const { service } = build({ account: { ...ACCOUNT, email: 'has@example.org' } });
    await expect(service.request('u1', 'other@example.org')).rejects.toMatchObject({ status: 400 });
  });
});

describe('requests waiting at one domain make room for a newer one', () => {
  function unverified(older: Array<{ id: string }>, env: Record<string, string> = {}) {
    const prisma = {
      $queryRaw: emailLookup(),
      user: {
        findMany: jest.fn(async () => older),
        updateMany: jest.fn(async () => ({ count: older.length })),
      },
    };
    return { service: new UnverifiedAccountsService(prisma as never, fakeSettings(env)), prisma };
  }

  it('keeps the newest SIGNUP_PENDING_PER_DOMAIN_LIMIT and drops the links of the older ones, not the accounts', async () => {
    const { service, prisma } = unverified([{ id: 'a' }, { id: 'b' }]);
    await expect(service.displaceForAttach('u1', 'me@corp.example')).resolves.toBe(2);
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['a', 'b'] }, email: null },
      data: { pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpires: null },
    });
  });

  it('counts nothing at a shared mailbox provider, or with the limit off', async () => {
    const shared = unverified([{ id: 'a' }]);
    await expect(shared.service.displaceForAttach('u1', 'me@gmail.com')).resolves.toBe(0);
    expect(shared.prisma.user.findMany).not.toHaveBeenCalled();
    const off = unverified([{ id: 'a' }], { SIGNUP_PENDING_PER_DOMAIN_LIMIT: '0' });
    await expect(off.service.displaceForAttach('u1', 'me@corp.example')).resolves.toBe(0);
  });
});

describe('the mailed link adds the address', () => {
  const TOKEN = 'a'.repeat(64);
  function build2(admitProof = jest.fn(async () => undefined)) {
    const pending = {
      id: 'u1',
      email: null,
      pendingEmail: 'owner@example.org',
      pendingEmailExpires: new Date(Date.now() + 60_000),
    };
    const prisma = {
      $queryRaw: emailLookup(),
      user: {
        findFirst: jest.fn(async () => null),
        findUnique: jest.fn(async () => pending),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const accountState = { endSessions: jest.fn(async () => undefined) };
    const limits = {
      codeIssued: jest.fn(async () => undefined),
      wrongCode: jest.fn(async () => undefined),
    };
    const service = new IdentityEmailService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      accountState as never,
      { admitProof, assertEmailAllowed: jest.fn() } as never,
      openMailBudget(),
      limits as never,
    );
    return { service, prisma, accountState, admitProof, limits };
  }

  it('in the browser signed in to that account: verified, the session kept, the proof counted for its domain', async () => {
    const { service, prisma, accountState, admitProof } = build2();
    await expect(service.verifyEmail(TOKEN, { sessionUserId: 'u1' })).resolves.toMatchObject({
      success: true,
    });
    expect(admitProof).toHaveBeenCalledWith({
      email: 'owner@example.org',
      door: 'email-change',
      userId: 'u1',
    });
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'u1', pendingEmailTokenHash: mailedTokenHash(TOKEN) },
        data: expect.objectContaining({ email: 'owner@example.org', emailVerified: true }),
      }),
    );
    expect(accountState.endSessions).not.toHaveBeenCalled();
  });

  it.each([
    ['a browser that is not signed in', undefined],
    ['a browser signed in to another account', 'u2'],
  ])('from %s nothing happens and the link keeps working', async (_who, sessionUserId) => {
    const { service, prisma, admitProof, limits } = build2();
    await expect(service.verifyEmail(TOKEN, { sessionUserId })).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    expect(admitProof).not.toHaveBeenCalled();
    // A real link in the wrong browser is not a wrong code against anybody.
    expect(limits.wrongCode).not.toHaveBeenCalled();
  });

  it("over the domain's share of new verified accounts it answers 429 and the link is not used up", async () => {
    const full = jest.fn(async () => {
      throw new HttpException('later', 429);
    });
    const { service, prisma } = build2(full);
    await expect(service.verifyEmail(TOKEN, { sessionUserId: 'u1' })).rejects.toMatchObject({
      status: 429,
    });
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });
});

describe('accounts that never add an address', () => {
  const NOW = new Date('2026-12-10T00:00:00Z');
  function unverified(env: Record<string, string>) {
    const prisma = {
      $queryRaw: emailLookup(),
      user: {
        count: jest.fn(async () => 4),
        findMany: jest.fn(async () => [{ id: 'a' }, { id: 'b' }]),
        deleteMany: jest.fn(async () => ({ count: 2 })),
      },
    };
    return { service: new UnverifiedAccountsService(prisma as never, fakeSettings(env)), prisma };
  }

  it('are matched only while the rule holds them: created since its line, older than the TTL, nothing granted', () => {
    const where = unverified({ [REQUIRE_EMAIL_SINCE]: SINCE }).service.unattachedWhere(NOW);
    expect(where).toMatchObject({
      email: null,
      passwordHash: null,
      disabledAt: null,
      createdAt: { gte: new Date(SINCE), lt: new Date(NOW.getTime() - 72 * 3600 * 1000) },
      memberships: { none: {} },
      refreshTokens: { none: {} },
      oauthConsents: { none: {} },
      passkeys: { none: {} },
      // An account an organisation's SAML signs in, or a Telegram user a bot proved, is not held and never removed.
      oauthIdentities: {
        none: { OR: [{ provider: { startsWith: 'saml:' } }, { provider: 'telegram' }] },
      },
    });
  });

  it.each([
    ['the rule is off', { [REQUIRE_EMAIL_SINCE]: SINCE, [REQUIRE_EMAIL_FOR_TOKENS]: 'false' }],
    ['no line is drawn', {}],
  ])('are never matched while %s', async (_why, env) => {
    const { service, prisma } = unverified({ ...env, UNVERIFIED_ACCOUNT_PRUNE_ENABLED: 'true' });
    expect(service.unattachedWhere(NOW)).toBeNull();
    await expect(service.pruneUnattached(NOW)).resolves.toEqual({ dryRun: true, count: 0 });
    expect(prisma.user.deleteMany).not.toHaveBeenCalled();
  });

  it('are only counted while the prune switch is off (the default)', async () => {
    const { service, prisma } = unverified({ [REQUIRE_EMAIL_SINCE]: SINCE });
    await expect(service.pruneUnattached(NOW)).resolves.toEqual({ dryRun: true, count: 4 });
    expect(prisma.user.deleteMany).not.toHaveBeenCalled();
  });

  it('are removed by the same switch and TTL as unverified e-mail accounts', async () => {
    const { service, prisma } = unverified({
      [REQUIRE_EMAIL_SINCE]: SINCE,
      UNVERIFIED_ACCOUNT_PRUNE_ENABLED: 'true',
    });
    await expect(service.pruneUnattached(NOW)).resolves.toEqual({ dryRun: false, count: 2 });
    expect(prisma.user.deleteMany).toHaveBeenCalledWith({
      where: { AND: [service.unattachedWhere(NOW), { id: { in: ['a', 'b'] } }] },
    });
  });
});

describe('the line the rule applies from', () => {
  function requirement(env: Record<string, string | undefined>) {
    const values = { ...env };
    const store = {
      invalidate: jest.fn(async () => undefined),
      set: jest.fn(async (key: string, value: string) => void (values[key] = value)),
    };
    const settings = {
      flag: (k: string) => (values[k] ?? 'true') === 'true',
      value: (k: string, fallback = '') => values[k] ?? fallback,
    };
    return { service: new EmailRequirementService(store as never, settings as never), store };
  }
  const NOW = new Date('2026-12-24T12:00:00.000Z');

  it('is written once, the first time the server runs with the rule on', async () => {
    const { service, store } = requirement({});
    await expect(service.ensureSince(NOW)).resolves.toBe(NOW.toISOString());
    await expect(service.ensureSince(new Date('2027-01-01T00:00:00Z'))).resolves.toBe(
      NOW.toISOString(),
    );
    expect(store.set).toHaveBeenCalledTimes(1);
    expect(store.set).toHaveBeenCalledWith(REQUIRE_EMAIL_SINCE, NOW.toISOString());
  });

  it('is left alone when an operator set it, and not written while the rule is off', async () => {
    const set = requirement({ [REQUIRE_EMAIL_SINCE]: SINCE });
    await expect(set.service.ensureSince(NOW)).resolves.toBe(SINCE);
    expect(set.store.set).not.toHaveBeenCalled();
    const off = requirement({ [REQUIRE_EMAIL_FOR_TOKENS]: 'false' });
    await expect(off.service.ensureSince(NOW)).resolves.toBeNull();
    expect(off.store.set).not.toHaveBeenCalled();
  });

  it('a store that cannot be written holds nobody and does not stop the server', async () => {
    const { service, store } = requirement({});
    store.set.mockRejectedValue(new Error('db down'));
    await expect(service.ensureSince(NOW)).resolves.toBeNull();
  });
});
