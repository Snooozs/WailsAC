# Checkpoint — 2026-10-22 ~13:33 Europe/Berlin

Resume with: read `STATUS.md`, `IDEEN-REGISTER.md`, then continue at "In progress / next" in STATUS.

- Completed and pushed: IDEA-001 to 008, 010, 014 to 023 (022 = Redis oracle, 78/78 mutations, F-043..F-045; 023 = CI gates runner, 16/16 mutations) (ideas/idea_NNN_*). IDEA-020 (126/126 mutations, 70 tests) and IDEA-021 (143/143 mutations)
  and patches 0002/0003 went up in 6dcaf9a9; IDEA-022 is in the commit after it. Last full run (mutation harnesses excluded): 1112 passed, 0 failed, 6 skipped.
- Headline findings: F-001 (+ patches/0001, not applied), F-024..F-031 (schema and migration facts), F-032..F-036 (privacy policy vs
  code), **F-037 (`STEAM_API_KEY` never reaches the ingress container)**, F-038, F-039/F-040 (deploy script), F-041/F-042 (daily ops scripts), **F-043 (production Redis snapshots to disk: caller IP and session keys in `dump.rdb`)**, F-044/F-045. Details only in `FINDINGS.md`.
- Gates: `node --no-warnings ideas/idea_023_ci-gates/bin/ci-gates.mjs` (about 9 s). Final report: `FINAL-REPORT.md`.
- Run all tests: `node tools/run-all-tests.mjs` (slow; the mutation harnesses are heavy, run them one at a time on this 4-core box:
  two at once pushed the load average past 30). Single idea: `node --no-warnings --test ideas/idea_0NN_*/test/<name>.test.mjs`.
- Tools: tools/serve.mjs, strip-ts.mjs, browser.mjs (global Playwright), load-panel-module.mjs (imports real Panel TS read-only through
  a resolver hook; maps `./x.js` to `x.ts`), tmp-postgres.mjs (throwaway PostgreSQL 16 under /dev/shm), run-all-tests.mjs, wails-theme.css.
- Pitfalls learned (older): `node --test dir/` fails, use globs; a mutation/overlay helper must apply its patch eagerly; grid items with
  `white-space: pre` need `minmax(0,1fr)`; check screenshots; grep UI tests for vacuous `|| true`.
- Lessons of this stretch (015–019):
  * A mutation harness finds more than missing tests: it found a real bug (a constant matched inside a longer constant name), a
    check that held vacuously on an empty tree, dead code (a redundant indent test, ignored return values, a redundant sort), and a
    CLI that duplicated what a library function already did. Remove dead code instead of keeping an equivalent mutant.
  * Node strips types only: no parameter properties, `.ts` specifiers, no enums. A CLI that imports `../src` directly is not
    mutation-sensitive, so keep logic in `src/` and the bin a thin shell.
  * A fake database or repository must honour `orderBy` and the other things the code under test relies on, or the test passes by luck.
  * A gap check should read the policy text too, so it closes itself when the text says the thing; the ledger then reports "a gap that
    closed" instead of staying wrong.
  * Vendor a parser into an idea (and test that the copy equals the original) so each idea stands alone.
  * `docker compose config` works without a daemon and is an independent reader of the compose file; give it an empty environment and
    made-up values so no variable of the machine can leak in.
  * A script can be tested like a library: run the committed file under real bash with stand-in `docker`/`curl` first in the `PATH`, record every
    call with the state of the site at that moment, and test the stand-ins too (one with a syntax error made every "docker failed" test pass
    for the wrong reason). A stand-in must fail loudly on a call it does not know.
  * The status file a shell script writes can be shown by the real page in Chromium (IDEA-020 `page.test.mjs`); CSS-uppercased text is read with
    `textContent()`, not `innerText()`.
  * A real `redis-server` is on this box and `ioredis` is not: a 100-line RESP client (`ideas/idea_022_redis-oracle/src/resp.mjs`) was enough to run the
    Panel's own Redis modules unmodified. Fakes that recognise a Lua script by `script.includes(...)` never run the script; run it. A mutation harness
    needs a control run on the unchanged copy (a child `node --test` that inherits `NODE_TEST_CONTEXT` runs nothing and exits 0).
  * A test that passes alone can still be flaky in the full run: a cluster-enabled redis-server also binds client port + 10000, so parallel test files
    collided (`startTempCluster` picks a free port); `DBSIZE` counts keys that expired but were not swept yet (read the keys instead).
  * Do not run two mutation harnesses together on 4 cores; start one in the background, write documents meanwhile.
- Open for the owner (also in STATUS): detections stay blocked until the double confirmation text in STATUS is answered; patch 0001 is not
  applied; AGENTS.md says `main` but this session was told to use the branch.
