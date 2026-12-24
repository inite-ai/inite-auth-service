-- 0042_security_events — one new table and its indexes. Additive: no existing
-- table, column or row is touched, so it is safe on a live database, and a
-- release that does not know the table runs unchanged beside it.
--
-- security_events holds the typed security events of
-- src/security-events/catalogue.ts: sign-ins by door, accounts created,
-- tokens issued, refreshed, revoked and refused, consents, client
-- registrations, operator actions, policy refusals and rate-limit hits.
-- Until now these were log lines of the container, and a deploy that
-- recreates the container removes its log. No column holds a token, a secret
-- or an e-mail address; `details` carries an allow-listed, scrubbed object.
-- Rows are inserted and read; only the retention job removes them
-- (settings SECURITY_EVENTS_RETENTION, SECURITY_EVENTS_VOLUME_RETENTION).
CREATE TABLE "security_events" (
    "id" BIGSERIAL NOT NULL,
    "ts" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "event" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,
    "door" TEXT,
    "actorKind" TEXT NOT NULL,
    "actorUserId" TEXT,
    "actorClientId" TEXT,
    "actorAgentId" TEXT,
    "onBehalfOfUserId" TEXT,
    "grantId" TEXT,
    "subjectUserId" TEXT,
    "targetType" TEXT,
    "targetId" TEXT,
    "orgId" TEXT,
    "clientId" TEXT,
    "audience" TEXT,
    "ip" TEXT,
    "ipNet" TEXT,
    "uaHash" TEXT,
    "requestId" TEXT,
    "details" JSONB,

    CONSTRAINT "security_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "security_events_ts_idx" ON "security_events"("ts" DESC);
CREATE INDEX "security_events_event_ts_idx" ON "security_events"("event", "ts" DESC);
CREATE INDEX "security_events_subjectUserId_ts_idx" ON "security_events"("subjectUserId", "ts" DESC);
CREATE INDEX "security_events_clientId_ts_idx" ON "security_events"("clientId", "ts" DESC);
CREATE INDEX "security_events_door_ts_idx" ON "security_events"("door", "ts" DESC);
