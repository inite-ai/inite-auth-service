-- 0035_app_orgs — additive: one nullable column, one new table, no backfill.
--
-- App orgs (issue #350, owner approval 08.12.2026). A client with a prefix
-- (clients/<id>.json orgsPrefix, e.g. "edu-") keeps its tenants' teams in
-- INITE ID through /v1/app-orgs: orgs, members, custom roles and invites,
-- each slug starting with that prefix. Existing clients have none, which is
-- true: none of them keeps a team here yet. clients:apply writes it from the
-- manifests. Adding a nullable column rewrites nothing.
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "orgsPrefix" TEXT;

-- An invitation into an app org. Only the SHA-256 of the token is stored;
-- the raw token is shown once, to the product, which mails it itself.
-- Single use (acceptedAt) or revoked (revokedAt), and dead after expiresAt.
CREATE TABLE IF NOT EXISTS "org_invites" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "email" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "invitedBy" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "acceptedBy" TEXT,
  "acceptedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "org_invites_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "org_invites_tokenHash_key" ON "org_invites"("tokenHash");
-- An org's pending invites: acceptedAt and revokedAt both null.
CREATE INDEX IF NOT EXISTS "org_invites_organizationId_acceptedAt_revokedAt_idx" ON "org_invites"("organizationId", "acceptedAt", "revokedAt");

ALTER TABLE "org_invites"
  ADD CONSTRAINT "org_invites_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
