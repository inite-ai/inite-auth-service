-- 0037_account_state — additive: five nullable columns and one unique index
-- on users, then three small data statements. Safe on a live database:
-- adding nullable columns rewrites nothing; the data statements touch only
-- rows that carry a marker or a pending link.
--
-- 1. A disabled state. Until now "banned" was written by hand as a marker in
--    passwordHash or as a far-future lockoutUntil, and only the password
--    sign-in read either. disabledAt is the state every sign-in method and
--    token path reads (src/account/account-state.ts).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "disabledAt" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "disabledReason" TEXT;

-- 2. A pending e-mail change leaves users.metadata: the new address and the
--    SHA-256 of the mailed token get columns of their own.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "pendingEmail" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "pendingEmailTokenHash" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "pendingEmailExpires" TIMESTAMP(3);
CREATE UNIQUE INDEX IF NOT EXISTS "users_pendingEmailTokenHash_key" ON "users"("pendingEmailTokenHash");

-- Rows already marked banned by hand become disabled. The markers stay as
-- they are; the application treats them as disabled too.
UPDATE "users"
   SET "disabledAt" = CURRENT_TIMESTAMP,
       "disabledReason" = 'marked banned before the disabled state existed'
 WHERE "disabledAt" IS NULL
   AND ("passwordHash" LIKE '!banned-%' OR "lockoutUntil" >= TIMESTAMP '2090-01-01');

-- Pending e-mail changes and e-mail verification links issued before this
-- migration are withdrawn: their tokens were stored readable, and from here
-- on only a hash is. The account asks for the mail again (24-hour links).
UPDATE "users"
   SET "metadata" = "metadata" - 'pendingEmailChange'
 WHERE jsonb_typeof("metadata") = 'object' AND "metadata" ? 'pendingEmailChange';
UPDATE "users"
   SET "emailVerificationToken" = NULL, "emailVerificationExpires" = NULL
 WHERE "emailVerificationToken" IS NOT NULL;
