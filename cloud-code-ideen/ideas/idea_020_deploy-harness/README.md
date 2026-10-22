# IDEA-020 — The production deploy script, executed: order, scope and cleanup of `deploy-remote.sh`

**Question it answers:** `dist/Panel/deploy-remote.sh` is the one script that replaces the running Panel (and, with it, the
ingress that every connected FiveM server depends on). AGENTS.md rule 4 describes what a deploy must and must not do (backup
first, migrate before any container is replaced, only the services asked for, `current` moved last, the maintenance page never
left behind). Nothing executes the script to check that. Can it be run safely, without Docker, a network or a host, and held to
those rules?

Status: **PASSED as a prototype.** The committed script runs under real bash, real `tar`, `gzip`, `cp -al`, `ln`, `ls` and
`readlink`, in a throwaway directory, with stand-in `docker` and `curl` commands that record every call together with the state of
the site at that moment (maintenance page on or off, which release `current` points at). Two lines of the copy differ from the
committed file (the host paths `/srv/wails-panel` and `/root/wails-deploy`); a test proves it. It found **two small things
(F-039, F-040)**. Nothing in `dist/` was changed and no real `docker` was ever invoked (the sandbox puts its stand-in first in the `PATH`).

This is E3 for the **script logic** (order, scoping, error paths, cleanup, retention, signals) and E1 for everything the stand-ins stand
for: what Compose really does with a call, how long a real build takes, whether a container comes up healthy. A passing run says the
script asks Docker for the right things in the right order; it says nothing about Docker.

## How it works

* `src/sandbox.mjs` builds a host: `srv/releases/previous` (the running release, `current` points at it, with an env file and map
  tiles), `srv/shared/.docker-data`, `srv/backups`, an upload directory with a real tarball of the new release, and a `bin/` with the
  stand-ins. `run()` executes the script **the way `deploy.bat` does**: the file arrives on the standard input of `bash -s` after
  `tr -d "\r"`, with `SERVICES`, `RELEASE` and `TARBALL` in the environment.
* The stand-in `docker` logs `current<TAB>page<TAB>call` and behaves as `FAKE_*` variables say: fail on a call that contains some
  words, hold a call still so a signal can be sent, read standard input (the way a real `docker compose run` does), answer `inspect`
  with a path or with nothing, dump nothing. The stand-in `curl` fails for chosen URLs, or answers HTTP 500 to a call that did not ask
  for `-f`.
* `test/deploy.test.mjs` and `test/edge.test.mjs` hold the contract; `test/patch.test.mjs` proves the two-line difference.

## What is held (all executed)

| Rule | Test |
|---|---|
| Backup, then migrate image, then migrations, then application images, then (page on) volume helper, recreate, coturn, health | full deploy: the exact list of Compose calls and the precedence between them |
| `current` is moved last, after the health checks, and only by a full deploy | every call before the last still sees the old release; partial deploys never move it |
| The maintenance page covers the container swap and the health checks and nothing else | the page state at each recorded call |
| `SERVICES` limits builds and recreates; the ingress is never named by `server web`; coturn and the volume helper only when they belong | three partial deploys; nine refused values (`coturn`, `postgres`, `web;ls`, `../web`, …) with no docker call at all |
| A failure at any step stops everything after it, leaves `current` alone and the page off | pg_dump, both migrate calls, the application build, the volume helper, the recreate, coturn, web/server/ingress health |
| The ingress counts as healthy through `/healthz` or `/readyz`; curl is asked to fail on HTTP errors | stand-ins that answer 500 |
| Preconditions refuse before any change: wrong host, missing shared data, existing release, no docker, no env file, no compose file in the archive | each one with the call log empty |
| The env guard names missing variables (never values), removes the half-made release; it only checks plain `${VAR}` | missing, commented-out, empty-valued, `:-`, `:?` |
| Tiles are hard links; `.docker-data` is a symlink to the shared directory and replaces a stale one; a directory of that name in the archive is refused | inode comparisons |
| The dump is the gzipped output of `pg_dump`, private; the newest ten `*.sql.gz` survive, other files in the folder do not | fourteen old dumps, a `.dump` and a `.txt` |
| The `< /dev/null` after `migrate` is load-bearing (the 2026-09-01 truncation) | a stand-in that reads standard input; the same run on a script without the redirect is truncated and still exits 0 |
| The cleanup trap removes the page on SIGHUP, SIGTERM and SIGPIPE sent to the shell that runs the script | exit codes 129, 143, 141 |
| Windows line endings in the script file do not matter | CRLF copy |

