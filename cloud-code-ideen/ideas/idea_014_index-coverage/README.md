# IDEA-014 — Index coverage

**Question it answers:** which Prisma queries of the Panel backend run without an index that leads with their
filter, which indexes are dead weight, and where do `schema.prisma` and the migrations disagree about what the
database really has?

Status: **PASSED as a prototype.** Run against the real sources (read-only). The independent checks are a throwaway
PostgreSQL 16 (the major version production runs, `tools/tmp-postgres.mjs`: private directory, no listener, removed on
exit) that the real migrations are applied to, and SQLite's planner on the same index set. Nothing real was connected.

## Problem

Nobody reads the indexes against the queries (the Panel's tests never run a database). `@@index([type, value])` looks like it serves a lookup by `value`;
it does not (btree prefix rule). A comment in `routes/v1/index.ts` says exactly that it does ("a straightforward
indexed lookup rather than a scan"). The first exploration listed index suspects as agent claims (E1), and
`AGENTS.md` records one deferred index (`@@index([value])`) as a decision that needs a deploy slot, not as a measured
cost. The production database is built from the migrations, not from `schema.prisma`, so the two can differ without
any test noticing.

## Is it new?

Yes for this repository: no script reads queries against indexes, and nothing compares the replayed migrations with
the schema. The E1 item "Prisma indexes" in FINDINGS is now checked and replaced by F-021 to F-024. Tools such as
`pg_stat_statements` or `EXPLAIN` on production would show real cost; they need the deployed database, which this
workspace must not touch.

## What it is

* `src/schema.ts` — reads `schema.prisma` as text: models, `@@map`, columns, relations with `fields:`/`onDelete`,
  `@id`/`@unique`/`@@id`/`@@unique`/`@@index` (sort options stripped), compound unique selector names.
* `src/migrations.ts` — replays the SQL of every migration in folder order and keeps what an index needs:
  `CREATE TABLE` (primary key), `CREATE [UNIQUE] INDEX` (multi-line, `IF NOT EXISTS`, `USING`, partial `WHERE`),
  `DROP INDEX`, `DROP TABLE`, `RENAME TO`, `ADD`/`DROP CONSTRAINT`.
* `src/queries.ts` — finds `db.<model>.<op>(…)` with the TypeScript compiler API and reduces each `where` to
  *equality columns, range columns, text-match columns, relation filters* per OR-branch (AND merges, OR forks,
  spreads and conditionals fork, NOT adds nothing, branches capped at 16, anything unreadable is marked partial and
  never read as "no filter").
* `src/coverage.ts` — the btree prefix rule: an index helps through its leading columns when they are constrained by
  equality, then one range column or the ORDER BY may follow; partial indexes are ignored (no planner proves a
  query's `WHERE` implies theirs). Verdicts: `point` (unique index fully constrained, at most one row, nothing to
  sort), `indexed`, `range-only`, `relation`, `unknown`, `unfiltered`, `scan`; a query is as good as its worst
  OR-branch. The order is `covered` (the index gives it; columns fixed by an equality do not count), `partial` (the
  index gives the start, the rest is sorted within ties; PostgreSQL 13 and later do that as an incremental sort, from
  memory of its notes) or `needed`.
* `src/analyze.ts` — ties it together and applies the rules below. `LARGE_MODELS` is a list I wrote of the tables
  that grow with customer data; it decides severity, not the verdict.
* `src/sqlite.ts` — builds the same tables and indexes in SQLite (`node:sqlite`) and reads `EXPLAIN QUERY PLAN`.
* `src/report.ts`, `bin/coverage.mjs` — `INDEX-COVERAGE.md` and a line-number-free baseline `index-baseline.json`;
  `--check=baseline.json` fails only when a kind of finding is *more frequent* than the baseline (ratchet).

| rule | meaning |
|---|---|
| I1 | filter on a large table that no index serves (warn) |
| I2 | unfiltered read of a large table without `take` (not counts, not writes) |
| I3 | `contains`/`startsWith`/`endsWith` on a large table (a btree cannot serve it) |
| I4 | an index finds the rows, the ORDER BY sorts afterwards |
| I5 | part of the filter could not be read (spread, variable) |
| D1 | an index exists only in `schema.prisma` or only in the migrated database |
| D2 | a verdict differs between schema and database |
| F1 | foreign key without an index that starts with it (warn on large tables) |
| X1 | a plain index that is a leading prefix of another (or equals a unique one) |

## Result on the real Panel

215 Prisma calls in `apps/server` and `apps/ingress-api`, 32 models, 102 declared indexes.

* **I1, seven large-table scans** (F-021): four counts of `Ban` by `bannedAt`, the lookup of `PlayerIdentifier` by
  `value`, and the hourly retention deletes of `ServerMetrics` and `DevLogBatch`.
* **F1, eight foreign keys without a leading index**, two on large tables: `Ban.playerId` and
  `DevLogBatch.playerId` (F-022). `License` deletion cascades to `Player` and then to `Ban` per player.
* **X1, nine redundant indexes**, five of them a `@unique` next to an `@@index` on the same column(s) (F-023).
* **D1, two differences** between `schema.prisma` and the migrations (F-024): `bans_licenseId_idx` exists only in
  the database; the partial unique index of open `PlayerSession` rows exists only in a migration.
* D2: none, no query changes verdict between schema and database.

`INDEX-COVERAGE.md` lists every call that no index serves (also on small tables) and the index inventory per model.

## Measured on a throwaway PostgreSQL 16 (synthetic rows, this sandbox)

`scripts/measure.mjs` builds the real schema from the migrations, fills it (300 000 bans, 150 000 players, 600 000
identifiers, 648 000 metric rows, 100 000 dev-log batches) and times the questions behind the findings; the result is
`PG-MEASUREMENTS.md` (medians of five runs, warm cache). Orders of magnitude, not production latency:

| question | today | with the index |
|---|---|---|
| count bans of the last 24 h | Seq Scan, 87–128 ms | Bitmap Index Scan on `bannedAt`, 3 ms |
| identifier lookup by `value` alone | Seq Scan, 96 ms | 0.11 ms with an index on `value`; **0.14 ms with the existing `(type, value)` index if `type` is given** |
| load the bans of 500 players (an `include`) | Seq Scan, 56 ms | 5.6 ms with an index on `bans.playerId` |
| delete the 500 players of one license (cascade) | 29–30 s, of which `bans_playerId_fkey` 17 s and `dev_log_batches_playerId_fkey` 10 s | 9.9 s (the `dev_log_batches` key is still unindexed) |
| hourly `DELETE FROM server_metrics WHERE timestamp < …` | Seq Scan over 648 000 rows, 157 ms | not measured with an index |
| one export page of a 100 000-ban license | Sort over all its bans, 33–39 ms | 2 ms with `(licenseId, bannedAt, id)` for the first page; a deep page written as Prisma's `OR` keyset stays at 60–68 ms (index scan + filter), written as a row-value comparison 2 ms |
| 50 000 inserts with a duplicate index next to a unique constraint | 530 ms | 800 ms with the duplicate (+50 %) |

## Verification

Run: `node --no-warnings --test "test/*.test.mjs"` (or `node tools/run-all-tests.mjs` at the workspace root).

| What | Evidence |
|---|---|
| Schema, migration replay (order, drop, rename, constraints, partial, multi-line) and query extraction on hand-written inputs, including every operator, wrapper, cap and unknown shape | executed |
| Prefix rule, ranking of several indexes, sort coverage, point lookups, worst-branch | executed |
| **The 44 real migrations are applied to PostgreSQL 16.15 from an empty database** (all apply); the replayed index set equals `pg_index` exactly (104 indexes: name, table, columns, unique, primary, partial); the 33 foreign keys the schema declares equal `pg_constraint` including their delete behaviour; "has a leading index" for each foreign key equals the planner's choice with sequential scans forbidden | executed (PostgreSQL 16, no data) |
| **PostgreSQL's planner as the oracle for the verdicts:** all readable OR-branches of the real queries (≥ 180) agree; on 1500 random index sets × query shapes (tables with 20 000 rows and `ANALYZE`): whenever the analysis says `scan`, PostgreSQL finds no index with a constrained leading column; whenever it says `indexed` or `range-only`, a table that has *only* the chosen index is served exactly that way, and with all indexes present PostgreSQL still takes an equality prefix; a `covered` order needs no Sort and a `partial` order an Incremental Sort on a single-index table with sequential scans, bitmap scans (and for `covered` full sorts) forbidden | executed (PostgreSQL 16) |
| Known divergence, pinned by a test: PostgreSQL uses a partial index when the query implies its predicate (`left_at IS NULL`); the analysis ignores partial indexes | executed |
| **SQLite as a second independent planner:** 1500 random index sets × query shapes (some indexes partial or unique, ORDER BY of one or two columns); the kind (`indexed`/`range-only`/`scan`) must equal SQLite's plan; a "sort covered" verdict must mean SQLite sorts nothing (neither `FOR ORDER BY` nor `FOR LAST TERM OF ORDER BY`), a "partial" verdict must mean SQLite forced onto that very index (`INDEXED BY`) sorts only the last terms; a point lookup needs no sort in SQLite either; non-vacuity counters for sorts, partial sorts, point sorts and partial indexes | executed (SQLite, not PostgreSQL) |
| Every readable OR-branch of the real queries (≥ 180) equals SQLite's plan on the migrated indexes; all 33 real foreign keys: "has a leading index" equals SQLite searching the child by that key | executed (real Panel sources, read-only) |
| Counts equal independent text counts (models, indexes, Prisma call sites); the seven scans, two drifts, nine redundant indexes and several verdicts pinned from my own reading of the code and the migrations | executed / read by me |
| Rules I1–I5, D1, D2, F1, X1 each fire on an invented world and stay quiet on the neighbouring case | executed |
| Report and CLI: line-number-free keys, committed baseline equals the current result, ratchet fails only on worse | executed |
| **123 mutations** of `schema/migrations/queries/coverage/analyze/sqlite/report` (each broken in a temp copy, the other tests run against it) | each caught |

The first round of mutation testing left 27 of 94 breaks undetected. That produced: tests for operators, wrappers and
the 16-branch cap; a real analyzer test world; the rule that a point lookup needs no sort (SQLite agrees); partial
indexes that no longer hide behind the signature of a full index; an ORDER BY column that an equality fixes no longer needs the index to give the order (noticed while designing the keyset query of IDEA-010; SQLite agrees); and three pieces of dead code deleted (a
`!t` check in the drift rule, the shorthand-`where` branch, an unreachable relation-operator branch).

## Limits — read before trusting it

* **The verdict is the btree prefix rule, checked against PostgreSQL 16 on synthetic data, not against production.** A
  `range-only` verdict means "an index can serve a range on its first column"; whether the planner prefers it depends on
  selectivity (the random test shows cases where it takes another path). Partial indexes whose predicate the query implies
  are used by PostgreSQL and ignored here (pinned). The rule also differs where the planner picks a sequential scan although an index could serve (small tables, low selectivity), and on
  **PostgreSQL 18, which added skip scans** for multicolumn btree indexes (from memory of its release notes, not checked here): a lookup by `value` on `(type, value)`
  could then be served when `type` has few distinct values. The production compose file pins `postgres:16-alpine`
  (E2), where the rule holds.
* **Table sizes are assumed.** `LARGE_MODELS` is my list; the scans of small tables are shown in the report but not
  warned about. No row counts were available.
* SQLite agrees with the prefix rule on the shapes tested; it shares that rule and nothing else, so it cannot
  catch a wrong rule — only a wrong implementation of it.
* Relation sub-filters (`where: { license: { … } }`) are marked `relation` and not analysed; `orderBy` on a relation
  is not followed; `include`/`select` joins are not read; raw SQL (`$queryRaw`) is invisible.
* A `where` built in a helper or a variable is `unknown` (I5), not guessed. 14 sites are in that class.
* Only `apps/server` and `apps/ingress-api` are scanned, and only direct `db.`/`tx.` calls with the Prisma client
  names. A client under another variable name is missed.
* Expression indexes, `INCLUDE` columns, `DESC` ordering and operator classes are not modelled; a trigram index
  for I3 would be an expression/GIN index and is not recognised either.
* `@@index` options (`type: Hash`, `map:`) and `@@fulltext` are ignored.
* Duplicate detection (X1) compares column lists, not sort direction or opclass.

## What a change in the Panel would look like (proposal only, nothing applied)

Adding `node ideas/idea_014_index-coverage/bin/coverage.mjs Panel --check=index-baseline.json` to CI would make a
new scan on a large table, a new unindexed foreign key or a schema/migration difference fail the build until the
baseline is regenerated on purpose. The individual fixes (an index on `Ban.bannedAt`, on `Ban.playerId`, on
`PlayerIdentifier.value`; removing the nine redundant indexes; declaring or documenting the two drifts) are schema
changes: additive, but on large tables `CREATE INDEX` without `CONCURRENTLY` takes a write lock, which `AGENTS.md`
Regel Nr. 4 puts behind an explicit owner decision and a deploy slot. Not done here.
