ALTER TABLE "user" ADD COLUMN "legacyKeyLookupHash" VARCHAR(64);

CREATE UNIQUE INDEX "user_legacyKeyLookupHash_key" ON "user"("legacyKeyLookupHash");
