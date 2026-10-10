-- Additive: two unique indexes, nothing dropped or renamed.
--
-- The statements fail on existing duplicates. The deploy runs migrate before any application
-- container is replaced, so a failure leaves the running release untouched. Run
-- scripts/check-unique-duplicates.sql first and resolve every row it reports. Nothing here
-- deletes data: which duplicate survives is an owner decision.

CREATE UNIQUE INDEX "account_providerId_accountId_key" ON "account"("providerId", "accountId");

CREATE UNIQUE INDEX "members_licenseId_discordId_key" ON "members"("licenseId", "discordId");
