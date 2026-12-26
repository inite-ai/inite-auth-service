-- 0054_user_locale — additive: one nullable column and a check on it. The
-- previous release neither reads nor writes the column (its inserts leave
-- it null, which the check allows), so it runs unchanged beside this one.
--
-- users."locale": the language the account's mail is written in, one of the
-- languages the sign-in pages have (src/common/locale.ts). Set at sign-up
-- from the language the person was reading, and afterwards only by the
-- person, on their account page. Null for every account made before this
-- release and for one opened where no language was known (SCIM): its mail
-- is in the language of the request that caused it, else in English.
--
-- No backfill: nothing recorded which language an existing account reads.
--
-- A new language is a new migration that replaces the check, released
-- before the code that writes the new value.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "locale" TEXT;

ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_locale_check";
ALTER TABLE "users" ADD CONSTRAINT "users_locale_check"
  CHECK ("locale" IS NULL OR "locale" IN ('en', 'ru', 'es', 'pt'));
