-- AlterEnum
ALTER TYPE "LicenseType" ADD VALUE 'LIFETIME';

-- AlterTable
ALTER TABLE "licenses" ALTER COLUMN "expiresAt" DROP NOT NULL;

-- CreateTable
CREATE TABLE "redemption_keys" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "licenseType" "LicenseType" NOT NULL,
    "durationDays" INTEGER,
    "redeemedAt" TIMESTAMP(3),
    "redeemedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "redemption_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "redemption_keys_code_key" ON "redemption_keys"("code");

-- CreateIndex
CREATE INDEX "redemption_keys_code_idx" ON "redemption_keys"("code");

-- AddForeignKey
ALTER TABLE "redemption_keys" ADD CONSTRAINT "redemption_keys_redeemedByUserId_fkey" FOREIGN KEY ("redeemedByUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
