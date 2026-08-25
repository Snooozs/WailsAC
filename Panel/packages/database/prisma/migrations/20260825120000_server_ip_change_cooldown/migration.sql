-- Tracks the last serverIp change made by a non-platform-admin, enforcing the once-per-week
-- change limit for owners. Nullable: existing licenses have never recorded a limited change,
-- so their owner's first change is immediately allowed.
ALTER TABLE "licenses"
ADD COLUMN "serverIpChangedAt" TIMESTAMP(3);
