import type { RefusalReason } from '../../common/problem/refusal-reasons';

/** Why a client metadata document was refused: the `reason` of its security event (refusal-reasons.ts). */
export type MetadataRefusal = RefusalReason &
  (
    | 'documents_disabled'
    | 'host_denied'
    | 'host_not_allowed'
    | 'rate_limited'
    | 'document_unreachable'
    | 'document_invalid'
    | 'name_reserved'
    | 'auth_method_downgrade'
    | 'daily_cap'
  );

/** A client metadata document that could not be fetched or says what a client may not claim. */
export class MetadataDocumentError extends Error {
  /** For `auth_method_downgrade`: the stored method and the one the document declared. */
  methods?: { from: string; to: string };

  constructor(
    message: string,
    readonly reason: MetadataRefusal = 'document_invalid',
  ) {
    super(message);
  }
}
