-- 0047_client_demo_personas — additive: one nullable JSON column on
-- oauth_clients. Safe on a live database: adding a nullable column rewrites
-- nothing, and the table holds one row per client.
--
-- demoPersonas: the demo personas a product declares in clients/<id>.json
-- (src/organizations/demo-personas.ts), a list of { key, orgRole, name }.
-- Null on every existing row, which means the family's three personas
-- (owner, manager, staff): no client's demo changes by this migration.
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "demoPersonas" JSONB;
