// Hand-written migrations, one idea each. `expect` lists rule:severity pairs the linter must report, `quiet` means no
// error at all. The same files are applied to PostgreSQL (test/oracle-fixtures.test.mjs) to check that what the linter
// says matches what the database did.
export const BASE_SCHEMA = `
CREATE TYPE "Kind" AS ENUM ('A', 'B');
CREATE TABLE licenses (id text PRIMARY KEY, name text NOT NULL, "configuration" jsonb NOT NULL DEFAULT '{"Teleport":false}', "settings" jsonb NOT NULL DEFAULT '{}', "policyRevision" integer NOT NULL DEFAULT 1, "gameplayProofEnabled" boolean NOT NULL DEFAULT true, kind "Kind" NOT NULL DEFAULT 'A');
CREATE TABLE players (id text PRIMARY KEY, "licenseId" text NOT NULL REFERENCES licenses(id), name text NOT NULL, note text, score integer);
CREATE TABLE bans (id text PRIMARY KEY, "licenseId" text NOT NULL REFERENCES licenses(id), reason text NOT NULL, "playerId" text);
CREATE UNIQUE INDEX bans_player_key ON bans (id, "playerId");
CREATE INDEX players_score_idx ON players (score);
CREATE TABLE notes (id text PRIMARY KEY, body text);
CREATE TABLE unused_things (id text PRIMARY KEY);
CREATE TABLE nopk (id text NOT NULL, v text);
CREATE TYPE "Unused" AS ENUM ('X');
`

