-- Ban enforcement must be based on the immutable identifier set captured when the ban was
-- created, not on the player's mutable identifier history.
CREATE TABLE "ban_identifiers" (
    "id" TEXT NOT NULL,
    "banId" TEXT NOT NULL,
    "type" "IdentifierType" NOT NULL,
    "value" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ban_identifiers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ban_identifiers_banId_type_value_key"
    ON "ban_identifiers"("banId", "type", "value");
CREATE INDEX "ban_identifiers_type_value_idx"
    ON "ban_identifiers"("type", "value");
CREATE INDEX "ban_identifiers_banId_idx"
    ON "ban_identifiers"("banId");

ALTER TABLE "ban_identifiers"
    ADD CONSTRAINT "ban_identifiers_banId_fkey"
    FOREIGN KEY ("banId") REFERENCES "bans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Preserve enforcement coverage for existing bans before application code switches reads.
INSERT INTO "ban_identifiers" ("id", "banId", "type", "value", "capturedAt")
SELECT CONCAT("b"."id", ':', "pi"."id"), "b"."id", "pi"."type", "pi"."value", "b"."bannedAt"
FROM "bans" AS "b"
JOIN "player_identifiers" AS "pi" ON "pi"."playerId" = "b"."playerId"
ON CONFLICT ("banId", "type", "value") DO NOTHING;
