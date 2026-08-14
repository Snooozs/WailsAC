-- The legacy NoClip family currently relies on artifact-sensitive single-client contradictions.
-- Disable it for existing and future licenses until the controlled FXServer movement matrix has
-- passed; this intentionally favors no ban over an unverified default-on false positive.
UPDATE "licenses"
SET "configuration" = jsonb_set(
  COALESCE("configuration", '{}'::jsonb),
  '{NoClip}',
  'false'::jsonb,
  true
),
"policyRevision" = "policyRevision" + 1,
"updatedAt" = CURRENT_TIMESTAMP
WHERE COALESCE("configuration" ->> 'NoClip', 'false') <> 'false';

ALTER TABLE "licenses"
ALTER COLUMN "configuration" SET DEFAULT '{
  "Teleport": false,
  "NoClip": false,
  "SpeedHack": false,
  "Invisible": false,
  "GiveWeapon": false,
  "InfiniteAmmo": false,
  "AimBot": false,
  "ExplosiveBullets": false,
  "SpawnVehicle": false,
  "SpawnPed": false,
  "SpawnObject": false,
  "SpawnExplosion": false,
  "InvisibleExplosion": false,
  "SpawnParticle": false,
  "AttachedParticle": false,
  "SilentAim": false,
  "Magneto": false,
  "Anti-Invincible V2": false
}'::jsonb;
