# IDEA-023 — One runner for the gates of the other experiments

**Question it answers:** nine of the experiments end in a command that can sit in CI (contract lint, route matrix, panel scan, index coverage,
migration lint, schema drift, privacy claims, environment contract, Redis ledger). Each has its own flags, its own baseline file and its own
idea of what the exit code means. Does the whole set pass on the repository as checked out, and would a CI step built from it notice a change?

Status: **PASSED as a prototype.** `bin/ci-gates.mjs` runs the nine gates against the Panel and Resource as checked out, each with its
baseline, prints one table and exits 1 when any gate fails (about nine seconds, schema drift included, with a local PostgreSQL 16).
A gate can end `pass`, `known` (a failure that is written down: the contract lint's two F-001 violations, and nothing else), `fail`, or `skip`
(a tool it needs is missing: schema drift without PostgreSQL). Nothing is modified; the Panel is only read.

```
KNOWN  contract-lint   the 2 violations of F-001 (license_watermark), as written down
PASS   route-matrix    the matrix equals its baseline, no violation, nothing blind
PASS   panel-scan      no rule and file has more findings than its baseline allows
PASS   index-coverage  no rule has more findings than its baseline allows
PASS   migration-lint  44 migrations, 75 findings (70 historic, before 20260930000000), 0 failing
PASS   schema-drift    0 new, 4 known
PASS   privacy-claims  no unreadable claim or stale check (the gaps listed are the known F-032..F-036)
PASS   env-contract    0 new, 14 known
PASS   redis-ledger    REDIS-LEDGER.md is current and every Redis write in the Panel ends by itself
```

## What it found

* **A trap in three of my own CLIs.** `matrix.mjs`, `scan.mjs` and `coverage.mjs` take `--check=<baseline>`; a bare `--check` was silently ignored, so
  a CI step written as `scan.mjs --check` passed while comparing nothing (it is how the first manual run of this idea went green for the wrong
  reason). All three now exit 2 with "needs a value" for a bare `--check` or `--write`; the runner always passes the `=` form and a test pins both.
* **The contract lint exits 1 on the repository as checked out** (F-001, patch 0001 not applied). A CI gate that wants a green run needs the known
  exception, so the verdict `known` exists and is tight: exactly two violations, both about `license_watermark`, no blind rule. A third violation, even of
  the same kind, is a `fail`; zero violations is a `pass` and the note says the exception can go.
* A loose match in my own test (`endsWith('lint.mjs')` also matched `migration-lint.mjs`) made a scripted run fail for the wrong reason, the same kind of mistake as above.

## How it is checked

| What | Evidence |
|---|---|
| Verdict rules (known pair vs. anything else, exit codes 1, 2, 3, 137, a crash, blind, signals) | executed (`gates.test.mjs`, synthetic outputs) |
| The runner (skip when a tool is missing, `--only`, empty run is not a pass, table and totals) | executed with a scripted `spawn` |
| The real gates on the repository as checked out | executed (every gate except the PostgreSQL one inside the unit tests; the CLI run above includes it) |
| Negative control | a scanner baseline one finding stricter than reality makes the gate fail; the three baseline CLIs refuse a bare `--check` |
| Mutations of `src/gates.mjs` | 16 deliberate breaks, all caught (`test/mutations.test.mjs`, about two minutes; the first run left 3 alive, which led to three more tests: a third violation of the same kind, a gate killed by a signal, a table with two failures) |

## Using it

```
node --no-warnings cloud-code-ideen/ideas/idea_023_ci-gates/bin/ci-gates.mjs               # all gates
node --no-warnings cloud-code-ideen/ideas/idea_023_ci-gates/bin/ci-gates.mjs --only=env-contract,panel-scan --json
node --no-warnings cloud-code-ideen/ideas/idea_023_ci-gates/bin/ci-gates.mjs --list
```

Not a CI configuration: nothing was added to `.github/` or any workflow (the owner decides whether and where these run). It also does not make the gates
trustworthy by itself; each gate's own README says what its tests prove.
