-- Preserve the existing aggregate while switching to second precision for real session tracking.
ALTER TABLE "players" ADD COLUMN "playTimeSeconds" INTEGER NOT NULL DEFAULT 0;
UPDATE "players"
SET "playTimeSeconds" = GREATEST(0, "playTimeMinutes") * 60;
ALTER TABLE "players" DROP COLUMN "playTimeMinutes";

ALTER TABLE "player_identifiers"
  ADD COLUMN "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "seenCount" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "isCurrent" BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX "player_identifiers_playerId_isCurrent_idx"
  ON "player_identifiers"("playerId", "isCurrent");

CREATE TABLE "player_sessions" (
  "id" TEXT NOT NULL,
  "licenseId" TEXT NOT NULL,
  "playerId" TEXT NOT NULL,
  "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leftAt" TIMESTAMP(3),
  "durationSeconds" INTEGER,
  "dropReason" TEXT,
  CONSTRAINT "player_sessions_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "player_sessions"
  ADD CONSTRAINT "player_sessions_licenseId_fkey"
  FOREIGN KEY ("licenseId") REFERENCES "licenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "player_sessions"
  ADD CONSTRAINT "player_sessions_playerId_fkey"
  FOREIGN KEY ("playerId") REFERENCES "players"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "player_sessions_licenseId_joinedAt_idx"
  ON "player_sessions"("licenseId", "joinedAt");
CREATE INDEX "player_sessions_playerId_joinedAt_idx"
  ON "player_sessions"("playerId", "joinedAt");
CREATE INDEX "player_sessions_licenseId_leftAt_idx"
  ON "player_sessions"("licenseId", "leftAt");

-- A restart/race may replay the same live snapshot, but a player can only have one open session.
CREATE UNIQUE INDEX "player_sessions_one_open_per_player"
  ON "player_sessions"("playerId") WHERE "leftAt" IS NULL;
