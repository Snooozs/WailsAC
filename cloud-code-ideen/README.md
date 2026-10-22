# cloud-code-ideen — isolated R&D workspace for the Wails ecosystem

Everything an autonomous overnight session produced lives here. **Nothing outside this directory
was modified**, nothing was deployed, and nothing talks to production or customer data. The
existing `test/` directory is untouched. Production code is only ever read (and, for executable
reproductions, imported read-only).

Start with `STATUS.md`, then `FINDINGS.md`, then the experiment READMEs.

## Layout

```
README.md               this file
STATUS.md               current state, blockers, next action
FINAL-REPORT.md         the end-of-mission report (14 items), refreshed at the end of the session
IDEEN-REGISTER.md       every idea with status and verification level
FINDINGS.md             confirmed facts and hypotheses about the existing product (with evidence levels)
PROJECT-MAP.md          architecture inventory
ideas/idea_NNN_slug/    one directory per experiment: README, src, test, fixtures, (web)
patches/                git-apply-able patches for confirmed bugs. NOT applied.
tools/                  shared helpers (static server, TS stripping, browser launcher, panel loader, test runner)
reports/                screenshots and the last test-run summary
checkpoints/LATEST.md   resume point for the next session
```

## Running things

Requirements: Node >= 22.18 (runs `.ts` with erasable syntax directly), no `npm install`. Several ideas use local tools when they exist and skip
with a message when they do not: PostgreSQL 16 server binaries (throwaway cluster in `/dev/shm`), `redis-server` (throwaway instance on a unix
socket), bash, and a Chromium/Playwright install. None of them is ever pointed at anything but its own temporary data.
Browser tests use a Playwright install found via `npm root -g` or `$PLAYWRIGHT_MODULE` and skip with a
message when none exists.

```bash
node tools/run-all-tests.mjs                 # every experiment, one table; exit 1 on any failure
node tools/run-all-tests.mjs --only=idea_003 # one experiment
node --no-warnings ideas/idea_023_ci-gates/bin/ci-gates.mjs   # every CLI gate against the real repo with its baseline (about 9 s)
node --no-warnings ideas/idea_003_contract-lint/bin/lint.mjs ..   # lint the real repo (read-only)
node tools/serve.mjs .                       # static server for the HTML prototypes (port 4173)
```

## Conventions

- Source is written in erasable-syntax TypeScript so it can move into the Panel unchanged; HTML
  prototypes get browser JS from `tools/strip-ts.mjs` (generated, never edited by hand).
- Prototype styling copies the Panel's design tokens into `tools/wails-theme.css`.
- Fixtures are synthetic. No real IPs, licenses, identifiers or logs from customers appear anywhere.
- Every README separates what was **verified** (and how) from what is **assumed**.
- `git apply --check` is used to validate patches; applying them is the owner's decision.
