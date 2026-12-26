-- 0048_client_metadata_document_mark — additive: one boolean column on
-- oauth_clients. Safe on a live database: a column with a constant default
-- rewrites nothing, and the table holds one row per client.
--
-- metadataDocument: the row was made from a Client ID Metadata Document
-- (src/oauth/client-metadata-document.ts). Until now such a row was told
-- apart by its shape (a URL client id, public, no secret in use); a document
-- client may now authenticate by key, so the shape no longer says it.
--
-- The rows the old rule named are marked, so every client that was refreshed
-- from its document before this migration still is. No other row changes.
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "metadataDocument" BOOLEAN NOT NULL DEFAULT false;

UPDATE "oauth_clients"
   SET "metadataDocument" = true
 WHERE "clientId" LIKE 'https://%'
   AND "isPublic" = true
   AND "tokenEndpointAuthMethod" = 'none'
   AND "metadataDocument" = false;
