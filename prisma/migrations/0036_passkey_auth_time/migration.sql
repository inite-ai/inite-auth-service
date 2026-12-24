-- 0036_passkey_auth_time — additive, nullable, no backfill.
--
-- Operator power needs a recent passkey (issue #363). The time of the last
-- passkey (WebAuthn) ceremony behind a grant travels with it: the session
-- hands it to the authorization code or the device authorization, and the
-- refresh token carries it across rotation, so a refresh can tell that the
-- ceremony has aged out and stop issuing the operator claim.
-- Null = no passkey ceremony behind this grant, which is true of every
-- existing row as far as the server can tell.
-- Adding nullable columns rewrites nothing.
ALTER TABLE "authorization_codes" ADD COLUMN IF NOT EXISTS "passkeyAuthAt" TIMESTAMP(3);
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "passkeyAuthAt" TIMESTAMP(3);
ALTER TABLE "device_authorizations" ADD COLUMN IF NOT EXISTS "passkeyAuthAt" TIMESTAMP(3);
