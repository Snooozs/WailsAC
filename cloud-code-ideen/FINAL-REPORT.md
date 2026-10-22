# FINAL REPORT — Wails autonomous R&D session, 2026-10-22

Session 04:03 → deadline 14:00 Europe/Berlin. Branch `claude/beautiful-curie-o5ac3f` (no PR opened). Everything below lives in
`cloud-code-ideen/`; nothing outside it was changed, nothing was deployed, no customer data was accessed and no secret was read (this checkout holds only `.env.production.example` files, no `.env`), no ban/kick/license
action was taken, the existing `test/` directory was not touched. State of the report: see "Written at" at the end.

How to read the verification words: **E3** = executed here; **E2** = read in the source; **E1** = reported by an exploration agent or by
documentation and not re-read. "Mocked" means a stand-in replaced something real (stated per idea). Nothing in this report ran on a
real FXServer, on production or against a real customer.

## 1. Ideas investigated

23 register rows (`IDEEN-REGISTER.md`): 20 PASSED, 1 BLOCKED (anti-cheat detections), 1 DUPLICATE (011, of 003/C09), 1 REJECTED (012, wire the
dead command palette: integration work, no design question). Also four exploration passes (panel UX, backend authorization, onboarding and
messages, cross-file contracts) whose claims stayed pointers (E1) unless a later idea re-read them.

## 2. Genuinely new (checked against the repository, per the register's "New?" column)

