-- 0049_consent_per_resource — additive: one new table. Nothing existing is
-- altered, so the previous release runs unchanged beside this one: it reads
-- and writes "oauth_consents" as before and never sees the new table.
--
-- oauth_consent_resources: what a person approved for one resource
-- (RFC 8707) of an application. Until now an approval was remembered per
-- person and application only, so a yes given for one resource also
-- answered a request for another. From this release a request that names a
-- resource is answered from the row of that resource; a request that names
-- none is answered from "oauth_consents" as before.
--
-- A child of the consent row: when the application is disconnected (by
-- either release) the row goes with it.
CREATE TABLE IF NOT EXISTS "oauth_consent_resources" (
    "id"        UUID         NOT NULL,
    "consentId" UUID         NOT NULL,
    "resourceUri" TEXT       NOT NULL,
    "scopes"    TEXT[]       NOT NULL DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "oauth_consent_resources_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "oauth_consent_resources_consentId_fkey" FOREIGN KEY ("consentId")
        REFERENCES "oauth_consents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "oauth_consent_resources_consentId_resourceUri_key"
    ON "oauth_consent_resources"("consentId", "resourceUri");

-- Existing approvals. A consent row does not say which resource it was given
-- for, but the `consent.granted` security event of each answered consent
-- screen does: the person, the application, the resource that was shown and
-- the scopes approved. A resource row is written for exactly those, limited
-- to scopes the consent row still holds and to events since that row was
-- created (an application disconnected and approved again starts over).
-- Where no such event exists nothing is assumed: the person is asked once
-- for that resource.
INSERT INTO "oauth_consent_resources" ("id", "consentId", "resourceUri", "scopes", "updatedAt")
SELECT gen_random_uuid(), g."consentId", g."resource", g."scopes", CURRENT_TIMESTAMP
  FROM (
    SELECT c."id" AS "consentId", e."audience" AS "resource", array_agg(DISTINCT s."scope") AS "scopes"
      FROM "oauth_consents" c
      JOIN "security_events" e
        ON e."event" = 'consent.granted'
       AND e."outcome" = 'success'
       AND e."subjectUserId" = c."userId"::text
       AND e."clientId" = c."clientId"
       AND e."audience" IS NOT NULL
       AND e."audience" <> ''
       AND (e."ts" AT TIME ZONE 'UTC') >= c."createdAt" - INTERVAL '5 seconds'
     CROSS JOIN LATERAL jsonb_array_elements_text(
           CASE WHEN jsonb_typeof(e."details"::jsonb -> 'scopes') = 'array'
                THEN e."details"::jsonb -> 'scopes'
                ELSE '[]'::jsonb END
         ) AS s("scope")
     WHERE s."scope" = ANY (c."scopes")
     GROUP BY c."id", e."audience"
  ) g
ON CONFLICT ("consentId", "resourceUri") DO NOTHING;
