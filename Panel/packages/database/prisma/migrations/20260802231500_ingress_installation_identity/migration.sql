-- Canonicalize every existing IP pin before ingress switches from a table scan to the unique
-- lookup. Semantic duplicates deliberately make this migration fail instead of authenticating
-- an arbitrary license; the conflicting pins must be resolved by an operator first.
UPDATE "licenses"
SET "serverIp" = CASE
  WHEN "serverIp"::inet = '::1'::inet THEN '127.0.0.1'
  ELSE HOST("serverIp"::inet)
END
WHERE "serverIp" IS NOT NULL;

ALTER TABLE "licenses"
ADD COLUMN "installationPublicKey" VARCHAR(128),
ADD COLUMN "installationKeyId" VARCHAR(64),
ADD COLUMN "installationEnrolledAt" TIMESTAMP(3),
ADD COLUMN "installationEnrollmentExpiresAt" TIMESTAMP(3),
ADD COLUMN "installationRotationPending" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "licenses_installationKeyId_key"
ON "licenses"("installationKeyId");
