-- 0043_client_suspension — additive: five nullable columns and two indexes on
-- oauth_clients. Safe on a live database: adding nullable columns rewrites
-- nothing, and the table holds one row per client.
--
-- suspendedAt / suspendedReason / suspendedBy: an operator's suspension of a
-- client (src/oauth/client-suspension.ts). Null on every existing row, so no
-- client changes state by this migration.
--
-- softwareId / softwareFingerprint: what a self-registered client said about
-- the software it is, kept so that a registration repeating a suspended
-- client's identity is refused. Null on existing rows; the fingerprint of an
-- existing row is written when that row is suspended.
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "suspendedAt" TIMESTAMP(3);
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "suspendedReason" TEXT;
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "suspendedBy" TEXT;
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "softwareId" TEXT;
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "softwareFingerprint" TEXT;

CREATE INDEX IF NOT EXISTS "oauth_clients_softwareId_idx" ON "oauth_clients"("softwareId");
CREATE INDEX IF NOT EXISTS "oauth_clients_softwareFingerprint_idx" ON "oauth_clients"("softwareFingerprint");
