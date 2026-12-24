import type { PrismaService } from '../prisma/prisma.service';
import { isOperatorAccount } from '../auth/operator-assurance';
import { carriesOperatorClaims } from './operator-client';

/**
 * Whether the client of this grant may carry an operator's power, read from
 * its row at every issuance and rotation (operator-client.ts). The row is
 * looked up only for an operator's account: everyone else has no power to
 * carry.
 */
export async function clientCarriesOperator(
  prisma: PrismaService,
  asked: { user: { metadata?: unknown }; clientId: string },
): Promise<boolean> {
  if (!isOperatorAccount(asked.user)) return false;
  const client = await prisma.oAuthClient.findUnique({
    where: { clientId: asked.clientId },
    select: { clientId: true, operatorClaims: true, allowedGrants: true },
  });
  return carriesOperatorClaims(client);
}

/** What operatorGrant needs about this grant: the assurance and the client. */
export async function operatorGrantContext<A>(
  prisma: PrismaService,
  asked: { user: { metadata?: unknown }; clientId: string; authnContext?: A },
): Promise<{ authn?: A; clientCarries: boolean }> {
  return { authn: asked.authnContext, clientCarries: await clientCarriesOperator(prisma, asked) };
}
