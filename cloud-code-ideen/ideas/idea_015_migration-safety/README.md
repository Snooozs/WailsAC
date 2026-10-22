# IDEA-015 — Migration safety linter, held to a real PostgreSQL

**Question it answers:** AGENTS.md rule 4 says migrations are additive and backward compatible, that nothing is
deleted, renamed or narrowed that running code or older resources read, and that no default is turned "on" for existing
licenses. Today that sentence is enforced by reading. Can it be checked by a tool, and can the tool be trusted?

Status: **PASSED as a prototype.** A linter over `Panel/packages/database/prisma/migrations/*/migration.sql`, read only,
plus PostgreSQL 16 oracles that run the real migrations on a throwaway cluster. Nothing in the Panel was changed, no CI was
changed, no real database was touched.

## Problem

* The CI deploy applies migrations to an **empty** database (`.github/workflows/ci.yml`, `prisma migrate deploy`, read).
  A migration that fails only when rows exist cannot fail there. Two of the 44 real migrations do (measured below).
* Nothing in the repository checks a migration file (searched for linters, `migrate diff`, `migrate status`: none; the
  existing tests pin individual migration files as text).
* The newest migration (`20261010120000_unique_account_and_member`) calls itself "Additive" and adds two unique indexes
  that fail on duplicates. Its author knew and wrote `scripts/check-unique-duplicates.sql` by hand. That is the right
  instinct, done manually, for one file.

## Is it new?

Yes for this repository. The generic idea (migration linters such as Squawk) is not new; what is specific here is that
the rules are the owner's rule 4, that they know the Panel's policy columns (`configuration`, `settings`,
`gameplayProofEnabled`, `policyRevision`), and that every claim of the tool is held to PostgreSQL.

## What it is

* `src/sql.ts` — tokenizer and statement splitter that agrees with the server: quotes, `E'..'`, dollar quoting, nested
  block comments, `BEGIN ATOMIC` function bodies.
* `src/classify.ts` — one statement becomes the operations it performs (add/drop column, type change, constraints,
  indexes, enum values, UPDATE/INSERT/DELETE incl. data-changing `WITH`, `DO` bodies scanned for the same).
* `src/locks.ts` — per operation: strongest lock, rewrite yes/no/depends, scan, index build.
* `src/rules.ts` — rules M1–M12, the history cut (`since`), acknowledgement markers.
* `src/preflight.ts` — read-only SELECTs that say whether a migration will fail on the rows that exist (see below).
* `src/report.ts`, `bin/migration-lint.mjs` — text, Markdown and JSON output, exit code 1 on a failing finding.
* `MIGRATION-SAFETY.md` — the report for the 44 real migrations. `MIGRATION-EFFECTS.md` — what each migration really
  did on PostgreSQL, next to what the linter said (`scripts/effects-report.mjs`).

### Rules

| rule | what it finds | severity |
|---|---|---|
| M0 | the file cannot be read completely (unterminated string, comment, dollar quote) | error |
| M1 | DROP TABLE/COLUMN/TYPE, TRUNCATE, DELETE (error); DROP INDEX/CONSTRAINT (warn) | error / warn |
| M2 | RENAME of a column, table, type, enum value (error); of an index or constraint (info) | error / info |
| M3 | type change, SET NOT NULL, ADD COLUMN NOT NULL without default (error); new UNIQUE/PRIMARY KEY/FOREIGN KEY/CHECK or unique index, DROP DEFAULT (warn) — on tables that already exist | error / warn |
| M4 | a lock that blocks traffic while it works: index build, constraint validation, rewrite, `SET NOT NULL` scan; error on the tables that grow with players and logs, warn/info elsewhere | error / warn / info |
| M5 | UPDATE/INSERT/DELETE on existing customer tables: needs the owner's say-so for this step (rule 4) | error |
| M6 | the header says "additive" (or "nothing dropped…") and the file has M1/M2/M3-error/M5/M12 findings | error |
| M7 | UPDATE of `licenses.configuration`/`settings`/`gameplayProofEnabled` without raising `policyRevision` (only once that column exists) | error |
| M8 | a `DO` block, an unrecognised statement (cannot be classified), a SELECT | warn / info |
| M9 | an enum value added and used in the same file (PostgreSQL rejects it before commit) | error / warn |
| M10 | `CREATE INDEX CONCURRENTLY` next to other statements (cannot run in a multi-statement string) | error |
| M11 | `BEGIN`/`COMMIT` inside the file | warn |
| M12 | an UPDATE or a column default that switches something **on** for existing/new licenses | error |

