DROP INDEX IF EXISTS "licenses_installationKeyId_key";

ALTER TABLE "licenses"
DROP COLUMN IF EXISTS "installationPublicKey",
DROP COLUMN IF EXISTS "installationKeyId",
DROP COLUMN IF EXISTS "installationEnrolledAt",
DROP COLUMN IF EXISTS "installationEnrollmentExpiresAt",
DROP COLUMN IF EXISTS "installationRotationPending";
