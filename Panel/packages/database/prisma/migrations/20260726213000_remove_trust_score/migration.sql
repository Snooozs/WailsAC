-- The legacy heuristic trust/threat score is intentionally not part of the rewrite.
-- Remove values already persisted inside the per-license JSON settings object.
UPDATE "licenses"
SET "settings" = "settings" - 'MaxThreatScore'
WHERE "settings" ? 'MaxThreatScore';
