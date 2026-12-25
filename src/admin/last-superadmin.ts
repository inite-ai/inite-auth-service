import { ConflictException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { hasSuperadminRole, SUPERADMIN_ROLE } from './admin-scope';

/** What of an account decides whether it can act as a superadmin. */
export interface HolderState {
  metadata?: unknown;
  emailVerified?: boolean;
  disabledAt?: Date | null;
}

/**
 * A holder is an account that carries the superadmin role and can use it:
 * its e-mail is verified and it is not disabled.
 */
export function isSuperadminHolder(state: HolderState): boolean {
  const metadata = state.metadata;
  const object =
    typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  return hasSuperadminRole(object) && state.emailVerified === true && !state.disabledAt;
}

/** The same rule as a query, for counting the other holders. */
export const SUPERADMIN_HOLDER_WHERE = {
  emailVerified: true,
  disabledAt: null,
  metadata: { path: ['roles'], array_contains: [SUPERADMIN_ROLE] },
};

/**
 * Refuse a change that would leave the deployment without a holder of the
 * superadmin role: nobody could undo it from the console. `next` is the
 * account after the change, null when it is being deleted.
 */
export async function assertNotLastSuperadmin(
  prisma: Pick<PrismaService, 'user'>,
  user: { id: string } & HolderState,
  next: HolderState | null,
): Promise<void> {
  if (!isSuperadminHolder(user) || (next && isSuperadminHolder(next))) return;
  const others = await prisma.user.count({
    where: { id: { not: user.id }, ...SUPERADMIN_HOLDER_WHERE },
  });
  if (others === 0) {
    throw new ConflictException(
      'This is the last superadmin. Give the role to another verified account first.',
    );
  }
}
