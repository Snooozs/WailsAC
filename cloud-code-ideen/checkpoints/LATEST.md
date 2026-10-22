# Checkpoint — 2026-10-22 ~05:48 Europe/Berlin

Resume with: read `STATUS.md`, `IDEEN-REGISTER.md`, then continue at "In progress / next" in STATUS.

- Completed: IDEA-001 to 008 (ideas/idea_00N_*), docs; the last commit is on the branch.
- Key result: F-001 + patches/0001 (license_watermark allow-list). Verify with
  `node --no-warnings ideas/idea_003_contract-lint/bin/lint.mjs ..` (exit 1 until patch applied).
- Run all tests: `node tools/run-all-tests.mjs` (expects 207 pass at this checkpoint).
- Tools: tools/serve.mjs, strip-ts.mjs, browser.mjs (global Playwright), load-panel-module.mjs
  (imports real Panel TS read-only through a resolver hook; maps `./x.js` to `x.ts`), run-all-tests.mjs,
  wails-theme.css.
- Pitfalls learned: `node --test dir/` fails, use globs; an overlay/mutation helper must apply its
  patch eagerly or a stale pattern shows up as a "blind" rule; grid items with `white-space: pre`
  need `minmax(0,1fr)` or the mobile layout overflows; check screenshots, they found a timestamp bug
  that DOM assertions had not; a vacuous assertion (`... || true`) slipped into a UI test once, grep for it.
- Exploration agents finished; their reports are summarised in FINDINGS (E1 items).
- IDEA-006 lessons: mask by role at three levels (staff / owner / member) and test the *text* of the
  output for leaked key names; an `ignored` attempt and a route label can name a hidden setting; a
  mutation that survives may be an equivalent mutant (dead defence), pin it with a synthetic helper
  instead of deleting the check; audit bodies are what was submitted, not what the server kept.
- IDEA-007 lessons: execute the real modules under stubs as ground truth for a static extractor (a recording
  `express`, tagged callables so argument identity survives); a mutation that survives can mean the test itself is
  vacuous (a renamed helper left the chain broken, so the depth limit was never exercised); `plain object[key]`
  lookups hit Object.prototype names, use hasOwn; stop traversal inside the access primitives or every route reads
  as admin-aware; TypeScript comes from /opt/node-tools here (Panel declares ^5).
- IDEA-008 lessons: check a static rule's *semantics* in the real browser (CDP accessibility tree, `label.control`,
  Tab+Enter) instead of trusting the rule author; mutation testing finds dead special cases (an sr-only branch did
  nothing); "unknown content" must lean toward "named" or the rule drowns in false positives; spread props mean
  "cannot judge".
- Next: IDEA-012 (query-to-index coverage: Prisma schema @@index vs where shapes in apps/server routes, reuses the
  TypeScript loader in ideas/idea_007_route-matrix/src/sources.ts), then IDEA-010 (tier-aware export).