New: 001 server.cfg Doctor, 002 Console Explainer + Redactor, 004 Detection Health, 005 Player Timeline, 006 Configuration history,
007 Route guard matrix, 010 Tier-aware export, 013 IP Pin Advisor, 014 Index coverage, 016 License expiry guard, 018 Privacy claims ledger,
019 Environment contract, 020 Deploy script harness, 021 Ops scripts harness, 022 Redis oracle, 023 CI gates runner. Partly new: 003 Contract Lint (C02/C03 Panel side,
C04 and the BLIND mode are new; C01/C05–C08 duplicate existing text pins), 008 Panel scanner (jsx-a11y has related rules but is not
installed and is blind to Base UI render triggers; the query-error and toast rules have no equivalent), 015 Migration safety linter (idea 014
replayed migrations for indexes only), 017 Schema drift (`prisma migrate diff` does the same job where Prisma's engines install).

## 3. Implementations (what exists, where, how it is checked)

Every idea has a README with the question, the status, how it works, what is held, what it found, how to run it and a verification table.

| ID | Path (`cloud-code-ideen/ideas/…`) | What | Tests (last full run) | Mutations caught |
|---|---|---|---|---|
| 001 | `idea_001_cfg-doctor` | static server.cfg pre-flight (permission lines, order, OneSync), CLI + browser page, IP pin advisor | 28 | — |
| 002 | `idea_002_console-explainer` | catalogue of resource messages with cause and steps, drift guard against `server.lua`/`ingress.js`, reversible redactor, page | 27 | — |
| 003 | `idea_003_contract-lint` | 9 cross-file contracts as executable rules, BLIND instead of silent ok | 22 | — |
| 004 | `idea_004_detection-health` | per detection type ban count, revoked ratio, Wilson intervals, SQL differential in SQLite and PostgreSQL 16 | 14 | — |
| 005 | `idea_005_player-timeline` | one page of sessions, bans, logs, identifiers, panel actions with cautions | 17 | — |
| 006 | `idea_006_config-history` | configuration change history replayed from `AuditEvent`, per-role masking | 21 | 33 |
| 007 | `idea_007_route-matrix` | AST extraction of every Panel route with its effective guard, rules R1–R9, baseline | 50 | 38 |
| 008 | `idea_008_panel-scanner` | TSX rules (query without error state, early success toast, unnamed icon buttons, …) | 27 | 29 |
| 010 | `idea_010_tier-export` | role-correct CSV/JSON-Lines export of bans and logs, proposal for the route | 29 | 76 |
| 014 | `idea_014_index-coverage` | filter shapes of 215 Prisma calls vs the indexes the migrations really create | 69 | 123 |
| 015 | `idea_015_migration-safety` | lock, rewrite and data effect of every migration statement, measured on PostgreSQL 16 | 244 | 320 |
| 016 | `idea_016_expiry-guard` | what dashboard, ingress and resource do for an ended license; proposal and page | 49 | 173 |
| 017 | `idea_017_schema-drift` | migrations replayed on PostgreSQL 16, catalog diffed against `schema.prisma` | 82 | 219 |
| 018 | `idea_018_privacy-claims` | every sentence of `/privacy` against the code (25 checks), PII columns, third-party hosts | 95 | 418 |
| 019 | `idea_019_env-contract` | env reads in code vs compose vs `.env.production.example`; `docker compose config` as second reader | 110 | 367 |
| 020 | `idea_020_deploy-harness` | the committed `deploy-remote.sh` run under bash with stand-in docker/curl; page tests | 70 (+2 gated) | 126 |
| 021 | `idea_021_ops-scripts` | the four daily ops scripts run against stand-ins for docker, Drive, Discord | 65 (+4 gated) | 143 |
| 022 | `idea_022_redis-oracle` | the ingress/server Redis Lua scripts and lifetimes on a real redis-server 7.0.15 | 82 | 78 |
| 023 | `idea_023_ci-gates` | one runner for the nine CLI gates above, each with its baseline; `known` verdict for the F-001 pair | 11 | 16 |

Totals and the per-idea counts are in `reports/last-test-run.json` (regenerate with `node tools/run-all-tests.mjs`; mutation harnesses are
separate and slow, one at a time on four cores). "Gated" tests pass only on the patched scripts of `patches/0002` and `0003`.

## 4. What passed

Everything listed in section 3 passes its own tests; the last full run (13:31) was 1112 passing, 0 failing, 6 gated skips (exact figure in
`reports/last-test-run.json`). Every mutation harness (006, 007, 008, 010, 014–023; ideas 001–005 have none) ends with zero survivors; the harnesses found real problems in the tests (stand-ins that
did not look hard enough, a harness that executed nothing, an equivalent-mutant list that had to be pruned) and in the tools (a scanner bug where
a constant matched inside a longer constant name, a check that held vacuously on an empty tree). "PASSED" always means the idea's own tests
pass; it never means the idea works in production.

## 5. Accomplished per category

* **Onboarding / support:** server.cfg Doctor (order and permission lines that today are only reported after a restart), IP pin advisor,
  console explainer and redactor for tickets.
* **Panel product:** detection health (which detection is noisy), player timeline, configuration history (who changed what, when), tier-aware
  export, license-expiry states with a proposal for the dashboard.
* **Panel quality and security tooling:** route guard matrix, a Panel scanner for error states/toasts/button names, tier-correct export.
* **Backend / database:** index coverage, migration safety linter, schema drift on a real PostgreSQL, Redis oracle.
* **Ops / production safety:** deploy script and daily ops scripts executed in sandboxes, environment contract.
* **Privacy / compliance:** ledger of the privacy text against the code, with suggested wording.
* **Developer tooling:** contract lint, a runner for all gates (023, which also found that a bare `--check` was silently ignored by three of the CLIs), `tools/` (module loader that runs real Panel TypeScript in place, throwaway PostgreSQL, browser helper,
  test runner).

## 6. Panel prototypes

Static pages with screenshots from real Chromium, driven by the real libraries (no mock of the logic under test): `ideas/idea_001…/web`
(doctor), `idea_002…/web` (explainer), `idea_004…/web` (health, fleet view for staff), `idea_005…/web` (timeline, admin and member views), `idea_006…/web`
(history, owner/member), `idea_010…/web` (export, downloads equal library output), `idea_016…/web` (expiry notices, trial ended). Screenshots in
`reports/idea_NNN/`. They are prototypes outside the Panel; none is wired into `Panel/apps/web`.

## 7. Backend / API / data

Prototypes are libraries and CLIs; none changed an API. The export route (010) and the expiry state (016) are proposals in the idea folders.
Executed against a **throwaway PostgreSQL 16** (private directory, no listener, synthetic data): 004, 010, 014, 015, 017. Executed against a
throwaway **redis-server 7.0.15**: 022. Real Panel modules were imported in place and run: 007, 016, 022.

## 8. Anti-cheat experiments

**None built.** AGENTS.md rule 2 forbids detection logic without the owner's explicit double confirmation; its scratch exception covers only
`test/test_detections/`, which this mission was told not to use. The text the owner can confirm or decline is in `STATUS.md`. What was done
instead stays inside the allowed set (infrastructure, security hardening analysis, panel, transport, integration of existing code): e.g. the
control-plane exchange store and the downstream publish script were executed against a real Redis (022), and the resource's self-protection was
only read, never changed.

## 9. Most promising ideas (my ranking, with the reason)

1. **019 Environment contract** — found F-037 (the Steam ban check cannot work in the compose deployment); a cheap CI gate (`env-baseline.json`).
2. **020/021 Script harnesses** — the deploy and the daily jobs can be executed without a host; they found F-039..F-042; the harness can sit in
   CI as is (needs only bash).
3. **022 Redis oracle** — first execution of Lua that is faked everywhere else; F-043 changes what `/privacy` can honestly say.
4. **015/017/014 Database trio** — migration safety, schema drift, index coverage as CI checks with baselines.
5. **003/007/008 CI linters** — contract lint, route matrix, panel scanner with ratchet baselines.
6. **006/004/005 Panel features** — configuration history, detection health, timeline are the ones an owner would notice.

## 10. Failed, blocked, dropped

* Detections: blocked by rule 2 (section 8). 011 duplicate, 012 rejected as above.
* Parts that could not be run: any real FXServer, Luraph/js-confuser build, real Lua 5.4 (no local interpreter; text and VM-free checks only),
  `ioredis` (not installed; replaced by a RESP client in 022), the GeoIP database and the VPN lookup (replaced by test readers), the
  `redis:7-alpine` image, Docker itself (stand-ins), Google Drive and Discord (stand-ins). The cost of each is stated in the idea's README.
* A harness error that mattered: the first IDEA-022 mutation run reported all mutations as surviving in four seconds because the child
  `node --test` inherited `NODE_TEST_CONTEXT` and ran nothing; the runner now has a control run on the unchanged copy.
* Equivalent mutants were dropped, not hidden; each README says which and why.

## 11. Findings (45 numbered, `FINDINGS.md`; E3 = executed, E2 = read, E1 listed separately)

Headlines (the owner should read these first):

* **F-037** `STEAM_API_KEY` is documented for the ingress and never passed to its container → the Steam ban check cannot work in production (E3).
* **F-043** the production Redis snapshots to disk with built-in defaults → pending sessions (caller IP in clear, control-plane session keys),
  live data and Globe records reach `dump.rdb`; `/privacy` says "held for seconds only" (E3, image version E1). **F-035** (Globe records live
  as long as anyone keeps joining; the VPN-cache digest can be inverted by enumeration) is now E3.
* **F-039/F-040** `deploy-remote.sh`: a whitespace-only `SERVICES` builds and recreates every service incl. the database; the empty-backup guard
  cannot fire. **F-041/F-042** prune scripts treat an unknown option as a real run and are fail-open on a docker error; `drive-backup.sh` is silent
  without a webhook and `KEEP=0` trashes the dump it just uploaded (all E3, patches prepared).
* **F-026/F-027/F-028** migrations: one changes every license's configuration without raising `policyRevision`; the CI deploy migrates an empty
  database so two migrations are untested on rows; one is additive in name and narrowing in effect.
* **F-015** two people on the configuration page can silently undo each other. **F-029** no dashboard state for an ended license (trial end 31 Oct).
* **F-001** the `license_watermark` push can never be delivered (patch prepared). **F-044** the ingress scripts cannot run on Redis Cluster
  (latent). **F-045** AGENTS.md describes the session token as deleted on every attempt; the code is deliberately safer.
* F-002..F-009, F-011..F-014, F-016..F-025, F-030..F-034, F-036, F-038: smaller route, audit, privacy-wording, documentation and index facts.

E1 (reported, not verified): the items under "Reported, not verified" at the end of `FINDINGS.md`; check before acting.

## 12. Exact paths

* Workspace: `/home/user/WailsAC/cloud-code-ideen/` — start at `README.md`, `STATUS.md`, `IDEEN-REGISTER.md`, `FINDINGS.md`, `PROJECT-MAP.md`,
  `checkpoints/LATEST.md`.
* Ideas: `ideas/idea_NNN_*/` (README in each); generated documents: `ROUTE-MATRIX.md`, `PANEL-SCAN.md`, `INDEX-COVERAGE.md`, `PG-MEASUREMENTS.md`,
  `MIGRATION-SAFETY.md`, `MIGRATION-EFFECTS.md`, `SCHEMA-DRIFT.md`, `PRIVACY-CLAIMS.md`, `SUGGESTED-WORDING.md`, `ENV-CONTRACT.md`, `REDIS-LEDGER.md`.
* CI baselines: `route-matrix.json`, `scan-baseline.json`, `index-baseline.json`, `schema-drift-baseline.json`, `env-baseline.json`.
* Patches (verified with `git apply --check`, proof-checked by the harnesses, **not applied**): `patches/0001-…watermark…`, `0002-…deploy-remote…`, `0003-…prune-scripts…`.
* Tools: `tools/` (`load-panel-module.mjs`, `tmp-postgres.mjs`, `browser.mjs`, `serve.mjs`, `strip-ts.mjs`, `run-all-tests.mjs`).
* Reports: `reports/idea_NNN/*.png`, `reports/last-test-run.json`.
* Commits on the branch: `git log claude/beautiful-curie-o5ac3f -- cloud-code-ideen` (every commit touching it carries the two trailers; the branch differs from `main` only inside `cloud-code-ideen/`, checked with `git diff --name-only`).

## 13. Mocked versus real

| Real (executed here) | Mocked / stood in | Never touched |
|---|---|---|
| The Panel's TypeScript modules, loaded in place and unmodified (007, 016, 022) | Prisma (stubs/fixtures), `maxmind`, GeoIP readers, VPN lookup | FXServer, any resource file in a running game |
| PostgreSQL 16 (throwaway, synthetic rows) for 004/010/014/015/017 | `docker`, `curl`, Google Drive, Discord webhook in 020/021 | production, real customers, real secrets |
| Redis 7.0.15 (throwaway, unix socket) for 022 | `ioredis` (own RESP client) | Luraph / js-confuser builds, real Lua |
| bash, tar, gzip, cp -al, ln in sandboxes (020/021) | the compose daemon (`docker compose config` used client-only with made-up values) | Cloudflare, Apache, the real host |
| Chromium (headless) for page tests and screenshots | the status file's producer in 020's page test is the real script under stand-ins | any Panel deploy |

## 14. Next steps (for the owner, in order of value)

1. Decide F-037 (pass `STEAM_API_KEY` in compose or document why not), F-043 (`--save ""` on the Redis command or one sentence in `/privacy`) and
   F-039..F-042 (apply `patches/0002` and `0003` after review; they are production deploy files, so rule 4 applies).
2. Decide whether the harnesses and linters go into CI: 019/003/007/008/014/015/017 have JSON baselines and non-zero exits.
3. Review `SUGGESTED-WORDING.md` and the F-032..F-036 gaps with whoever owns the privacy text.
4. Answer the rule-2 question (STATUS.md) if detection work should happen in `cloud-code-ideen/`.
5. Answer the branch question: AGENTS.md says default `main`; this session was assigned `claude/beautiful-curie-o5ac3f`.
6. Remaining candidates: the Redis writes of `handlers.ts` and the maintenance locks against a real Redis, an ingress-api WebSocket message
   matrix, the E1 list in `FINDINGS.md`.

Reproducibility: at 13:33 the pushed HEAD was checked out into a clean detached worktree (nothing untracked, no cache) and `ci-gates.mjs` (8 pass, 1 known,
0 fail) and the suites of ideas 019, 020 and 022 passed there; the worktree was removed afterwards.

Written at: 2026-10-22 13:35 Europe/Berlin (deadline 14:00). Work stopped here on purpose: nothing substantial was started in the last half hour. The
mission prompt was re-sent twice during the session without a stop instruction; it was treated as a continuation.
