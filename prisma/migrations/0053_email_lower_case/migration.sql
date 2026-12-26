-- 0053_email_lower_case — data only, no column, index or constraint change.
--
-- An e-mail address names one account in whatever case it is typed
-- (src/common/email-identity.ts), and every address written since that rule
-- is in lower case. This brings the rows written before it into line.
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
-- Compatible with the previous release because that release already reads
-- an address in any case (migration 0051 came with it). It must not run
-- while a release older than that is still serving: such a release reads an
-- address by exact match and would find a changed row by the lower-case
-- spelling only.
UPDATE "users" u
SET "email" = lower(u."email")
WHERE u."email" <> lower(u."email")
  AND NOT EXISTS (
    SELECT 1 FROM "users" o
    WHERE o."id" <> u."id" AND lower(o."email") = lower(u."email")
  );
