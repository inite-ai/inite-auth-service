import { BadRequestException } from '@nestjs/common';
import { isDynamicClientId } from './oauth-scopes.registry';
import {
  isAuthOwnResource,
  isOwnResource,
  isRegisteredResource,
  type ResourceBoundClient,
} from './resource-registry';

type MachineClient = ResourceBoundClient & { firstParty?: boolean | null };

/**
 * May this client name `audience` on client_credentials or token exchange?
 * A client with an `allowedAudiences` list is held to it by the caller; this
 * is the rule for the rest.
 *
 *  - This server's own identifier is never a machine audience for a
 *    self-registered client, whatever else is registered.
 *  - With no allow-list, a self-registered client may name a registered
 *    resource only (never a bare identifier such as "brain").
 *  - With no allow-list, a provisioned third-party client may name only
 *    itself (resource-registry.ts, isOwnResource): the empty list used to
 *    mean "any audience".
 *  - The deployment's own machine clients are left as they are: several
 *    reach another service by a bare audience today, and each is to be given
 *    its targets in `allowedAudiences` before this rule covers them.
 */
export function assertMachineAudience(client: MachineClient, audience: string): void {
  const dynamic = isDynamicClientId(client.clientId);
  if (dynamic && isAuthOwnResource(audience)) {
    throw new BadRequestException(`Audience "${audience}" is not allowed for this client`);
  }
  if ((client.allowedAudiences ?? []).length > 0) return;
  if (dynamic) {
    if (isRegisteredResource(audience)) return;
    throw new BadRequestException(`Audience "${audience}" is not a registered INITE resource`);
  }
  if (client.firstParty === true || isOwnResource(client, audience)) return;
  throw new BadRequestException(`Audience "${audience}" is not allowed for this client`);
}