export const FIXTURES = [
  // ---- additive and quiet
  { id: 'add nullable column', sql: 'ALTER TABLE "notes" ADD COLUMN "tag" TEXT;', quiet: true, absent: ['M3', 'M4'] },
  { id: 'add column with default', sql: `ALTER TABLE "notes" ADD COLUMN "tag" TEXT NOT NULL DEFAULT 'x';`, quiet: true },
  { id: 'add column with a stable default', sql: 'ALTER TABLE "players" ADD COLUMN "seenAt" TIMESTAMPTZ NOT NULL DEFAULT now();', quiet: true, absent: ['M4'] },
  { id: 'new table with its own indexes', sql: 'CREATE TABLE "extras" ("id" TEXT NOT NULL, "owner" TEXT NOT NULL, CONSTRAINT "extras_pkey" PRIMARY KEY ("id"));\nCREATE UNIQUE INDEX "extras_owner_key" ON "extras"("owner");\nCREATE INDEX "extras_id_idx" ON "extras"("id");', quiet: true, absent: ['M3', 'M4'] },
  { id: 'new table with a foreign key and a check', sql: 'CREATE TABLE "extras" ("id" TEXT PRIMARY KEY, "licenseId" TEXT NOT NULL);\nALTER TABLE "extras" ADD CONSTRAINT "extras_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "licenses"("id");\nALTER TABLE "extras" ADD CONSTRAINT ck CHECK (length("id") > 0);', quiet: true, absent: ['M3'] },
  { id: 'enum value added and not used', sql: `ALTER TYPE "Kind" ADD VALUE IF NOT EXISTS 'C';`, quiet: true, absent: ['M9'] },
  { id: 'concurrent index alone', sql: 'CREATE INDEX CONCURRENTLY "players_name_idx" ON "players"("name");', quiet: true, absent: ['M4', 'M10'] },
  { id: 'default set to all off', sql: `ALTER TABLE "licenses" ALTER COLUMN "configuration" SET DEFAULT '{"Teleport":false,"NoClip":false}';`, quiet: true, absent: ['M12'] },
  { id: 'rename of an index', sql: 'ALTER INDEX "players_score_idx" RENAME TO "players_score_idx2";', expect: ['M2:info'], quiet: true },

  // ---- M1 deletes
  { id: 'drop column', sql: 'ALTER TABLE "players" DROP COLUMN "note";', expect: ['M1:error'] },
  { id: 'drop column if exists that is not there', sql: 'ALTER TABLE "players" DROP COLUMN IF EXISTS "nothere";', expect: ['M1:error'], noop: true },
  { id: 'drop table', sql: 'DROP TABLE "unused_things";', expect: ['M1:error'] },
  { id: 'drop type', sql: 'DROP TYPE "Unused";', expect: ['M1:error'] },
  { id: 'truncate', sql: 'TRUNCATE "notes";', expect: ['M1:error'] },
  { id: 'delete with a where', sql: `DELETE FROM "notes" WHERE "id" = 'seed';`, expect: ['M1:error'] },
  { id: 'drop index', sql: 'DROP INDEX "players_score_idx";', expect: ['M1:warn'] },
  { id: 'drop constraint', sql: 'ALTER TABLE "bans" DROP CONSTRAINT "bans_licenseId_fkey";', expect: ['M1:warn'] },
  { id: 'table dropped in the file that created it', sql: 'CREATE TABLE "tmp" ("id" TEXT);\nDROP TABLE "tmp";', quiet: true, absent: ['M1'] },

  // ---- M2 renames
  { id: 'rename column', sql: 'ALTER TABLE "players" RENAME COLUMN "name" TO "displayName";', expect: ['M2:error'] },
  { id: 'rename table', sql: 'ALTER TABLE "notes" RENAME TO "memos";', expect: ['M2:error'] },
  { id: 'rename enum value', sql: `ALTER TYPE "Kind" RENAME VALUE 'A' TO 'AA';`, expect: ['M2:error'] },
  { id: 'rename type', sql: 'ALTER TYPE "Unused" RENAME TO "Unused2";', expect: ['M2:error'] },

  // ---- M3 narrowing
  { id: 'column type change', sql: 'ALTER TABLE "players" ALTER COLUMN "score" TYPE BIGINT;', expect: ['M3:error', 'M4:error'] },
  { id: 'column type change on a small table', sql: 'ALTER TABLE "notes" ALTER COLUMN "body" TYPE VARCHAR(50);', expect: ['M3:error', 'M4:warn'] },
  { id: 'column type change with using', sql: 'ALTER TABLE "players" ALTER COLUMN "score" TYPE TEXT USING "score"::text;', expect: ['M3:error'] },
  { id: 'set not null', sql: 'ALTER TABLE "players" ALTER COLUMN "note" SET NOT NULL;', expect: ['M3:error'], failsWithRows: true },
  { id: 'not null column without default', sql: 'ALTER TABLE "players" ADD COLUMN "region" TEXT NOT NULL;', expect: ['M3:error'], failsWithRows: true },
  { id: 'unique constraint', sql: 'ALTER TABLE "players" ADD CONSTRAINT "players_name_key" UNIQUE ("name");', expect: ['M3:warn'] },
  { id: 'unique index', sql: 'CREATE UNIQUE INDEX "players_lic_name_key" ON "players"("licenseId", "name");', expect: ['M3:warn'] },
  { id: 'check constraint', sql: 'ALTER TABLE "players" ADD CONSTRAINT "ck" CHECK ("score" >= 0);', expect: ['M3:warn'] },
  { id: 'foreign key', sql: 'ALTER TABLE "bans" ADD CONSTRAINT "bans_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "players"("id");', expect: ['M3:warn'] },
  { id: 'primary key on an existing table', sql: 'ALTER TABLE "nopk" ADD PRIMARY KEY ("id");', expect: ['M3:warn'] },
  { id: 'primary key', sql: 'CREATE TABLE "pk0" ("id" TEXT);\nINSERT INTO "pk0" VALUES (\'a\');\nALTER TABLE "pk0" ADD PRIMARY KEY ("id");', absent: ['M3'] },
  { id: 'drop default', sql: 'ALTER TABLE "players" ALTER COLUMN "name" DROP DEFAULT;', expect: ['M3:warn'] },

  // ---- M4 locks (tables the linter calls large: bans, players)
  { id: 'index on a large table', sql: 'CREATE INDEX "bans_reason_idx" ON "bans"("reason");', expect: ['M4:error'] },
  { id: 'index on a small table', sql: 'CREATE INDEX "notes_body_idx" ON "notes"("body");', expect: ['M4:info'], quiet: true },
  { id: 'foreign key added NOT VALID takes no long lock', sql: 'ALTER TABLE "bans" ADD CONSTRAINT "bans_pfk" FOREIGN KEY ("playerId") REFERENCES "players"("id") NOT VALID;', expect: ['M3:warn'], absent: ['M4'] },
  { id: 'foreign key on a large table validates every row', sql: 'ALTER TABLE "bans" ADD CONSTRAINT "bans_pfk2" FOREIGN KEY ("playerId") REFERENCES "players"("id");', expect: ['M3:warn', 'M4:error'] },
  { id: 'volatile default rewrites a large table', sql: 'ALTER TABLE "players" ADD COLUMN "token" TEXT DEFAULT gen_random_uuid()::text;', expect: ['M4:error'] },
  { id: 'serial column rewrites', sql: 'ALTER TABLE "players" ADD COLUMN "seq" BIGSERIAL;', expect: ['M4:error'] },
  { id: 'default of unknown volatility', sql: 'ALTER TABLE "notes" ADD COLUMN "z" INT DEFAULT mystery();', expect: ['M4:warn'], skipPg: true },
  { id: 'set not null scans a large table', sql: 'ALTER TABLE "players" ALTER COLUMN "note" SET NOT NULL;', expect: ['M3:error', 'M4:error'], failsWithRows: true },
  { id: 'add check without not valid on a large table', sql: 'ALTER TABLE "bans" ADD CONSTRAINT "ck2" CHECK (length("reason") >= 0);', expect: ['M3:warn', 'M4:error'] },

  // ---- M5 / M12 / M7 data
  { id: 'update customer rows', sql: `UPDATE "players" SET "note" = 'x' WHERE "name" = 'seed';`, expect: ['M5:error'] },
  { id: 'insert into an existing table', sql: `INSERT INTO "notes" ("id", "body") VALUES ('n1', 'x');`, expect: ['M5:error'] },
  { id: 'insert into the table created in the same file', sql: `CREATE TABLE "lookup" ("id" TEXT PRIMARY KEY);\nINSERT INTO "lookup" VALUES ('a');`, quiet: true, absent: ['M5'] },
  { id: 'update through a with', sql: `WITH x AS (SELECT id FROM players) UPDATE "players" p SET "note" = 'y' FROM x WHERE p.id = x.id;`, expect: ['M5:error'] },
  { id: 'delete through a with', sql: `WITH gone AS (DELETE FROM "notes" RETURNING id) SELECT count(*) FROM gone;`, expect: ['M1:error'] },
  { id: 'configuration turned on', sql: `UPDATE "licenses" SET "configuration" = jsonb_set("configuration", '{Teleport}', 'true'::jsonb), "policyRevision" = "policyRevision" + 1;`, expect: ['M5:error', 'M12:error'], absent: ['M7'] },
  { id: 'configuration merged with a true', sql: `UPDATE "licenses" SET "configuration" = "configuration" || '{"NoClip": true}', "policyRevision" = "policyRevision" + 1;`, expect: ['M12:error'] },
  { id: 'configuration turned off with the create-missing flag', sql: `UPDATE "licenses" SET "configuration" = jsonb_set("configuration", '{Teleport}', 'false'::jsonb, true), "policyRevision" = "policyRevision" + 1;`, expect: ['M5:error'], absent: ['M12', 'M7'] },
  { id: 'configuration changed without a revision bump', sql: `UPDATE "licenses" SET "configuration" = "configuration" || '{"NoClip": false}';`, expect: ['M5:error', 'M7:error'], absent: ['M12'] },
  { id: 'settings changed without a revision bump', sql: `UPDATE "licenses" SET "settings" = "settings" - 'X' WHERE "settings" ? 'X';`, expect: ['M7:error'], conditional: true },
  { id: 'boolean policy column turned on', sql: `UPDATE "licenses" SET "gameplayProofEnabled" = true, "policyRevision" = "policyRevision" + 1;`, expect: ['M12:error'] },
  { id: 'default turned on', sql: `ALTER TABLE "licenses" ALTER COLUMN "configuration" SET DEFAULT '{"Teleport":true}';`, expect: ['M12:error'] },
  { id: 'other column of licenses', sql: `UPDATE "licenses" SET "name" = 'x';`, expect: ['M5:error'], absent: ['M7', 'M12'] },

  // ---- M8 / M9 / M10 / M11 / M6
  { id: 'do block with a delete inside', sql: `DO $$ BEGIN DELETE FROM "notes" WHERE id = 'a'; UPDATE "players" SET note = 'q'; END $$;`, expect: ['M8:warn', 'M1:error', 'M5:error'], conditional: true },
  { id: 'statement the classifier does not know', sql: `PREPARE p1 AS SELECT 1;`, expect: ['M8:warn'] },
  { id: 'garbage statement', sql: `FROBNICATE "x";`, expect: ['M8:warn'], skipPg: true },
  { id: 'enum value used in the same file', sql: `ALTER TYPE "Kind" ADD VALUE 'C';\nUPDATE "licenses" SET kind = 'C'::"Kind";`, expect: ['M9:error'], pgFails: /unsafe use of new value/ },
  { id: 'enum value used as a default', sql: `ALTER TYPE "Kind" ADD VALUE 'D';\nALTER TABLE "licenses" ALTER COLUMN kind SET DEFAULT 'D';`, expect: ['M9:warn'], pgFails: /unsafe use of new value/ },
  { id: 'enum value added, the same text used elsewhere', sql: `ALTER TYPE "Kind" ADD VALUE 'E';\nSELECT 1 WHERE 'x' = 'y';`, quiet: true, absent: ['M9'] },
  { id: 'concurrent index next to another statement', sql: `ALTER TABLE "notes" ADD COLUMN "t2" TEXT;\nCREATE INDEX CONCURRENTLY "notes_t2_idx" ON "notes"("t2");`, expect: ['M10:error'], pgFailsAsOneString: /cannot run inside a transaction block|multi-command/ },
  { id: 'transaction control inside the file', sql: `BEGIN;\nALTER TABLE "notes" ADD COLUMN "t3" TEXT;\nCOMMIT;`, expect: ['M11:warn'] },
  { id: 'additive header over a drop', sql: `-- Additive only: nothing dropped.\nALTER TABLE "players" DROP COLUMN "note";`, expect: ['M1:error', 'M6:error'] },
  { id: 'additive header and an additive file', sql: `-- Additive: a new nullable column.\nALTER TABLE "notes" ADD COLUMN "t4" TEXT;`, quiet: true, absent: ['M6'] },
  { id: 'additive header with only a unique index', sql: `-- Additive: a unique index, nothing dropped or renamed.\nCREATE UNIQUE INDEX "notes_body_key" ON "notes"("body");`, expect: ['M3:warn'], absent: ['M6'] },
  { id: 'additive header over a data write', sql: `/* This is additive. */\nUPDATE "notes" SET body = 'x';`, expect: ['M5:error', 'M6:error'] },
  { id: 'unterminated string', sql: `ALTER TABLE "notes" ADD COLUMN "bad" TEXT DEFAULT 'oops;`, expect: ['M0:error'], skipPg: true },
]
