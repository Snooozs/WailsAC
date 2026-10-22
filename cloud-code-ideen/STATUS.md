# STATUS

Updated: 2026-10-22 07:20 Europe/Berlin (session started 04:03, deadline 14:00).

## Done (all committed and pushed to `claude/beautiful-curie-o5ac3f`)
- Workspace, PROJECT-MAP, FINDINGS (22 confirmed items, rest marked as reported), IDEEN-REGISTER.
- IDEA-001 server.cfg Doctor + IP pin advisor — PASSED (28 tests, static).
- IDEA-002 Console Explainer + Redactor — PASSED (27 tests).
- IDEA-003 Contract Lint — PASSED (22 tests); found **F-001** (license_watermark push can never be
  delivered), patch 0001 prepared and `git apply --check`-verified, not applied.
- IDEA-004 Detection Health — PASSED (14 tests; SQL differential in SQLite and in a throwaway PostgreSQL 16 incl. the median).
- IDEA-005 Player Investigation Timeline — PASSED (17 tests).
- IDEA-006 Configuration change history — PASSED (22 tests; replay-vs-stored-state property test,
  33 mutations, real-Chromium UI test with three viewers). Produced F-015 (lost update on the
  configuration save routes), F-016 (what the audit ledger can show), F-017 (types comment vs code).
- IDEA-007 Route guard matrix — PASSED (51 tests; real route modules and real index.ts run under stubs match
  the extracted registrations; 38 mutations caught). Produced F-012b (unreachable duplicate route), F-018 (API key
  needs only membership, dormant), F-019 (unbounded ban list). `ROUTE-MATRIX.md` and `route-matrix.json` are the
  matrix of the Panel as checked out.
- IDEA-008 Panel scanner — PASSED (28 tests, 29 mutations caught; Chromium oracle for the accessibility rules).
  Produced F-020 and upgraded F-013 (57 sites where a failed request looks like "no data"; 6 success toasts that
  fire before the answer; 10 unnamed icon buttons). `PANEL-SCAN.md`, `scan-baseline.json`.
- IDEA-014 Index coverage — PASSED (tests incl. SQLite `EXPLAIN QUERY PLAN` as independent planner on 1500 random cases
  and on every real OR-branch and foreign key; 123 mutations caught, the first round left 27 of 94 alive and led to
  fixes; PostgreSQL 16 planner as a second oracle, measured costs in `PG-MEASUREMENTS.md`). Replays the migrations to the real indexes, reads 215 Prisma calls. Produced F-021 (seven large-table
  scans), F-022 (`bans.playerId` unindexed, loaded by four includes), F-023 (nine redundant indexes), F-024 (two
  schema-vs-migration differences). `INDEX-COVERAGE.md`, `index-baseline.json`.
- IDEA-010 Tier-aware export — PASSED (30 tests, 76 mutations caught; Python csv module as independent reader, SQLite and
  PostgreSQL as evaluators for the where objects, real-Chromium page whose downloads equal the library output). Rows come from the
  real serializers so a role cannot export what it cannot see; formula guard for attacker-chosen player names; keyset
  pagination; POST so the audit ledger records it. Produced F-025 (GETs are never audited) and fed two fixes back into
  IDEA-014's sort model. The route is a proposal only.
- Total at the last full run: see `reports/last-test-run.json` (expected 207 pass, 0 fail).

## In progress / next (in this order)
1. Migration safety linter (AGENTS.md Regel Nr. 4 for `migrations/`: additive only, lock hazards, data changes to customer tables, header claim vs content; reuses idea_014's SQL splitter); then docs-vs-routes drift linter for the public `/v1` API, license-expiry / trial-end impact checker, ingress-api route/WebSocket matrix; then ideas from the register that are still DISCOVERED.
2. More F-00x patches only where a confirmed bug has a small, `git apply --check`-verified fix.

## Blockers and scope limits
- **Anti-cheat detections are not built.** AGENTS.md rule 2 requires an explicit double confirmation
  by the owner; its scratch exception covers only `test/test_detections/`, not this workspace, and a
  general mission prompt is not that confirmation. Text the owner can confirm or decline:
  *"Detection logic can cause false positives, unintended bans and server problems. New detections
  would stay disabled by default until tested in a controlled FXServer. Do you understand these risks
  and explicitly authorise me to write detection logic for <task> in cloud-code-ideen/?"*
- No dependency installs; no `node_modules`; no real Lua; nothing was run against an FXServer or production.
  A **throwaway local PostgreSQL 16** (apt package present on this machine, `tools/tmp-postgres.mjs`: private
  directory under /dev/shm, no listener, removed on exit) runs the real migrations on synthetic data; it never held
  customer data and never connected to anything else.
- Exploration-agent claims are pointers only (their line numbers were unreliable); see FINDINGS.
- Open question for the owner: AGENTS.md says the default target is `main`; this session was assigned
  the branch `claude/beautiful-curie-o5ac3f` and only pushed there. No PR was opened.

## Latest test run
`node tools/run-all-tests.mjs` → see `reports/last-test-run.json`.

Checkpoint: `checkpoints/LATEST.md`.
