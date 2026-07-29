-- Redis delivery is best-effort. This revision makes the database row the authoritative,
-- monotonic source for the complete FiveM runtime policy.
ALTER TABLE "licenses"
ADD COLUMN "policyRevision" INTEGER NOT NULL DEFAULT 1;
