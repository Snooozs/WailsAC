-- CreateTable
CREATE TABLE "player_notes" (
    "id" TEXT NOT NULL,
    "licenseId" TEXT NOT NULL,
    "playerLicense" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "authorName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "player_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "player_notes_playerLicense_idx" ON "player_notes"("playerLicense");

-- CreateIndex
CREATE UNIQUE INDEX "player_notes_licenseId_playerLicense_key" ON "player_notes"("licenseId", "playerLicense");

-- AddForeignKey
ALTER TABLE "player_notes" ADD CONSTRAINT "player_notes_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "licenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;