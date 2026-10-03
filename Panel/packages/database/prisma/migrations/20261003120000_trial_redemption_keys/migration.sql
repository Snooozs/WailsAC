-- Additive only: bot-minted trial keys. Existing keys keep NULL in all three columns and redeem
-- exactly as before.
ALTER TABLE "redemption_keys" ADD COLUMN "redeemBy" TIMESTAMP(3);
ALTER TABLE "redemption_keys" ADD COLUMN "licenseExpiresAt" TIMESTAMP(3);
ALTER TABLE "redemption_keys" ADD COLUMN "discordId" TEXT;

CREATE INDEX "redemption_keys_discordId_idx" ON "redemption_keys"("discordId");
