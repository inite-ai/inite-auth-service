import { SetMetadata } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { ADMIN_MACHINE_SCOPES } from '../oauth/oauth-scopes.registry';

/**
 * A machine operator of this server: a `client_credentials`
 * client that may call the admin API. It is an explicit concept with four
 * conditions, all read from the client row on every request, none from the
 * token alone:
 *
 *  1. the client is one of the deployment's own (`firstParty`), was not
 *     self-registered, and is active;
 *  2. it carries the `machineOperator` mark, which only a platform operator
 *     on a fresh passkey session can set (operator-client-gate.service.ts);
 *  3. the route names the one granular scope that opens it
 *     ({@link MachineScope}), and both the token and the client row hold it.
 *     The catch-all `admin` scope opens nothing for a machine and cannot be
 *     issued on client_credentials at all;
 *  4. the call is written to the audit log with the client as the actor.
 *
 * A route without {@link MachineScope} is closed to machines. That is every
 * write of the admin API today, and in particular every setting (the
 * passkey rule, token lifetimes, registration limits), every role change and
 * every client edit, including the client's own mark and scopes.
 */
export type AdminMachineScope = (typeof ADMIN_MACHINE_SCOPES)[number];

const MACHINE_SCOPE = 'inite:admin-machine-scope';

/** Opens an admin route to a marked machine operator holding `scope`. */
export const MachineScope = (scope: AdminMachineScope) => SetMetadata(MACHINE_SCOPE, scope);

export function machineScopeOf(context: ExecutionContext): AdminMachineScope | undefined {
  return Reflect.getMetadata(MACHINE_SCOPE, context.getHandler()) as AdminMachineScope | undefined;
}
