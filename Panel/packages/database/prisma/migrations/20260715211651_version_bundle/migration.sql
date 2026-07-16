-- CreateTable
CREATE TABLE "version_bundles" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "files" JSONB NOT NULL,
    "signature" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "version_bundles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "version_bundles_versionId_key" ON "version_bundles"("versionId");

-- AddForeignKey
ALTER TABLE "version_bundles" ADD CONSTRAINT "version_bundles_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
