-- 0044_mail_suppressions — additive: one new table, nothing existing changes.
--
-- Addresses this server does not mail while nobody has proven them. A row is
-- written when the person who got a verification, sign-in or e-mail change
-- mail says on the "this wasn't me" page that they did not ask for it. The
-- reasons bounce, complaint, unsubscribe and operator are reserved for rows
-- written from a mail provider's reports or by an operator.
--
-- addressHash: SHA-256 of the canonical form of the address (lower case, no
-- +tag; for Gmail no dots), so every spelling of one mailbox is one row.
-- expiresAt: null = until lifted; a row past it holds nothing back.
CREATE TABLE "mail_suppressions" (
    "id" UUID NOT NULL,
    "addressHash" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "lifts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "mail_suppressions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mail_suppressions_addressHash_key" ON "mail_suppressions"("addressHash");
CREATE INDEX "mail_suppressions_expiresAt_idx" ON "mail_suppressions"("expiresAt");
