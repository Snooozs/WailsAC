-- Keep every currently emitted FiveM identifier type distinct in the permanent player/ban record.
-- OTHER retains the raw prefixed value for a future identifier kind that the resource does not yet
-- know by name, so a protocol update cannot silently weaken identifier-based ban enforcement.
ALTER TYPE "IdentifierType" ADD VALUE IF NOT EXISTS 'LICENSE2';
ALTER TYPE "IdentifierType" ADD VALUE IF NOT EXISTS 'FIVEM';
ALTER TYPE "IdentifierType" ADD VALUE IF NOT EXISTS 'OTHER';
