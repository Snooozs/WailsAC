# Checkpoint — 2026-10-22 ~04:50 Europe/Berlin

Resume with: read `STATUS.md`, `IDEEN-REGISTER.md`, then continue at "Next concrete action".

- Completed: IDEA-001 (ideas/idea_001_cfg-doctor), IDEA-003 (ideas/idea_003_contract-lint), docs.
- Key result: F-001 + patches/0001 (license_watermark allow-list). Verify with
  `node --no-warnings ideas/idea_003_contract-lint/bin/lint.mjs ..` (exit 1 until patch applied).
- Run all tests: `node tools/run-all-tests.mjs` (expects 42 pass at this checkpoint).
- Tools: tools/serve.mjs, strip-ts.mjs, browser.mjs (global Playwright), load-panel-module.mjs
  (imports real Panel TS read-only through a resolver hook), run-all-tests.mjs, wails-theme.css.
- Pitfalls learned: `node --test dir/` fails, use globs; an overlay/mutation helper must apply its
  patch eagerly or a stale pattern shows up as a "blind" rule; grid items with `white-space: pre`
  need `minmax(0,1fr)` or the mobile layout overflows.
- Exploration agents finished; their reports are summarised in FINDINGS (E1 items).
