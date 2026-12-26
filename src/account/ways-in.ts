import { ConflictException } from '@nestjs/common';
import { refusal } from '../common/problem/refusal';

/** What is about to be taken off the account, by kind. */
export interface Removal {
  passkeys?: number;
  wallets?: number;
  identities?: number;
}

interface WaysInLookup {
  user: {
    findUnique(args: {
      where: { id: string };
      select: {
        email: true;
        passwordHash: true;
        _count: { select: { passkeys: true; wallets: true; oauthIdentities: true } };
      };
    }): Promise<{
      email: string | null;
      passwordHash: string | null;
      _count: { passkeys: number; wallets: number; oauthIdentities: number };
    } | null>;
  };
}

/**
 * Whether the account can still be reached once `removal` is gone: an address
 * a code or a link can be mailed to, a password, or a passkey, a wallet or a
 * linked identity that stays. An account with none of these could not be
 * signed in to by anyone, its owner included.
 *
 * One rule for every door that takes a sign-in method away (a passkey, a
 * wallet, a Telegram identity), so none of them can leave what another would
 * have refused.
 */
export async function hasWayInWithout(
  prisma: WaysInLookup,
  userId: string,
  removal: Removal,
): Promise<boolean> {
  const owner = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      email: true,
      passwordHash: true,
      _count: { select: { passkeys: true, wallets: true, oauthIdentities: true } },
    },
  });
  if (!owner) return false;
  if (owner.email || owner.passwordHash) return true;
  const { passkeys, wallets, oauthIdentities } = owner._count;
  return (
    passkeys - (removal.passkeys ?? 0) > 0 ||
    wallets - (removal.wallets ?? 0) > 0 ||
    oauthIdentities - (removal.identities ?? 0) > 0
  );
}

/** The refusal, worded for the method being removed. */
export const lastWayIn = (what: string): ConflictException =>
  refusal(
    new ConflictException(
      `${what} is the only way into the account. Add an email address, a password or a passkey first.`,
    ),
    'conflict',
    'last_sign_in_method',
  );
