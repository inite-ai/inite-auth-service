import { ConflictException } from '@nestjs/common';
import { hasWayInWithout, lastWayIn } from '../ways-in';
import { IdentityService } from '../../identity/identity.service';
import { PasskeyService } from '../../auth/passkey.service';
import { refusalMark } from '../../common/problem/refusal';

type Owner = {
  email?: string | null;
  passwordHash?: string | null;
  passkeys?: number;
  wallets?: number;
  identities?: number;
};

const lookup = (owner: Owner | null) => ({
  user: {
    findUnique: jest.fn(async () =>
      owner
        ? {
            email: owner.email ?? null,
            passwordHash: owner.passwordHash ?? null,
            _count: {
              passkeys: owner.passkeys ?? 0,
              wallets: owner.wallets ?? 0,
              oauthIdentities: owner.identities ?? 0,
            },
          }
        : null,
    ),
  },
});

/** One rule for every door that takes a sign-in method off an account. */
describe('the last way into an account', () => {
  it.each<[string, Owner, Parameters<typeof hasWayInWithout>[2], boolean]>([
    ['the only wallet', { wallets: 1 }, { wallets: 1 }, false],
    ['one of two wallets', { wallets: 2 }, { wallets: 1 }, true],
    ['a wallet beside a passkey', { wallets: 1, passkeys: 1 }, { wallets: 1 }, true],
    ['the only passkey', { passkeys: 1 }, { passkeys: 1 }, false],
    ['a passkey beside a linked identity', { passkeys: 1, identities: 1 }, { passkeys: 1 }, true],
    ['both Telegram identities at once', { identities: 2 }, { identities: 2 }, false],
    [
      'the only wallet of an account with an address',
      { wallets: 1, email: 'a@x.io' },
      { wallets: 1 },
      true,
    ],
    [
      'the only wallet of an account with a password',
      { wallets: 1, passwordHash: 'h' },
      { wallets: 1 },
      true,
    ],
  ])('%s', async (_label, owner, removal, expected) => {
    expect(await hasWayInWithout(lookup(owner), 'u1', removal)).toBe(expected);
  });

  it('an account that does not exist has no way in', async () => {
    expect(await hasWayInWithout(lookup(null), 'u1', { wallets: 1 })).toBe(false);
  });

  it('is refused as a conflict with its own reason', () => {
    const refused = lastWayIn('This wallet');
    expect(refused).toBeInstanceOf(ConflictException);
    expect(refused.message).toBe(
      'This wallet is the only way into the account. Add an email address, a password or a passkey first.',
    );
    expect(refusalMark(refused)).toEqual({ code: 'conflict', reason: 'last_sign_in_method' });
  });
});

describe('unlinking a wallet', () => {
  const service = (owner: Owner) => {
    const prisma = {
      ...lookup(owner),
      wallet: {
        findFirst: jest.fn(async () => ({ id: 'w1', userId: 'u1' })),
        delete: jest.fn(async () => ({})),
      },
    };
    return { prisma, identity: new IdentityService(prisma as never, {} as never, {} as never) };
  };

  it('refuses the wallet that is the only way in, and removes nothing', async () => {
    const { prisma, identity } = service({ wallets: 1 });
    await expect(identity.unlinkWallet('u1', 'w1')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.wallet.delete).not.toHaveBeenCalled();
  });

  it('removes it when another way in stays', async () => {
    for (const owner of [
      { wallets: 2 },
      { wallets: 1, email: 'a@x.io' },
      { wallets: 1, passkeys: 1 },
    ]) {
      const { prisma, identity } = service(owner);
      await identity.unlinkWallet('u1', 'w1');
      expect(prisma.wallet.delete).toHaveBeenCalledWith({ where: { id: 'w1' } });
    }
  });
});

describe('deleting a passkey keeps the same rule', () => {
  const service = (owner: Owner) => {
    const prisma = {
      ...lookup(owner),
      passkey: {
        findFirst: jest.fn(async () => ({ id: 'p1', userId: 'u1' })),
        delete: jest.fn(async () => ({})),
      },
    };
    return {
      prisma,
      passkeys: new PasskeyService(
        prisma as never,
        { get: (_k: string, d?: string) => d } as never,
        {} as never,
      ),
    };
  };

  it('refuses the only passkey of an account with nothing else, and allows it beside a wallet', async () => {
    const alone = service({ passkeys: 1 });
    await expect(alone.passkeys.deletePasskey('u1', 'p1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(alone.prisma.passkey.delete).not.toHaveBeenCalled();

    const beside = service({ passkeys: 1, wallets: 1 });
    await beside.passkeys.deletePasskey('u1', 'p1');
    expect(beside.prisma.passkey.delete).toHaveBeenCalled();
  });
});