**History.** Rule 4 dates from the production release (2026-09-30). `--since 20260930000000` (the default) marks older
migrations *historic*: their findings are listed but never fail. Migration files cannot be edited after they were
applied, so acknowledgements cannot live in old files; the cut is the honest alternative to a baseline file.

**Acknowledgements.** `-- wails-migration-ok: M3 <reason of at least 8 characters>` before the first statement waives that
rule for the file, directly above a statement (no blank line) for that statement only. A marker without a reason, with
an unknown rule or matching nothing is itself a finding. M5 does not waive M12.

**Pre-flight queries.** For every M3 finding the report can carry a read-only SELECT that finds the rows that would make
the migration fail (duplicates for a unique index, NULLs for `SET NOT NULL`, orphans for a foreign key, rows violating a
CHECK, any row for a NOT NULL column without default). `bin/migration-lint.mjs --preflight` prints them as a SQL script.

## Design decisions

* **PostgreSQL decides what a file means.** The splitter is checked against the server, not against a reading of the
  grammar (below).
* **Rules over existing tables only.** A table created in the same file is empty and unlocked; narrowing it is harmless.
* **Severity follows consequence, not syntax.** A unique index on a small table is a warning (it can fail), the index
  build lock is information there and an error on `bans`, `players`, `server_logs`, … (`LARGE_TABLES`, mirrors IDEA-014).
* **`IF EXISTS` does not hide the finding.** The drop may be a no-op, the message says so; one real no-op exists in
  the history (below).
* **The policy columns are options**, not magic: `policyTable`, `policyColumns`, `policyRevisionColumn`.

## Verification

Run: `node --no-warnings --test "test/*.test.mjs"` (PostgreSQL tests skip when no server is installed).

| What | Evidence |
|---|---|
| **Splitter vs PostgreSQL:** 150 random files of hostile statements (semicolons in strings, `E'..\\'..'`, `$tag$`, nested comments, quoted identifiers, `a$$b` identifiers, `DO`, `BEGIN ATOMIC … CASE … END`) are run whole through psql and statement by statement as split here: same count, same results | executed on PostgreSQL 16.15 |
| **Catalog diff over the 44 real migrations:** applied in order to a throwaway cluster that holds one coherent synthetic row in every table; for each migration, what was lost/tightened/redefined/changed is compared with the rules. Completeness: nothing lost, tightened or written goes unreported. Precision: every DROP without `IF EXISTS` names something really lost; every type change/SET NOT NULL/unique/constraint finding matches the catalog | executed |
| Migrations that **fail with rows present**: exactly two (`20260711223205`, `20260713021806`, both ADD COLUMN NOT NULL without default); the linter calls both an M3 error; from an empty database all 44 apply, as in CI | executed |
| M12 vs the database: a migration changes the licenses default → M12 exactly when the resulting default contains a `true` | executed |
| M7 vs the rows: `configuration`/`settings` changed with `policyRevision` unchanged → M7, and only that (one hit) | executed |
| **Lock modes** (pg_locks inside a transaction), **rewrite** (relfilenode), **scan/build** (the statement fails on a violating row), and whether `CREATE INDEX` blocks an INSERT while `… CONCURRENTLY` does not (a background build with a slow expression, an INSERT with `lock_timeout`) — 40 statements, plus the two index builds | executed |
| The volatility tables vs `pg_proc` (found `txid_current` wrong, `timezone`/`to_timestamp` ambiguous) | executed |
| 69 hand-written fixtures: expected rules by hand, and applied to PostgreSQL to compare effect and prediction; `ALTER TYPE ADD VALUE` used in the same file and `CREATE INDEX CONCURRENTLY` in a multi-statement string fail on PostgreSQL | executed |
| Pre-flight queries on 300 random tables: a query finds something **exactly when the statement fails** (11 kinds, both outcomes occur for each); the generated queries equal the hand-written `check-unique-duplicates.sql` on 25 random datasets; every query runs in a `READ ONLY` transaction | executed |
| **320 deliberate breaks** of `sql.ts`, `classify.ts`, `locks.ts`, `rules.ts`, `preflight.ts`, `report.ts` (every pattern occurs exactly once; one at a time in a copy of `src/`) | executed: all 320 caught by the other tests, 0 survivors (about 16 minutes on 4 cores; the survivors of earlier rounds were dead code, missing tests or wrong patterns and were removed or fixed, not excused) |

