# IDEA-010 — Tier-aware export of bans and logs

**Question it answers:** how can an owner take their bans and logs out of the Panel as a file — without leaking
what their role may not see, without turning player names into spreadsheet attacks, and without a request that
reads the whole table in one go?

Status: **PASSED as a prototype.** Pure code plus a demo page; executed against synthetic data through the real
Panel serializers. No route was added to the Panel and no file was written outside this workspace. The `where`
objects were also run against a **throwaway local PostgreSQL 16** with the real `bans` table (44 real migrations
replayed); no production or customer database was touched.

## Problem

There is no export anywhere in the Panel (panel inventory 2e). An owner who wants ban records for an appeal, a
spreadsheet or another tool copies rows by hand. The data is sensitive in three ways that a naive export gets wrong:

* **Tiers.** `GET /licenses/:id/bans` shows the ban reason only to the owner and `MANAGE_ADMINS`
  (`isLicenseAdminTier`), and `serializeLog` replaces detection/critical log text for everyone else. A new surface
  that reads database rows directly would bypass both.
* **Names are attacker text.** A cheater chooses the name that ends up in the ban row. A name such as
  `=HYPERLINK("http://…","x")` becomes a formula in the owner's spreadsheet (CSV injection).
* **Size.** `GET /bans` already returns the whole active list in one response (F-019). An export has to read in
  pages and stop when the connection closes.

## Is it new?

Yes: no export, no CSV code, no keyset pagination in the Panel (searched `apps`, `packages`).

## What it is

* `src/csv.ts` — RFC 4180 writer (CRLF, quoting, optional byte order mark), JSON Lines writer, the **formula guard**
  (a string cell that starts, after any leading whitespace, with `=`, `+`, `-` or `@`, or starts with a tab or
  carriage return, gets a leading apostrophe; numbers and booleans are never touched) and a file-name cleaner for the
  server name.
* `src/export.ts` — the request (`parseExportRequest`, strict: unknown fields, unknown columns, columns above the
  viewer's tier, reversed or over-long ranges, loose dates and non-existent days are errors), the flattening of a
  `serializeBan`/`serializeLog` result into columns, the keyset reader (`pages`: newest first, ties on the timestamp
  by id, stops at the row cap or when the connection closes) and `exportChunks`, which yields the file piece by piece.
* `src/where.ts` — the Prisma `where` and `orderBy` objects (state filters that mean exactly what the Bans page means
  by "active", date range, keyset cursor), built as data.
* `proposal/routes-exports.ts` — **not code of the Panel and never run**: how `POST /api/licenses/:id/exports` would
  use these pieces and the helpers the Panel already has.
* `web/` — a demo page in the Panel's look: viewer switch (owner / member with Manage bans), bans or logs, filters,
  column list with locked columns and the reason, a preview of the first rows as they will appear in the file
  (guarded cells are marked), CSV or JSON Lines, download.
* `fixtures/build.mjs` → `fixtures/data.json` — 400 bans and 600 logs, invented, run through the **real**
  `serializeBan`/`serializeLog` for both tiers. Names include formulas, commas, quotes, line breaks, tabs, CJK.

## Design decisions

* **Rows are built from the serializers' output, never from database rows.** What a tier cannot see in the page cannot
  be in a file. A test puts a canary in every reason and detail text and searches the file text.
* **A column above the viewer is left out of the file and said so, not emptied.** An empty "Reason" column would read
  as "no reason". A request that names such a column is an error (`column_not_allowed`), not a silent drop.
* **IP addresses and hardware ids are off by default** and need the admin tier. Identifier values otherwise follow
  what the ban sheet shows. Whether parity with the ban sheet is the right default is an owner decision: it is one
  constant (`NETWORK_IDENTIFIER_TYPES`) and one flag.
* **POST, not GET.** The audit middleware records only POST, PUT, PATCH and DELETE (`discord-webhooks.ts`, read), so a
  read of bulk player data never reaches the ledger (F-025). A POST export is recorded with its body (dataset, range,
  columns) and no change to the middleware; the file contents are not stored.
* **Count first, refuse instead of cutting.** A file over `MAX_ROWS` (100 000) answers 413 with the count before the
  first byte, because a CSV cannot carry "truncated" after the headers have gone out.
* **Keyset pagination on (time desc, id desc).** Offset paging skips or repeats rows when rows share a timestamp or are
  added during the export; the keyset form does neither (tested on 200 random worlds with many equal timestamps).
* **File name from the server name goes through a cleaner** (path characters, CR/LF, quotes, length), because it is
  free text from the owner and ends up in a response header.

## Result of running the index analysis on the export (dogfooding IDEA-014)

The Prisma calls the export would make were generated from the where builders and run through the index analysis
against the real schema and the replayed migrations (`test/index.test.mjs`):

* Every page and the count are served through `licenseId`, but with the indexes the database has, **the ban pages
  need a full sort** (no index of `bans` continues with `bannedAt`). An additive index
  `(licenseId, bannedAt, id)` makes the order covered for the "all", "revoked" and date-range exports; for the
  "active" and "expired" states the analysis keeps preferring `(licenseId, revokedAt)`, which gives no time order.
* Logs: `(licenseId, createdAt)` already gives the time order, only the tie-break on id is sorted within ties; a
  severity filter switches to `(licenseId, severity)` and then needs a full sort.
* Designing this exposed two gaps in IDEA-014's sort model (an ORDER BY column fixed by an equality, and an index
  that gives only the start of the order); both were fixed there and checked against SQLite.
