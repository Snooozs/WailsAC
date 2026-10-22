# STATUS

Updated: 2026-10-22 13:33 Europe/Berlin (session started 04:03, deadline 14:00).

## Done (all committed and pushed to `claude/beautiful-curie-o5ac3f`)
- Workspace, PROJECT-MAP, FINDINGS (45 numbered findings F-001..F-045 plus a list of reported-only items), IDEEN-REGISTER.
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
- IDEA-015 Migration safety linter — PASSED (320/320 mutations caught; 69 fixtures; the lock mode and rewrite of 40 statements measured
  on a throwaway PostgreSQL 16). Produced F-026 (a migration changes every license's configuration without raising `policyRevision`),
  F-027 (the CI deploy migrates an empty database, two migrations fail on a table with rows), F-028 (`unique_account_and_member`
  is additive in name and narrowing in effect).
- IDEA-016 License expiry guard — PASSED (173/173 mutations caught; the ingress boundary executed with the real modules). Produced F-029
  (no dashboard state for an ended license, end printed without a time zone) and a proposal; F-030 (three different Discord invite links).
- IDEA-017 Schema drift — PASSED (219/219 mutations caught: 201 pure, 18 on PostgreSQL). Produced F-031.
- IDEA-018 Privacy claims ledger — PASSED (95 non-mutation tests, 418/418 mutations caught; 42 sentences, 25 checks: 17 hold, 8 gaps;
  65 PII-candidate columns, every third-party host decided). Produced F-032..F-036 (policy vs code), `PRIVACY-CLAIMS.md`, `SUGGESTED-WORDING.md`.
- IDEA-019 Environment contract — PASSED (110 tests, 367/367 mutations caught; the compose reader equals `docker compose config`
  on all 8 services and 51 values). Produced **F-037** (`STEAM_API_KEY` never reaches the ingress container, so the Steam ban check
  cannot work in the compose deployment; the one error of its run) and F-038. `ENV-CONTRACT.md`, `env-baseline.json`.
- IDEA-020 Deploy script harness — PASSED (70 tests incl. 7 real-Chromium page tests, 126/126 mutations caught). Runs the committed `deploy-remote.sh` in a sandbox with stand-in
  `docker`/`curl`. Produced F-039 (whitespace-only `SERVICES` names no service for `build`/`up`) and F-040 (the empty-backup guard cannot fire).
- IDEA-021 Ops scripts harness — PASSED (stand-ins for docker, Google Drive, Discord; 143/143 mutations caught). Produced F-041
  (an unknown option makes both prune scripts run for real; `prune-releases.sh` is fail-open on a docker error) and F-042 (`drive-backup.sh`
  silent without a webhook; `KEEP=0`).
- IDEA-022 Redis oracle — PASSED (the Panel's own Lua scripts, lifetimes and key contents executed on a real throwaway `redis-server` 7.0.15; 78/78
  mutations caught; static Redis write ledger `REDIS-LEDGER.md`). Produced **F-043** (the production Redis snapshots to disk with its defaults:
  pending sessions with the caller IP in clear and the control-plane session keys, live data and Globe records reach `dump.rdb`), F-044
  (CROSSSLOT on Redis Cluster), F-045 (AGENTS.md vs the token script) and extended F-035 to E3.
- IDEA-023 CI gates runner — PASSED (11 tests, 16/16 mutations caught). Runs the nine CLI gates (003, 007, 008, 014, 015, 017, 018, 019, 022) against
  the repository as checked out in about nine seconds; found that a bare `--check` was silently ignored by the 007/008/014 CLIs (now exit 2).
- Patches prepared, `git apply --check`-verified and proof-checked by the harnesses, **not applied**: `patches/0001` (F-001), `0002` (F-039, F-040), `0003` (F-041).
- Total at the last full run (13:31, mutation harnesses excluded): 1112 passed, 0 failed, 6 skipped (the PROPOSED-gated tests of patches 0002/0003, which pass only on patched scripts); see `reports/last-test-run.json` (refresh with `node tools/run-all-tests.mjs`; the number in that file is the one that counts).

## In progress / next (in this order)
1. Refresh `reports/last-test-run.json` (`node tools/run-all-tests.mjs`) and keep the register current.
   Run the mutation harnesses one at a time (4 cores).
2. Candidates not started: ingress-api WebSocket message matrix (what each message type needs in
   `ws.ts`, `handlers.ts`, `work-rate-limits.ts` and `ws-protocol.ts`), the live-players/screenshot Redis writes of `handlers.ts` and the maintenance locks against a real Redis, more ideas from the register that are still DISCOVERED.
3. More F-00x patches only where a confirmed bug has a small, `git apply --check`-verified fix.

## Blockers and scope limits
- **Anti-cheat detections are not built.** AGENTS.md rule 2 requires an explicit double confirmation
  by the owner; its scratch exception covers only `test/test_detections/`, not this workspace, and a
  general mission prompt is not that confirmation. Text the owner can confirm or decline:
  *"Detection logic can cause false positives, unintended bans and server problems. New detections
  would stay disabled by default until tested in a controlled FXServer. Do you understand these risks
  and explicitly authorise me to write detection logic for <task> in cloud-code-ideen/?"*
- No dependency installs; no `node_modules`; no real Lua; nothing was run against an FXServer or production.
  A **throwaway local `redis-server` 7.0.15** (installed on this machine; `ideas/idea_022_redis-oracle/src/redis-server.mjs`: unix socket in a private
  directory under /dev/shm, nothing persisted, removed on exit) runs the Panel's Redis scripts in IDEA-022; it never held customer data.
  A **throwaway local PostgreSQL 16** (apt package present on this machine, `tools/tmp-postgres.mjs`: private
  directory under /dev/shm, no listener, removed on exit) runs the real migrations on synthetic data; it never held
  customer data and never connected to anything else. `docker compose config` (client only, no daemon, empty environment, made-up
  values) is used as a parser oracle for the compose file in IDEA-019; no container was started.
- Exploration-agent claims are pointers only (their line numbers were unreliable); see FINDINGS.
- Open question for the owner: AGENTS.md says the default target is `main`; this session was assigned
  the branch `claude/beautiful-curie-o5ac3f` and only pushed there. No PR was opened.

## Latest test run
`node tools/run-all-tests.mjs` → see `reports/last-test-run.json`.

Checkpoint: `checkpoints/LATEST.md`. Final report (draft, refreshed at the end): `FINAL-REPORT.md`.
