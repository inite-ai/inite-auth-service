-- 0040_operator_client_flags — additive columns with defaults, two bounded
-- backfills. Adding a column with a constant default rewrites nothing
-- (PostgreSQL 11+); the UPDATEs touch the oauth_clients table only (tens of
-- rows) and are idempotent.
--
-- See docs/TOKEN-ACCEPTANCE.md.
--
-- machineOperator: a client_credentials client may hold operator scopes
-- (`admin`, `scim:*`) only when marked. Clients that already hold a SCIM
-- scope on that grant are marked, so provisioning keeps working; a client
-- holding only `admin` is not, and loses nothing it could still use: no
-- machine token passes the admin guards any more.
--
-- operatorClaims: tokens issued to this client may state an operator's
-- power. First-party confidential clients are marked, which is today's
-- behaviour for the deployment's own products; public and self-registered
-- clients are not.
--
-- familyStartedAt: the sign-in a refresh-token family counts its absolute
-- lifetime from. Null on existing rows (they count from createdAt), so no
-- backfill and no rewrite.
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "machineOperator" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "operatorClaims" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "familyStartedAt" TIMESTAMP(3);

UPDATE "oauth_clients"
SET "machineOperator" = true
WHERE "machineOperator" = false
  AND 'client_credentials' = ANY ("allowedGrants")
  AND "allowedScopes" && ARRAY['scim:read', 'scim:write']
  AND "clientId" NOT LIKE 'dcr\_%';

UPDATE "oauth_clients"
SET "operatorClaims" = true
WHERE "operatorClaims" = false
  AND "firstParty" = true
  AND "isPublic" = false
  AND "clientId" NOT LIKE 'dcr\_%';
