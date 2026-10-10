-- Read-only. Lists the rows that would make the unique indexes in migration
-- 20261010120000_unique_account_and_member fail. Run it against production before the deploy:
--
--   psql "$DATABASE_URL" -f Panel/packages/database/scripts/check-unique-duplicates.sql
--
-- An empty result for both queries means the migration applies cleanly. Resolve the rows
-- deliberately (keep one, re-point the rest); do not delete them blindly.

-- Accounts sharing one provider identity (better-auth keys accounts on providerId + accountId).
SELECT "providerId", "accountId", COUNT(*) AS rows, array_agg("id") AS account_ids
FROM "account"
GROUP BY "providerId", "accountId"
HAVING COUNT(*) > 1
ORDER BY rows DESC;

-- Members sharing one Discord account within a license. NULL discordId rows are not compared,
-- because Postgres treats NULLs as distinct and the index does not constrain them either.
SELECT "licenseId", "discordId", COUNT(*) AS rows, array_agg("id") AS member_ids
FROM "members"
WHERE "discordId" IS NOT NULL
GROUP BY "licenseId", "discordId"
HAVING COUNT(*) > 1
ORDER BY rows DESC;