## What it found

* **F-039** — `SERVICES=" "` (or a tab, or a newline) passes every check and then builds and recreates with **no service names**, which
  by Compose's documentation means every service of the project, the database included, with no maintenance page and no `current` move.
  Reached only by running the script by hand (the batch file hands an empty value on as a full deploy). One line fixes it.
* **F-040** — `[ -s "$BACKUP" ]` cannot fail: gzip makes an empty dump 20 bytes. A dump that exits 0 and prints nothing would be accepted.
* Observations, not findings: `.env.production` is copied with `cp -a`, so the new file is as private as the old one was and no more
  (`umask 077` does not apply to a copy that preserves the mode); SIGKILL cannot be trapped, so a killed deploy leaves `status.json` in place, and
  the Apache rule answers 503 for as long as that file exists (`RewriteCond …/status.json -f` in `apache-wailsac-maintenance.conf`, read, not run; there is
  no age limit in it), so `wailsac.eu` stays behind the page until someone removes the file (a test shows the file is left after SIGKILL); the env guard
  does not look at `${VAR:?…}` (Compose refuses those itself, at the first Compose call, after the dump) and accepts `VAR=` with no value;
  the deploy never checks that the connected FiveM servers came back, which rule 4 asks for after a Panel deploy (it checks three HTTP endpoints).

## Using it

```
node --no-warnings --test cloud-code-ideen/ideas/idea_020_deploy-harness/test/deploy.test.mjs cloud-code-ideen/ideas/idea_020_deploy-harness/test/edge.test.mjs
DEPLOY_SCRIPT=/path/to/changed-deploy-remote.sh node --no-warnings --test …/test/deploy.test.mjs …/test/edge.test.mjs   # check a change before it ships
```

`DEPLOY_SCRIPT` lets the same tests judge an edited copy of the script; the two-line path patch is applied on top of whatever it is
given. The tests use the two files above and take about twenty seconds.

## Proposed fix (not applied)

`patches/0002-deploy-remote-blank-services-and-backup-check.patch` (`git apply --check` passes against the repository as checked out):
a line after the service-name loop that refuses a `SERVICES` value of only blanks, and a backup check that can actually fail
(`gzip -t` plus at least one byte of decompressed output). It is proof-checked by this harness: the sandbox tests run against the
patched script (`PROPOSED=1 DEPLOY_SCRIPT=<patched script>`) and exactly three tests fail, the three KNOWN GAP tests that pin today's
behaviour, while the two PROPOSED tests of the fix pass and every other test still passes. Not applied: `dist/Panel` is production
deploy tooling (AGENTS.md rule 4).

## Verification

| What | Evidence |
|---|---|
| The script that runs is the committed one plus two path lines | executed (`patch.test.mjs`) |
| The contract above | executed (63 tests) |
| The status file the script writes, shown by the real `Panel/maintenance/index.html` in headless Chromium (steps, estimate, service pills, "taking longer", back/outage modes, hostile labels shown as text) | executed (`page.test.mjs`, 7 tests; skipped where Chromium is not available). Shell → JSON → page, with the stand-ins above; the page's polling of the real `wailsac.eu` is not exercised |
| Mutations of the script | **126 deliberate breaks of `deploy-remote.sh` (options, inputs, the maintenance page, preconditions, staging, backup and retention, migrations, container swap, health checks, promotion); all caught** (`test/mutations.test.mjs`, about 15 minutes on 4 cores). The first run of 130 left 17 alive: 4 were equivalent (an unused `set -u`, a redundant `-z ||`, a second symlink check that cannot fail after `ln -sfn`, and the dead backup guard of F-040), the rest showed that the stand-ins did not look hard enough (they now check that compose files exist in the working directory, name the container and database of the dump, record every wait, and answer HTTP 500 to a curl that did not ask for `-f`) or that a test was missing (the page for `web` and `server` alone, a leftover status file, a running container from another release, both env sources, the fallback `ps`). The second run of 126 left none alive (executed). |
