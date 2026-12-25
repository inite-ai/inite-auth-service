import { UnauthorizedException } from '@nestjs/common';
import { emitSecurityEvent } from '../security-events/emit';
import { MetadataDocumentError } from './contracts/metadata-document.error';
import { hostOfClientId } from './client-metadata-hosts';

/**
 * What a refused metadata document becomes for the caller: `invalid_client`
 * with the reason in words, and a `client.metadata.refused` security event
 * that names the host that was asked for. Any other error is itself.
 */
export function metadataRefusal(clientId: string, err: unknown): unknown {
  if (!(err instanceof MetadataDocumentError)) return err;
  emitSecurityEvent({
    event: 'client.metadata.refused',
    reason: err.reason,
    // The host only: a client_id URL is the caller's own text, path and query included.
    details: { host: hostOfClientId(clientId) },
  });
  return new UnauthorizedException(`Invalid client: ${err.message}`);
}
