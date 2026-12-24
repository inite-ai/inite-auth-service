-- 0039_token_use_since — additive: one row, written once.
--
-- Auth's own endpoints accept only tokens meant for Auth: the
-- first-party token now carries `aud` = the issuer and `token_use`, and a
-- client_credentials token carries `token_use: "client"`. Tokens signed by
-- the previous release have neither and live at most one hour.
--
-- This row records when the upgrade ran. The verifier reads an unmarked
-- token by its old shape only if it was signed before this moment (plus 15
-- minutes for the roll-out) and only for two hours after it
-- (src/auth/token-use.ts). After that the row means nothing and the old
-- shape is never read again. The key is not in the settings registry, so
-- the settings API cannot write it.
INSERT INTO "app_settings" ("key", "value", "updatedAt")
VALUES (
  'TOKEN_USE_ENFORCED_SINCE',
  to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  now()
)
ON CONFLICT ("key") DO NOTHING;
