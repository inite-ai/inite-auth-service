-- 0046_superadmin_role_backfill — data only, no schema change.
--
-- An account is a superadmin by either of two things in users.metadata: the
-- `superadmin` role, or `isSuperadmin: true` (src/admin/admin-scope.ts). The
-- console shows and edits the role; the flag is invisible there, and an
-- account that has only the flag stays a superadmin when its roles are
-- emptied.
--
-- This gives the role to every account that is a superadmin by the flag
-- alone. Each of these rows resolves to superadmin before and after, and no
-- other row is touched. It is what lets a later release stop reading the
-- flag without anybody losing the console.
--
-- One kind of row gains something: the flag with no admin mark beside it
-- (no `isAdmin`, no `admin` role). Tokens issued for it already say
-- `platform_role: "superadmin"`, but AdminGuard asked for an admin mark
-- before it read the scope, so this console refused it. With the role it is
-- admitted here as well.
--
-- Bounded (accounts carrying the flag: a handful), idempotent (a second run
-- matches no row), and safe under the previous release, which reads the role
-- the same way. The flag itself is left in place.
--
-- Mirrors the reading in admin-scope.ts exactly: metadata must be an object,
-- the flag must be the JSON boolean true, and the role counts only as a
-- string element of a `roles` array. A `roles` that is not an array is not
-- read as one by the service, so it is replaced.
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
  -- IS NOT TRUE, not NOT: with no `roles` key both sides are NULL, and a row
  -- with the flag alone is exactly the one this is for.
  AND (
    jsonb_typeof("metadata" -> 'roles') = 'array'
    AND jsonb_exists("metadata" -> 'roles', 'superadmin')
  ) IS NOT TRUE;
