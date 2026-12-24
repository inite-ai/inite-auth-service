import { ForbiddenException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import type { OAuthAuditService } from '../audit/oauth-audit.service';
import type { MachinePrincipal } from '../auth/authenticated-user';
import { mayHoldOperatorScopes } from '../oauth/operator-client';
import { machineScopeOf } from './machine-operator';

const refused = () => new ForbiddenException('Admin access required');

interface Deps {
  prisma?: PrismaService;
  audit?: OAuthAuditService;
}

interface OperatorRow {
  clientId: string;
  active: boolean;
  suspendedAt: Date | null;
  firstParty: boolean;
  machineOperator: boolean;
  allowedScopes: string[];
  allowedGrants: string[];
  companyId: string | null;
}

/** The token side: a provisioned client's own token holding the route's scope. */
function tokenHolds(user: MachinePrincipal, needed: string | undefined): needed is string {
  if (!needed || !user.clientId) return false;
  if (user.dynamicClient === true || user.delegated === true) return false;
  return user.scope instanceof Set && user.scope.has(needed);
}

/** The row side: active, not suspended, first-party, marked, and still holding grant and scope. */
function rowHolds(client: OperatorRow | null, needed: string): client is OperatorRow {
  if (!client || client.active !== true || client.suspendedAt || !mayHoldOperatorScopes(client)) return false;
  return client.allowedGrants.includes('client_credentials') && client.allowedScopes.includes(needed);
}

function requestFacts(context: ExecutionContext) {
  const req = context.switchToHttp().getRequest<{
    method?: string;
    originalUrl?: string;
    url?: string;
    ip?: string;
    headers?: Record<string, string | string[] | undefined>;
  }>();
  const agent = req.headers?.['user-agent'];
  return {
    ip: req.ip ?? null,
    userAgent: typeof agent === 'string' ? agent : null,
    metadata: { method: req.method, path: (req.originalUrl ?? req.url ?? '').split('?')[0] },
  };
}

/**
 * Admits a machine to one admin route, or throws (machine-operator.ts).
 * Fails closed at every step: no scope named by the route, no client row,
 * no mark, no audit log to write to: refused.
 */
export async function admitMachineOperator(
  context: ExecutionContext,
  user: MachinePrincipal,
  deps: Deps,
): Promise<void> {
  const needed = machineScopeOf(context);
  const { prisma, audit } = deps;
  if (!prisma || !audit || !tokenHolds(user, needed)) throw refused();

  const client = await prisma.oAuthClient.findUnique({
    where: { clientId: user.clientId ?? '' },
    select: {
      clientId: true,
      active: true,
      suspendedAt: true,
      firstParty: true,
      machineOperator: true,
      allowedScopes: true,
      allowedGrants: true,
      companyId: true,
    },
  });
  if (!rowHolds(client, needed)) throw refused();

  user.operatorClient = { companyId: client.companyId };
  // The client is the actor. Awaited: an action that cannot be recorded is
  // not taken.
  await audit.record({
    event: 'admin.machine_operator',
    clientId: client.clientId,
    companyId: client.companyId,
    sub: client.clientId,
    scopes: [needed],
    success: true,
    ...requestFacts(context),
  });
}
