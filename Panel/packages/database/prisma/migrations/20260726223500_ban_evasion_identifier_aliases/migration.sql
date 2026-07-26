CREATE TABLE "ban_identifier_aliases" (
    "id" TEXT NOT NULL,
    "banId" TEXT NOT NULL,
    "type" "IdentifierType" NOT NULL,
    "value" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seenCount" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ban_identifier_aliases_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ban_identifier_aliases_banId_type_value_key"
    ON "ban_identifier_aliases"("banId", "type", "value");
CREATE INDEX "ban_identifier_aliases_type_value_idx"
    ON "ban_identifier_aliases"("type", "value");
CREATE INDEX "ban_identifier_aliases_banId_idx"
    ON "ban_identifier_aliases"("banId");

ALTER TABLE "ban_identifier_aliases"
    ADD CONSTRAINT "ban_identifier_aliases_banId_fkey"
    FOREIGN KEY ("banId") REFERENCES "bans"("id") ON DELETE CASCADE ON UPDATE CASCADE;
