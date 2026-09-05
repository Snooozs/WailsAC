ALTER TABLE "licenses"
ALTER COLUMN "configuration" SET DEFAULT '{"Teleport":false,"NoClip":false,"SpeedHack":false,"Invisible":false,"GiveWeapon":false,"InfiniteAmmo":false,"AimBot":false,"ExplosiveBullets":false,"SpawnVehicle":false,"SpawnPed":false,"SpawnObject":false,"SpawnExplosion":false,"InvisibleExplosion":false,"SpawnParticle":false,"AttachedParticle":false,"SilentAim":false,"Magneto":false,"Anti-Invincible V2":false,"AntiSoloSession":false,"AntiVehicleModifications":false}'::jsonb;

WITH cleaned AS (
  SELECT "id",
    (COALESCE("configuration", '{}'::jsonb)
      - 'AntiSpeedIncreaser' - 'AntiSpeedModifier' - 'AntiHandlingModifier')
      || '{"AntiVehicleModifications":false}'::jsonb AS configuration,
    CASE WHEN jsonb_typeof("settings"->'BypassGroups') = 'array' THEN
      jsonb_set("settings", '{BypassGroups}', COALESCE((
        SELECT jsonb_agg(CASE WHEN jsonb_typeof(g.value->'detections') = 'array' THEN
          jsonb_set(g.value, '{detections}', COALESCE((
            SELECT jsonb_agg(d.value ORDER BY d.ordinality)
            FROM jsonb_array_elements(g.value->'detections') WITH ORDINALITY d
            WHERE d.value NOT IN ('"AntiSpeedIncreaser"'::jsonb,
              '"AntiSpeedModifier"'::jsonb, '"AntiHandlingModifier"'::jsonb)
          ), '[]'::jsonb))
          ELSE g.value END ORDER BY g.ordinality)
        FROM jsonb_array_elements("settings"->'BypassGroups') WITH ORDINALITY g
      ), '[]'::jsonb))
      ELSE "settings" END AS settings
  FROM "licenses"
)
UPDATE "licenses" l SET
  "configuration" = c.configuration,
  "settings" = c.settings,
  "policyRevision" = l."policyRevision" + 1,
  "updatedAt" = CURRENT_TIMESTAMP
FROM cleaned c
WHERE l."id" = c."id"
  AND (l."configuration" IS DISTINCT FROM c.configuration OR l."settings" IS DISTINCT FROM c.settings);
