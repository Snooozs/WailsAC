-- Anti-Solo Session is an opt-in detection. Persist the disabled key and advance the policy
-- revision so an already-running resource never receives a changed configuration under an old
-- revision during a rolling deploy.
ALTER TABLE "licenses"
ALTER COLUMN "configuration" SET DEFAULT '{"Teleport":false,"NoClip":false,"SpeedHack":false,"Invisible":false,"GiveWeapon":false,"InfiniteAmmo":false,"AimBot":false,"ExplosiveBullets":false,"SpawnVehicle":false,"SpawnPed":false,"SpawnObject":false,"SpawnExplosion":false,"InvisibleExplosion":false,"SpawnParticle":false,"AttachedParticle":false,"SilentAim":false,"Magneto":false,"Anti-Invincible V2":false,"AntiSoloSession":false}'::jsonb;

UPDATE "licenses"
SET
  "configuration" = jsonb_set(
    COALESCE("configuration", '{}'::jsonb),
    '{AntiSoloSession}',
    'false'::jsonb,
    true
  ),
  "policyRevision" = "policyRevision" + 1,
  "updatedAt" = CURRENT_TIMESTAMP
WHERE NOT (COALESCE("configuration", '{}'::jsonb) ? 'AntiSoloSession');
