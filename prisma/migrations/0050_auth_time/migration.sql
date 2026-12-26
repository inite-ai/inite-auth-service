-- OIDC Core §2 `auth_time`: when the session behind a grant was authenticated.
--
-- Taken from the session when an authorization code is issued (or a device
-- is approved), copied to the refresh token at the token endpoint and by
-- every rotation, and stated in the ID token. A refreshed ID token so keeps
-- the time of the sign-in instead of the time of the refresh.
--
-- Additive and nullable: the previous release neither reads nor writes these
-- columns, and rows it wrote (NULL) get an ID token without `auth_time`, as
-- before. IF NOT EXISTS so the migration can be applied twice.

ALTER TABLE "authorization_codes" ADD COLUMN IF NOT EXISTS "authTime" TIMESTAMP(3);
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "authTime" TIMESTAMP(3);
ALTER TABLE "device_authorizations" ADD COLUMN IF NOT EXISTS "authTime" TIMESTAMP(3);
