-- Fresh licenses must receive the same usable configuration the dashboard displays before the
-- user saves anything. Otherwise the FiveM health report correctly flags configLoaded=false.
ALTER TABLE "licenses"
ALTER COLUMN "configuration" SET DEFAULT '{"Teleport":true,"NoClip":true,"SpeedHack":true,"Invisible":true,"GiveWeapon":true,"InfiniteAmmo":true,"AimBot":true,"ExplosiveBullets":true,"SpawnVehicle":true,"SpawnPed":true,"SpawnObject":true,"SpawnExplosion":true,"InvisibleExplosion":true,"SpawnParticle":true,"AttachedParticle":true,"SilentAim":false,"Magneto":false,"Anti-Invincible V2":false}'::jsonb;

-- Repair licenses created under the old '{}' default without overwriting any configuration a
-- user has already saved.
UPDATE "licenses"
SET "configuration" = '{"Teleport":true,"NoClip":true,"SpeedHack":true,"Invisible":true,"GiveWeapon":true,"InfiniteAmmo":true,"AimBot":true,"ExplosiveBullets":true,"SpawnVehicle":true,"SpawnPed":true,"SpawnObject":true,"SpawnExplosion":true,"InvisibleExplosion":true,"SpawnParticle":true,"AttachedParticle":true,"SilentAim":false,"Magneto":false,"Anti-Invincible V2":false}'::jsonb,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "configuration" = '{}'::jsonb;
