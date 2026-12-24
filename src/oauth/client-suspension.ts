import { BadRequestException, HttpException, UnauthorizedException } from '@nestjs/common';
import type { OAuthClient, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

/**
 * A client an operator has suspended (the kill switch,
 * client-suspension.service.ts).
 *
 * `active: false` already hides a client, but a client can write that column
 * itself: an https client_id is re-read from its own document, and the row a
 * document makes says `active: true`. Suspension is a separate state that
 * only an operator writes. While it is set the client is refused wherever a
 * client is named: authorize, the token endpoint (refresh included),
 * introspection, revocation, PAR, the device grant.
 *
 * The errors are the registered ones (RFC 6749 §5.2 and §4.1.2.1), and they
 * say "suspended": a client id is not a secret, and a developer whose client
 * stopped working should be able to tell why.
 */

export type SuspensionState = Pick<OAuthClient, 'suspendedAt'>;

export function isSuspended(client: SuspensionState | null | undefined): boolean {
  return !!client?.suspendedAt;
}

const DESCRIPTION = 'This client is suspended';

/** RFC 6749 §5.2 `invalid_client`: the token endpoint and every client-authenticated route. */
export class ClientSuspendedException extends UnauthorizedException {
  constructor() {
    super({ error: 'invalid_client', error_description: DESCRIPTION });
    this.message = DESCRIPTION;
  }
}

/** Throws {@link ClientSuspendedException} for a suspended client. */
export function assertNotSuspended(client: SuspensionState): void {
  if (isSuspended(client)) throw new ClientSuspendedException();
}

/**
 * RFC 6749 §4.1.2.1 `unauthorized_client`, for the authorization endpoint:
 * the client is known and may not ask for a code. Answered directly, never
 * by redirect: a suspended client's redirect URI is not somewhere to send a
 * person.
 */
export function suspendedAtAuthorize(e: unknown): unknown {
  if (!(e instanceof ClientSuspendedException)) return e;
  const refused: HttpException = new BadRequestException({
    error: 'unauthorized_client',
    error_description: DESCRIPTION,
  });
  refused.message = DESCRIPTION;
  return refused;
}

/**
 * What two registrations of the same software have in common when neither
 * sends a `software_id`: the name it shows and where it sends people back.
 * Case, surrounding space and the order of the URIs do not matter.
 */
export function softwareFingerprint(input: {
  name: string;
  redirectUris: readonly string[];
}): string {
  const name = input.name.normalize('NFKC').trim().toLowerCase();
  const uris = [...new Set(input.redirectUris.map((u) => u.trim()))].sort();
  return createHash('sha256')
    .update(JSON.stringify([name, uris]))
    .digest('hex');
}

/** RFC 7591 `software_id` as kept on the row: trimmed, or null when empty. */
export function softwareIdOf(raw: string | undefined | null): string | null {
  const id = (raw ?? '').trim();
  return id ? id.slice(0, 200) : null;
}

/** Suspended rows that are the same software as a registration being made. */
export function suspendedSameSoftware(identity: {
  softwareId: string | null;
  softwareFingerprint: string;
}): Prisma.OAuthClientWhereInput {
  return {
    suspendedAt: { not: null },
    OR: [
      { softwareFingerprint: identity.softwareFingerprint },
      ...(identity.softwareId ? [{ softwareId: identity.softwareId }] : []),
    ],
  };
}
