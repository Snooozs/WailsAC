ALTER TABLE "licenses" ADD COLUMN "gameplayProofEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "licenses" ADD COLUMN "settings" JSONB NOT NULL DEFAULT '{}';

ALTER TABLE "bans" DROP CONSTRAINT IF EXISTS "bans_licenseId_playerId_key";
ALTER TABLE "bans" ADD COLUMN "revokedAt" TIMESTAMP(3);
ALTER TABLE "bans" ADD COLUMN "revokedBy" TEXT;
CREATE INDEX "bans_licenseId_playerId_bannedAt_idx" ON "bans"("licenseId", "playerId", "bannedAt");
CREATE INDEX "bans_licenseId_revokedAt_idx" ON "bans"("licenseId", "revokedAt");

CREATE TYPE "DevLogScope" AS ENUM ('SERVER', 'PLAYER');
ALTER TABLE "dev_log_batches" ADD COLUMN "scope" "DevLogScope" NOT NULL DEFAULT 'SERVER';
ALTER TABLE "dev_log_batches" ADD COLUMN "playerId" TEXT;
CREATE INDEX "dev_log_batches_licenseId_scope_createdAt_idx" ON "dev_log_batches"("licenseId", "scope", "createdAt");
ALTER TABLE "dev_log_batches" ADD CONSTRAINT "dev_log_batches_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "players"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "versions" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "coupons" ADD COLUMN "validLatestVersions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "pending_payments" ADD COLUMN "couponId" TEXT;
CREATE INDEX "pending_payments_couponId_idx" ON "pending_payments"("couponId");
ALTER TABLE "pending_payments" ADD CONSTRAINT "pending_payments_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "coupons"("id") ON DELETE SET NULL ON UPDATE CASCADE;
