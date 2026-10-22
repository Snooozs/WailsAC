# IDEA-004 — Detection health

**Question it answers:** which detections produce bans that get revoked afterwards, and is that
getting better or worse?

Status: **PASSED as a prototype** (executed against synthetic data; the PostgreSQL text was executed on a throwaway
PostgreSQL 16 against the real `bans` table, median included; nothing run against production, no real FXServer).

## Problem

An owner sees a ban list and a revoke button. Nobody sees the pattern. The three live false-ban
episodes in `AGENTS.md` (17 false bans in three days on 2026-10-03, the `AntiNoCombatDamages` /
`AntiNoRecoil` live ban, the freecam death-screen ban) were each found by a person reading single
bans. The data to see them earlier already exists: `Ban.detectionType`, `bannedAt`, `revokedAt`,
`evidenceUrl`.

## Is it new?

Panel inventory (see `PROJECT-MAP.md` §3): the bans page lists **active** bans only
(`GET /bans` filters on `revokedAt: null`), and no route or page groups bans by detection type or
looks at revoked ones. So there is no per-detection view today. No existing test, doc or TODO item
proposes one.

## What it is

* `src/health.ts` — pure functions. `detectionHealth(rows, opts)` returns per detection:
  total, active, revoked, expired, revoked within 24 h ("quick"), distinct players, median hours to
  revoke, bans without evidence, a weekly series, beta and enabled flags, two ratios with a Wilson
  95 % interval, and a signal (`insufficient-data` / `ok` / `watch` / `review`) with a plain
  sentence explaining it. `fleetHealth(perLicense, opts)` aggregates **counts only** across
  licenses for platform staff (no identifiers, no names).
* `src/query.ts` — the aggregation as SQL: `POSTGRES` (what a route would run) and `SQLITE` (same
  logic, used by the tests).
* `web/` — a page in the Panel's look: sortable table, period selector (7 / 30 / 58 days), attention
  filter, weekly sparkline, a "How to read this" box, a staff-only fleet toggle, an error state that
  does not look like "no data" (see F-013).
* `fixtures/make.mjs` → `fixtures/bans.json` — seeded synthetic data (216 KB), including one
  detection with a clear quick-revoke pattern, one noisy one, one with too few bans, a switched-off
  detection that still has old bans, and 12 licenses for the fleet view.

## Design decisions

* **Revoked is not wrong.** Owners also unban after appeals and after testing with their own
  account. The page says so, and the signal wording is "look at these bans", never "this is a false
  positive".
* **Wilson lower bound, not the plain ratio.** 2 of 3 revoked is not the same as 200 of 300. A
  signal needs the *lower* end of the 95 % interval to reach 20 %. With fewer than 5 bans in the
  period nothing is judged.
* **Quick revoke (< 24 h) is the stronger signal** than any revoke; it is the one that triggers
  `review`. Plain revoked ratio can only trigger `watch`.
* **Fleet signal needs two licenses.** One noisy owner testing with their own account must not look
  like a fleet-wide problem.
* **Owner-made bans (`Manuell`) are excluded**; they are not a detection result.
* **Negative durations** (revoke before ban, clock skew, data repair) are ignored for the median and
  the quick ratio instead of corrupting them.
* **Beta flag** comes from the production list `UNVERIFIED_DETECTIONS` (read from the real
  `@wails/types`); `enabled` from the license configuration.

## What a backend change would look like (proposal only, nothing applied)

A route such as `GET /licenses/:id/detection-health?days=30`:

* Authorisation: same guard as the bans page (any member with the bans permission). The fleet view
  is platform-admin only and returns counts only.
* Query: the `POSTGRES` text in `src/query.ts`. Parameters `$1 licenseId`, `$2 from`, `$3 now`.
* Index: the existing `(licenseId, revokedAt)` and `(licenseId, playerId, bannedAt)` do not serve a
  `(licenseId, bannedAt)` range scan; for the fleet view a `Ban(licenseId, bannedAt)` index would
  help. Index changes need an owner deploy slot (AGENTS.md, rule 4) and are therefore only a
  suggestion here.
* The reason text is never selected, so the field that is hidden from non-admins cannot leak.
* No migration needed.

## Verification

Run: `node --no-warnings --test "test/*.test.*"` in this directory (or `node tools/run-all-tests.mjs`
from the workspace root).

| What | Evidence |
|---|---|
| Wilson interval against published reference values; property test `low ≤ value ≤ high`, within [0,1], interval narrows with n | executed |
| Hand-checked scenario: counts, quick revokes, median, evidence, distinct players | executed |
| Review threshold depends on sample size (3 of 5 quick is a signal, 2 of 5 is not) | executed |
| Window boundary, exclusions, data anomalies (negative duration, manual bans) | executed |
| Weekly buckets: newest last, boundary at exactly 7 days | executed |
| Beta/enabled flags from the real production list and a real configuration object | executed (imports the production type module read-only) |
| Invariants on random data (60 seeded rounds) | executed |
| **SQLite aggregation equals `detectionHealth` on random data** including other licenses, anomalies and exact boundaries (60 rounds) | executed via `node:sqlite` |
| **The PostgreSQL text equals `detectionHealth` on random data, the median included** (`percentile_cont`): a throwaway PostgreSQL 16.15 with the 44 real migrations applied, rows inserted into the real `bans` table, 60 rounds, > 100 groups compared and > 60 medians within 1e-6; the license filter leads an index of `bans` (EXPLAIN) | executed (PostgreSQL 16, synthetic rows) |
| Fleet view aggregates counts, exposes no identifiers; one noisy license is not a fleet signal | executed |
| Page in real Chromium: renders, sorts, filters, period change, fleet toggle, error state; no horizontal page overflow at 375 px | executed, screenshots in `reports/idea_004/` |
| 9 mutations (24 h threshold, plain proportion instead of Wilson, negative durations, manual bans, window boundary, expired vs revoked, single-license fleet signal, SQL license filter, SQL boundary) | each caught by at least one test |

Result of the last run: 14 tests, 14 pass, 0 fail (12 without a local PostgreSQL: the two PostgreSQL tests skip and say so).

## Limits — read before trusting the numbers

* The PostgreSQL text was executed (see Verification) on a local PostgreSQL 16 and agrees with the TypeScript code; it
  has not run on production data or a production-sized table, and the SQLite variant remains the cheaper test.
* Data is **synthetic**. The thresholds (24 h, 5 bans, 0.20) are reasoned, not tuned on real bans.
* `withoutEvidence` counts bans whose `evidenceUrl` is empty. `DELETE /bans/:id` removes the stored
  clip but writes only `revokedAt`/`revokedBy` (read in `bans.ts`), so the URL stays and the column
  keeps meaning "this ban never had evidence". The consequence for a reviewer: once a ban is revoked
  the clip is gone, so a quick revoke can be counted here but never re-examined afterwards.
* "Switched off" detections can still show old bans; the page labels them `off`.
* A revoke can mean many things. This is a prompt for a human to look, not an automatic switch-off,
  and nothing here changes configuration.
