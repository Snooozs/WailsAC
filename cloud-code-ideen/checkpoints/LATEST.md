# Checkpoint — 2026-10-22 ~10:55 Europe/Berlin

Resume with: read `STATUS.md`, `IDEEN-REGISTER.md`, then continue at "In progress / next" in STATUS.

- Completed and pushed: IDEA-001 to 008, 010, 014, 015, 016, 017, 018 (ideas/idea_NNN_*). IDEA-019 (env contract, 367/367 mutations caught) is committed with them.
- Headline findings: F-001 (+ patches/0001, not applied), F-024..F-031 (schema and migration facts), F-032..F-036 (privacy policy vs
  code), **F-037 (`STEAM_API_KEY` never reaches the ingress container)**, F-038. Details only in `FINDINGS.md`.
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
  * Do not run two mutation harnesses together on 4 cores; start one in the background, write documents meanwhile.
- Open for the owner (also in STATUS): detections stay blocked until the double confirmation text in STATUS is answered; patch 0001 is not
  applied; AGENTS.md says `main` but this session was told to use the branch.
