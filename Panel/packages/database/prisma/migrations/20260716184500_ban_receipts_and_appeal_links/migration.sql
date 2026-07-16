-- A server owns its appeal channel. It is copied to every Ban so an existing
-- receipt stays historically correct if the server changes its Discord later.
ALTER TABLE "licenses" ADD COLUMN "appealDiscordUrl" TEXT;

ALTER TABLE "bans"
  ADD COLUMN "ruleVersion" TEXT,
  ADD COLUMN "evidenceHash" TEXT,
  ADD COLUMN "appealDiscordUrl" TEXT;
