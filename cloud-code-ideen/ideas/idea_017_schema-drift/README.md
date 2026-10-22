# IDEA-017 — Schema drift: `schema.prisma` against the migrations, on a real PostgreSQL

**Question it answers:** the Panel's database is built by 44 hand-run and Prisma-written migrations, while its code is typed by
`schema.prisma`. CI runs `prisma migrate deploy` and nothing else (`.github/workflows/ci.yml:78`): nothing compares the two. Do
they still describe the same database, and can a tool say so without the Prisma engine (which this sandbox does not have)?

Status: **PASSED as a prototype.** `bin/schema-drift.mjs` replays the migrations into a throwaway PostgreSQL 16, derives the DDL
Prisma would write for `schema.prisma` into a second one, reads both catalogs and compares them. Nothing in the Panel was
changed; no real database was touched.

**Result on the repository as checked out:** 282 columns, 72 indexes, 33 foreign keys and 10 enums compared; **4 differences**
(0 errors, 2 warnings, 2 information), all explained in `SCHEMA-DRIFT.md` (F-024 and F-031 in `FINDINGS.md`).

## How it works

1. `src/prisma-schema.ts` parses `schema.prisma` (comments, strings, attributes with named and positional arguments, lists,
   calls, multi-line attributes); what it cannot read is an error, never a guess.
2. `src/expected.ts` writes the DDL in the shape of Prisma's own migrations: scalar and native types, defaults, the default
   names (`{table}_{cols}_key|idx|fkey|pkey`, cut to PostgreSQL's 63 characters with the suffix kept), the default
   referential actions (required: `RESTRICT`, optional: `SET NULL`, update `CASCADE`).
3. PostgreSQL does the normalising: both databases are read from the catalog (`src/catalog.ts`), so a default is compared as
   PostgreSQL prints it, not as either side spells it.
4. `src/diff.ts` compares by name: enums (values, order), tables, columns (type, nullability, default), primary keys, foreign
   keys, indexes (a differently named index with the same definition is a rename, a partial one is "not expressible").
5. `--baseline` makes it usable as a check: only differences that are not in `schema-drift-baseline.json` fail.

## Verification

Run: `node --no-warnings --test test/parse.test.mjs test/expected.test.mjs test/diff.test.mjs test/report.test.mjs test/pg.test.mjs test/cli.test.mjs`
(the two `mutations*.test.mjs` files are the slow ones).

| What | Evidence |
|---|---|
| The parser agrees with plain text counts on the real schema (32 models, 10 enums, 348 fields, every attribute kind) | executed |
| The mapping, case by case, written by hand from Prisma's documented behaviour (types, defaults incl. quotes, lists, enums, names, truncation, actions) | executed |
| **The mapping against 44 migrations that Prisma wrote:** 282 columns, 72 indexes, 33 foreign keys, 10 enums agree except 4 explained items. A systematic error in the mapping would show as dozens of differences | executed on PostgreSQL 16.15 |
| 21 edits of the real `schema.prisma` (nullability, type, varchar length, default changed/removed/added, column added/removed/renamed, index added/removed, unique added/removed, foreign key action, enum value added/removed, model remapped, list default): each produces **exactly** its own new differences and removes none | executed |
| 150 random schemas (enums, lists, native types, defaults, uniques, indexes, relations with all actions): accepted by PostgreSQL, every column's type, nullability and default as PostgreSQL prints it equals a specification written in terms of that output, every index and foreign key as named; compared with themselves they differ nowhere | executed |
| 120 random single edits of random schemas (remove a column, flip nullability): found, and nothing else | executed |
| `diffCatalogs` on hand-made catalogs, each kind once, pairing of renames one to one, the order of the output | executed |
| CLI: exit codes, baseline (new / known / resolved), `--update-baseline`, json/markdown, unreadable schema, failing migration, the checked-in report equals the fresh one | executed |
| **219 deliberate breaks of `src/`**: 201 against the pure tests, 18 (the catalog query, the replay, the orchestration) against the PostgreSQL tests. The first full run left 27 and 6 alive; the missing tests were written (a relation to a non-model, a constant-name accident in the sort order, the dropped migrations database, the other schemas of a catalog…) and the second full run caught all 219 | executed |

## What it found

* **A second, independent confirmation of F-024:** `bans_licenseId_idx` (database only) and the partial unique index
  `player_sessions_one_open_per_player` (cannot be written in `schema.prisma`).
* **F-031:** `coupons.validLatestVersions` is `NOT NULL` in the database; Prisma's own list columns are nullable
  (`members.permissions` from the init migration). Which of the two Prisma's diff would call drift is not known here.
* One enum (`IdentifierType`) whose values were appended by `ALTER TYPE … ADD VALUE` in a different order than the schema lists them (harmless).
* Along the way: PostgreSQL prints a negative default as `'-5'::integer`; Prisma shortens the name of the long unique index of
  `event_routes` by cutting the table-and-column part, not the suffix (the first version of the mapping got that wrong and the
  comparison showed it as a rename).

## Limits — read before trusting it

* **The mapping is this tool's model of Prisma, not Prisma.** It was checked against the migrations Prisma wrote (above) and
  against PostgreSQL, not against the Prisma engine. A construct Prisma maps differently, and that does not occur in the 44
  migrations, would be wrong in the same direction every time.
* Not modelled, and said in the output: `@@fulltext`, `@@id` with options, composite types, views, `@db` types other than
  Text, VarChar, Char, Uuid, SmallInt, Timestamp(tz), Json(b), index options (sort order, operator classes), `@@schema`.
* Prisma ignores what it cannot write (checks, partial indexes). Whether `prisma migrate dev` would propose to *drop* them is
  Prisma's documented behaviour as read, not run here; the tool reports them as "not expressible".
* Only the `public` schema, only tables (no views, sequences, functions, triggers, privileges).
* The comparison replays the migrations on an empty database. Drift in a production database that was changed by hand is not
  visible this way.
* Hooking it into CI is a decision for the Panel team:
  `node cloud-code-ideen/ideas/idea_017_schema-drift/bin/schema-drift.mjs --baseline cloud-code-ideen/ideas/idea_017_schema-drift/schema-drift-baseline.json`
  needs the PostgreSQL server binaries (`initdb`, `pg_ctl`, `psql`): it starts and removes a cluster of its own, it does not use
  the Postgres service of the CI job, and whether the runner image carries the binaries was not checked.
