-- Historical/revoked bans remain in the database, so one player must be able to receive a later
-- ban on the same server. The initial Prisma migration created this as a standalone unique index,
-- not a table constraint; the previous DROP CONSTRAINT migration therefore did not remove it.
DROP INDEX IF EXISTS "bans_licenseId_playerId_key";