Not decided here: whether an export that runs a few times an hour justifies a new index on `bans`. The index is a
schema change on a large table and falls under `AGENTS.md` Regel Nr. 4.

## Verification

Run: `node --no-warnings --test "test/*.test.mjs"` (or `node tools/run-all-tests.mjs`).

| What | Evidence |
|---|---|
| CSV: quoting, CRLF, byte order mark, JSON Lines, file names with hostile text | executed |
| **Python's `csv` module (strict) reads back exactly what was written**, 4000 random cells from a hostile alphabet; no cell after the guard can start a formula; the guard fires on > 100 of them | executed (independent reader) |
| Request validation: every error code, tier checks, date edge cases (366 days, 30 February, loose formats) | executed |
| Tier leak checks on the file text for both formats, bans and logs (canaries in reasons and log details), IP/HWID default | executed, real serializers |
| Keyset reading equals sorting everything on 200 random worlds with ties; empty source, exact page multiple, row cap, closed connection, no wasted read after a short page | executed |
| **SQLite as the independent evaluator:** the in-memory evaluator (the one the demo page uses as its database) and SQLite return the same ids in the same order for about 400 random request shapes with and without cursor | executed |
| State filters equal the Bans page's definition of active; active, revoked, expired partition the set; boundaries (expires exactly now, range ends inclusive) | executed |
| Index analysis of the export's own queries against the real schema | executed (real Panel sources, read-only) |
| **PostgreSQL 16 as the third evaluator** (`test/postgres.test.mjs`): the `where` objects, rendered to SQL, return the same ids in the same order as the in-memory evaluator for 300 random request shapes (with/without cursor) on the real `bans` table; reading in pages of 17 with the keyset cursor returns each of 300 bans exactly once, ties included | executed (synthetic rows, throwaway cluster) |
| Plan shape of a deep page on 40 000 rows with the proposed index `(licenseId, bannedAt, id)`: the Prisma-expressible OR form is an index scan with a **Filter**, the row-value form `("bannedAt", id) < (…)` is an **Index Cond** | executed (plan only; timings in `ideas/idea_014_index-coverage/PG-MEASUREMENTS.md`) |
| **Page in real Chromium:** tiers lock the reason column and network identifiers, the downloaded files equal the library output computed in Node for six request shapes (owner/member, bans/logs, CSV/JSONL, state, date range, byte order mark, IP/HWID), Python parses the CSV, hostile names are guarded, reversed range / empty result / row cap / failed data load show messages and disable download, 375 px has no sideways scroll, every control has a name. Screenshots in `reports/idea_010/` | executed |
| **76 mutations** of `csv.ts`/`export.ts`/`where.ts` (each broken in a temp copy, the other tests run against it) | each caught (one equivalent mutation was removed, see below) |

The first round left 9 of 77 mutations alive. One was equivalent (reading the time field by dataset: logs have no
`bannedAt`) and was removed. The other eight showed missing tests: escaping of column names in the header, loose
date formats that `Date.parse` accepts, an absent reason being replaced by text, a wasted read after a short page, the
three boundaries of the where builder (a ban that expires exactly now, both ends of the date range) and the log order
with small pages. The boundary cases matter most: the SQLite oracle compares the evaluator with SQL, not the builder
with the intended meaning, so the builders needed explicit expectations.

## Limits — read before trusting it

* **The route is a proposal.** `proposal/routes-exports.ts` was never type-checked or run; the Panel's own tests,
  rate limiter configuration and permission wiring would decide the details. The permission (`MANAGE_BANS` for bans,
  `VIEW_LOGS` for logs) copies the read routes; a separate export permission is a product decision.
* **Prisma was not involved.** The `where` objects are plain data; Prisma's reading of them (for example
  `revokedAt: { not: null }`) is assumed to match the evaluator. SQLite and PostgreSQL confirm the SQL meaning of
  the rendered conditions, not what Prisma would generate. ISO strings stand in for `Date` values.
* **The keyset form Prisma can express is the slow one on deep pages.** Prisma has no row-value comparison, so the
  proposal uses `bannedAt < t OR (bannedAt = t AND id < x)`. On the throwaway PostgreSQL the planner keeps that as an
  index scan with a filter. Measured in `ideas/idea_014_index-coverage/PG-MEASUREMENTS.md` (one license with 100 000
  bans, median of 5): a later page takes 67.6 ms with the proposed index `(licenseId, bannedAt, id)` (57.2 ms without
  it, so the index does not help that form on deep pages), the same page as `("bannedAt", id) < (…)` through raw SQL
  2.1 ms; the first page drops from 38.5 ms to 1.9 ms with the index. At export frequency (a few per hour, 100 000-row
  cap, 500 rows per page) 60 ms per page is harmless; if exports ever get hot, use `$queryRaw` with the row-value
  comparison. Numbers come from a synthetic table on a local server, not production hardware or data.
* **Excel and LibreOffice were not run.** The formula guard follows the OWASP list (`= + - @`, tab, carriage return)
  and is checked against a CSV parser, not against a spreadsheet. A guarded cell shows a visible apostrophe in some
  programs; that is the price of the guard.
* The guard protects spreadsheets, not other consumers: JSON Lines keeps the raw text.
* The file is built in memory in the demo; the proposal streams with back-pressure, which no test exercises (no HTTP
  server was started).
* One export per license counts against a limit of six per hour in the proposal; the number is a guess.
* Free text (names, reasons) can still contain private data an owner would not want to share; the export does not
  redact content, only tiers.
* Evidence URLs are not exported (they are internal proxy paths); the `Has evidence` flag is.
