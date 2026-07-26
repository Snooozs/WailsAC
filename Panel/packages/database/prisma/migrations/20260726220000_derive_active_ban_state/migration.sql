-- Ban activity is derived from the durable Ban rows (`revokedAt` + `expiresAt`).
-- The denormalized player flag drifted when a ban expired or one of several bans was revoked.
ALTER TABLE "players" DROP COLUMN "isBanned";
