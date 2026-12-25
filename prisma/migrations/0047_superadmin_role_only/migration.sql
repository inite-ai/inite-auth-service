-- 0047_superadmin_role_only — data only, no schema change.
--
-- This release stops reading `users.metadata.isSuperadmin`: a superadmin is
-- an account with the `superadmin` role and nothing else
-- (src/admin/admin-scope.ts). An account that is a superadmin by the flag
-- alone would lose the console and its `platform_role` claim the moment the
-- new build starts.
--
-- 0046 gave the role to every such account. This is the same statement
-- again, for a flag set between that release and this one (an operator
-- writing metadata by hand, a self-hosted install that followed the older
-- docs, a create-admin run by the release in between). It runs before the
-- new build starts and under the previous release, which reads both the
-- flag and the role, so nobody is without access at any point.
--
-- Bounded, idempotent: after 0046 it normally matches no row. The flag is
-- left in the row; nothing reads it, and a later release removes the key
-- (docs/MIGRATIONS.md: stop reading in one release, drop in the next).
UPDATE "users"
SET "metadata" = jsonb_set(
      "metadata",
      '{roles}',
      CASE
        WHEN jsonb_typeof("metadata" -> 'roles') = 'array'
          THEN ("metadata" -> 'roles') || '["superadmin"]'::jsonb
        ELSE '["superadmin"]'::jsonb
      END,
      true
    )
WHERE jsonb_typeof("metadata") = 'object'
  AND "metadata" -> 'isSuperadmin' = 'true'::jsonb
  -- IS NOT TRUE, not NOT: with no `roles` key both sides are NULL.
  AND (
    jsonb_typeof("metadata" -> 'roles') = 'array'
    AND jsonb_exists("metadata" -> 'roles', 'superadmin')
  ) IS NOT TRUE;
