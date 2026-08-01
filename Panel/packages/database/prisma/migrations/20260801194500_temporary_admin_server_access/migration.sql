CREATE TABLE "temporary_server_access" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "licenseId" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "temporary_server_access_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "temporary_server_access_userId_licenseId_key"
  ON "temporary_server_access"("userId", "licenseId");

CREATE INDEX "temporary_server_access_expiresAt_idx"
  ON "temporary_server_access"("expiresAt");

ALTER TABLE "temporary_server_access"
  ADD CONSTRAINT "temporary_server_access_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "temporary_server_access"
  ADD CONSTRAINT "temporary_server_access_licenseId_fkey"
  FOREIGN KEY ("licenseId") REFERENCES "licenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
