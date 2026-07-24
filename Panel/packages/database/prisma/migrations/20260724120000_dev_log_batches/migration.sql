-- CreateTable
CREATE TABLE "dev_log_batches" (
    "id" TEXT NOT NULL,
    "licenseId" TEXT NOT NULL,
    "encryptedKey" TEXT NOT NULL,
    "iv" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "authTag" TEXT NOT NULL,
    "severityCounts" JSONB NOT NULL,
    "entryCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dev_log_batches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "dev_log_batches_licenseId_createdAt_idx" ON "dev_log_batches"("licenseId", "createdAt");

-- AddForeignKey
ALTER TABLE "dev_log_batches" ADD CONSTRAINT "dev_log_batches_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "licenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
