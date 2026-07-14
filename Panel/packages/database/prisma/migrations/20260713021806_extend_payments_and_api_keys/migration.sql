ALTER TABLE "api_keys" DROP CONSTRAINT "api_keys_licenseId_fkey";

ALTER TABLE "api_keys" DROP COLUMN "currentMonthlyUsage",
DROP COLUMN "monthlyRequestLimit",
DROP COLUMN "rateLimitPerMinute",
DROP COLUMN "tier",
ADD COLUMN     "paidHourlyLimit" INTEGER,
ADD COLUMN     "paidPlanExpiresAt" TIMESTAMP(3),
ALTER COLUMN "licenseId" SET NOT NULL;

ALTER TABLE "pending_payments" DROP COLUMN "customerEmail",
ADD COLUMN     "deliveredLicenseKey" TEXT,
ADD COLUMN     "heleketUuid" TEXT,
ADD COLUMN     "isFailed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ownerId" TEXT NOT NULL;

DROP TYPE "ApiKeyTier";

CREATE INDEX "api_keys_licenseId_idx" ON "api_keys"("licenseId");

CREATE UNIQUE INDEX "pending_payments_heleketUuid_key" ON "pending_payments"("heleketUuid");

CREATE INDEX "pending_payments_orderId_idx" ON "pending_payments"("orderId");

CREATE INDEX "pending_payments_heleketUuid_idx" ON "pending_payments"("heleketUuid");

ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "licenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pending_payments" ADD CONSTRAINT "pending_payments_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
