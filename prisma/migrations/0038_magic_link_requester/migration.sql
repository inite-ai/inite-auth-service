-- 0038_magic_link_requester — additive, nullable, no backfill.
--
-- A sign-in link remembers the browser that asked for it (the SHA-256 of a
-- cookie value set at the request), so the OAuth continuation stored with
-- the link is resumed only in that browser. Null = a link from before this
-- column, or one requested without a browser: it signs in, and resumes
-- nothing. Adding a nullable column rewrites nothing.
ALTER TABLE "magic_links" ADD COLUMN IF NOT EXISTS "requesterHash" TEXT;
