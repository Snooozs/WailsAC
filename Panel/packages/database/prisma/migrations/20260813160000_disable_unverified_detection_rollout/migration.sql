-- Changed and newly ported detection semantics stay off until they have passed a controlled
-- FXServer test. Preserve every unrelated customer value while closing only this rollout set.
UPDATE "licenses"
SET "configuration" = "configuration" || '{
  "GiveWeapon": false,
  "InfiniteAmmo": false,
  "AimBot": false,
  "ExplosiveBullets": false,
  "SilentAim": false,
  "AntiLuaMenu": false,
  "AntiInfiniteStamina": false,
  "AntiWeaponSpawner": false,
  "AntiWeaponComponentModifier": false,
  "AntiWeaponDamagesModifier": false,
  "AntiNoReload": false,
  "AntiPickupSpawn": false,
  "AntiRequestControl": false,
  "AntiSpawnIsolatedVehicles": false,
  "AntiAttachVehicles": false,
  "AntiSpeedModifier": false,
  "AntiHandlingModifier": false,
  "AntiVoiceExploits": false,
  "ChatCrashPayload": false,
  "SpawnVehicle": false,
  "SpawnPed": false,
  "SpawnObject": false,
  "SpawnExplosion": false,
  "InvisibleExplosion": false,
  "SpawnParticle": false,
  "AttachedParticle": false
}'::jsonb;

ALTER TABLE "licenses"
ALTER COLUMN "configuration" SET DEFAULT '{
  "Teleport": false,
  "NoClip": true,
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
