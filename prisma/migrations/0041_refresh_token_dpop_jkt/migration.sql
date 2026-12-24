-- 0041_refresh_token_dpop_jkt — one additive nullable column, no backfill.
--
-- dpopJkt: the RFC 7638 thumbprint of the DPoP key (RFC 9449 §5) a public
-- client's refresh token is bound to. Set when the token request that issued
-- the token carried a valid proof, and copied by every rotation, so the whole
-- family stays with one key. Null on existing rows and on tokens issued
-- without a proof: those are used as before.
ALTER TABLE "refresh_tokens" ADD COLUMN "dpopJkt" TEXT;
