import { UnauthorizedException } from '@nestjs/common';
import { emitSecurityEvent } from '../security-events/emit';
import { MetadataDocumentError } from './contracts/metadata-document.error';
import { hostOfClientId } from './client-metadata-hosts';

const DOWNGRADE_EVENT_EVERY_MS = 3600 * 1000;
const MAX_REMEMBERED = 1000;
/** client_id URL -> when its downgrade was last written as an event. Kept in this process. */
const downgradeWritten = new Map<string, number>();

/** For tests: forget which downgrades were written. */
export function resetDowngradeEvents(): void {
  downgradeWritten.clear();
}

/**
 * A stored key client whose document stopped declaring the key: a change of
 * trust that was refused, written as its own event and never sampled. The
 * refusal repeats on every request that names the client, so the event is
 * written once an hour per client: anyone can name a client_id, and that must
 * not fill the table.
 */
function noteDowngrade(clientId: string, methods: { from: string; to: string }): void {
  const last = downgradeWritten.get(clientId);
  if (last !== undefined && Date.now() - last < DOWNGRADE_EVENT_EVERY_MS) return;
  downgradeWritten.delete(clientId);
  if (downgradeWritten.size >= MAX_REMEMBERED) {
    const oldest = downgradeWritten.keys().next().value;
    if (oldest !== undefined) downgradeWritten.delete(oldest);
  }
  downgradeWritten.set(clientId, Date.now());
  emitSecurityEvent({
    event: 'client.auth_method.downgrade_refused',
    // The host only, as for every refusal of a document.
    details: { host: hostOfClientId(clientId), from: methods.from, to: methods.to },
  });
}

/**
 * What a refused metadata document becomes for the caller: `invalid_client`
 * with the reason in words, and a `client.metadata.refused` security event
 * that names the host that was asked for. A refused downgrade of the
 * authentication method is `client.auth_method.downgrade_refused` instead.
 * Any other error is itself.
 */
export function metadataRefusal(clientId: string, err: unknown): unknown {
  if (!(err instanceof MetadataDocumentError)) return err;
  if (err.methods) {
    noteDowngrade(clientId, err.methods);
  } else {
    emitSecurityEvent({
      event: 'client.metadata.refused',
      reason: err.reason,
      // The host only: a client_id URL is the caller's own text, path and query included.
      details: { host: hostOfClientId(clientId) },
    });
  }
  return new UnauthorizedException(`Invalid client: ${err.message}`);
}
