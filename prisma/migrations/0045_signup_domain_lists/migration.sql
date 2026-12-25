-- 0045_signup_domain_lists — additive: one new table, nothing existing changes.
--
-- The lists of disposable e-mail domains the service fetches by itself, one
-- row per source URL (SIGNUP_DISPOSABLE_LIST_SOURCES). The list of a source
-- is one value, read as a whole into memory at start and after a refresh and
-- replaced as a whole; `hash` lets an instance see that another one replaced
-- it. The table starts empty: the first start fetches the configured sources.
CREATE TABLE "signup_domain_lists" (
    "sourceUrl" TEXT NOT NULL,
    "domains" TEXT NOT NULL DEFAULT '',
    "domainCount" INTEGER NOT NULL DEFAULT 0,
    "hash" TEXT NOT NULL DEFAULT '',
    "etag" TEXT,
    "fetchedAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "attemptedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "lastErrorAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "signup_domain_lists_pkey" PRIMARY KEY ("sourceUrl")
);