## What running it on the real history found

(`MIGRATION-SAFETY.md`, `MIGRATION-EFFECTS.md`; every number from the run, not estimated)

* With the cut at the release, **nothing fails**; two warnings remain: the unique indexes of `20261010120000` (M3,
  with the pre-flight queries equal to the owner's hand-written script).
* Without the cut (`--since all`), the pre-release history contains violations of rule 4 in every category: drops,
  NOT NULL without default, data writes, a missing revision bump, defaults switched on.
* `20260813160000_disable_unverified_detection_rollout` rewrites `licenses.configuration` of every license **without
  raising `policyRevision`**, although the column had existed since `20260729090000` (F-026). All later configuration
  migrations raise it.
* Two migrations fail on a database with rows, and CI cannot see that (F-027).
* One `IF EXISTS` finding is a no-op on PostgreSQL: `DROP CONSTRAINT IF EXISTS "bans_licenseId_playerId_key"` targets a
  unique *index*, which is dropped by the next migration.
* The first version of the classifier missed `WITH … UPDATE` (a data-changing CTE, `20260905120000`); the catalog
  oracle found it. The first version of the volatility table listed `txid_current` as volatile; `pg_proc` said stable.

## Limits — read before trusting it

* **Static analysis of statement shape.** A `DO` block is opaque (the statements spotted inside are heuristics); dynamic
  SQL (`EXECUTE`) is invisible; a view, trigger or function body is not analysed.
* **Whether code that still runs would fail is a judgement.** "Older code reads this column" is assumed for every drop;
  the tool cannot know that nothing reads it. That is what acknowledgements are for.
* **`ALTER COLUMN TYPE` rewrites are "depends".** Whether `text`→`varchar(n)` rewrites depends on the types; the tool
  does not track column types through the history.
* **Table size is a list**, not a measurement (`LARGE_TABLES`).
* **How Prisma sends a migration is not verified here.** M9 and M10 hold for a file sent to PostgreSQL as one
  multi-statement string (one implicit transaction; checked with `psql -c`). Whether the migrate engine does exactly that
  was not run (no Prisma engine is installed in this sandbox).
* **Locks are measured for PostgreSQL 16.15 on an empty-ish table.** Lock *waiting* behind a long query on production, and
  the duration of a build on real table sizes, are not measured.
* **The oracle's data is one row per table.** It finds failures that need any row; it does not find failures that need a
  specific shape of production data. The pre-flight queries exist for that.
* The pre-flight queries ignore collations with non-deterministic comparison and do not cover type changes.
* Nothing was hooked into CI; the CLI is a file in this workspace. How to hook it is a decision for the Panel team:
  `node cloud-code-ideen/ideas/idea_015_migration-safety/bin/migration-lint.mjs --dir Panel/packages/database/prisma/migrations`
  returns 0 on the repository as checked out.
