UPDATE "licenses"
SET "configuration" = jsonb_set(COALESCE("configuration", '{}'::jsonb), '{AntiSoloSession}', 'false'::jsonb),
    "policyRevision" = "policyRevision" + 1,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE ("configuration" -> 'AntiSoloSession') IS DISTINCT FROM 'false'::jsonb;
