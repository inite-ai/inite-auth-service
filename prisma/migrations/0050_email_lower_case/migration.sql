-- 0050_email_lower_case — data and one index, no column or constraint change.
--
-- An e-mail address names one account in whatever case it is typed
-- (src/common/email-identity.ts). From this release every address is
-- written in lower case; this brings the rows written before into line.
--
-- An address stored with capitals is lower-cased where no other account has
-- the same address in another case. Where one does (two accounts that
-- differ by case only), both rows are left exactly as they are: each still
-- signs in by its own spelling, and which of them keeps the address is a
-- person's decision, not a migration's. `node dist/cli/scripts/email-twins.js`
-- lists those accounts.
--
-- The unique index on "email" cannot be violated: a row is only changed
-- when no other row lower-cases to the same value, and one statement sees
-- one snapshot. Idempotent: a second run matches no row.
--
-- The previous release reads an address by exact match: while it is still
-- serving (the moments of a deploy) it finds a row changed here by the
-- lower-case spelling only. This release finds it by any.
UPDATE "users" u
SET "email" = lower(u."email")
WHERE u."email" <> lower(u."email")
  AND NOT EXISTS (
    SELECT 1 FROM "users" o
    WHERE o."id" <> u."id" AND lower(o."email") = lower(u."email")
  );

-- What a look-up by address in any case reads. Not unique: the accounts
-- that differ by case only are still there. Not CONCURRENTLY: a migration
-- runs inside a transaction (prisma migrate deploy), and the table is small
-- enough that the build holds its lock for a moment only.
CREATE INDEX IF NOT EXISTS "users_email_lower_idx" ON "users" (lower("email"));
