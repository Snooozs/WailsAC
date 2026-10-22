# IDEA-021 — The four ops scripts, executed: what the daily jobs do to a host that is not there

**Question it answers:** `Panel/scripts/` holds the scripts that run on the production host without anyone watching: a daily job
that **deletes release directories**, one that **deletes Docker images and the build cache**, one that **uploads the database
dump to Google Drive and trashes old dumps**, and a per-minute **uptime check that raises the alarm** when the ingress is down.
Each header describes what it must never do ("two directories are never touched", "a backup that fails silently is worse than
none"). Nothing executes them to check. Can they be run safely, without Docker, Google or Discord, and held to their own headers?

Status: **PASSED as a prototype.** The committed scripts run unchanged (one host path in `drive-backup.sh` is pointed into the
sandbox and a test proves it) under real bash, with stand-in `docker` and `curl` commands driven by a JSON fixture: what runs, which
images exist, what Drive holds, whether the webhook answers. It found **two things worth reading (F-041, F-042)**. Nothing in `Panel/`
was changed, no real `docker` or network was used, all credentials in the tests are made up.

This is E3 for the **script logic** and E1 for everything the stand-ins stand for. A passing run says the scripts ask Docker, Drive
and Discord for the right things in the right order and clean up after themselves; it says nothing about how Docker, Google or
Discord answer for real, and the stand-ins know only the calls the scripts make today (any other call exits 2, so a new call is noticed).

## How it works

* `src/host.mjs` makes a throwaway host (`bin/` with the stand-ins first in the `PATH`, a call log, a JSON fixture) and runs a script
  text with bash. `src/docker-standin.mjs` answers `ps`, `inspect`, `images`, `rmi`, `builder`, `image prune` and `exec` (it refuses to
  remove an image a container uses, as Docker does). `src/curl-standin.mjs` speaks just enough of the OAuth token endpoint, Google
  Drive v3 (folder search, folder create, resumable upload, size, trash), a Discord webhook and plain health probes.
* The stand-ins are themselves tested (`test/standin.test.mjs`). That test exists because the first version of the stand-in had a
  syntax error and every "docker failed" scenario passed for the wrong reason.
* One test file per script: `releases`, `images`, `backup`, `uptime`.

## What is held (all executed)

| Script | Held |
|---|---|
| `prune-releases.sh` | keeps the active release and the two newest others; never removes the release `current` points at or one a running container was started from (and those do not use up a backup slot); `--dry-run` removes nothing; order is by modification time; only direct children, a symlink is removed as a link and its target is not followed, names with spaces; `r1` does not protect `r10`; `KEEP_OLD` |
| `prune-docker-images.sh` | `:latest` and the two newest other tags per `wails-panel-*` repository; other repositories untouched; a running tag is kept and not counted; dry run calls nothing destructive; cache and dangling layers cleared once; order by creation time; stops before removing a tag when docker cannot list containers |
| `drive-backup.sh` | dump → check → token → folder → resumable upload → size compared → trash beyond `KEEP`; nothing leaves the host before the dump has been checked; the token request carries the three env values unquoted; every failure path sends exactly one alarm, no secret and no token appears in it, nothing is trashed after a failed upload, the working directory is always removed |
| `uptime-check.sh` | one failure is counted, the second raises one alarm with `@everyone`, nothing repeats; the alarm says what failed, whether the container answers locally and what an ingress outage costs; recovery posts a "back up" with the minutes rounded up and no mention; a refused webhook is retried on the next run (alarm) and owed (recovery); checks are independent; `FAIL_THRESHOLD` |

## What it found

* **F-041** — both prune scripts treat any option other than a leading `--dry-run` (`--dryrun`, `-n`, `--dry`, `-h`) as "run for real";
  `prune-releases.sh` carries on when `docker ps` fails and then no longer protects the release a container runs from, while
  `prune-docker-images.sh` stops in the same situation; `KEEP_OLD=-1` or `2.5` keeps no backup.
* **F-042** — `drive-backup.sh` fails silently (exit code only) when the env file has no webhook; `KEEP=0` trashes the new dump.
* Observation: `uptime-check.sh` is correct as written, and says in its header what it cannot do (a dead host sends nothing).

## Proposed fix (not applied)

`patches/0003-prune-scripts-options-keep-old-docker-failure.patch` (`git apply --check` passes): both prune scripts refuse anything but no
argument or `--dry-run` (exit 2 with the usage line) and a `KEEP_OLD` that is not a whole number; `prune-releases.sh` stops when `docker ps`
fails instead of carrying on with fewer protected releases. Proof-checked here: with `PROPOSED=1 OPS_SCRIPT_DIR=<patched scripts>` exactly four
tests fail, the KNOWN GAP tests that pin today's behaviour (three in `releases`, one in `images`), the four PROPOSED tests pass, and the
`backup` and `uptime` suites and all other tests are unaffected. Not applied: `Panel/scripts` is installed on the host as is (AGENTS.md rule 4).

## Using it

```
for t in releases images backup uptime standin; do node --no-warnings --test cloud-code-ideen/ideas/idea_021_ops-scripts/test/$t.test.mjs; done
OPS_SCRIPT_DIR=/path/to/changed/scripts node --no-warnings --test …/test/releases.test.mjs     # judge an edited copy of the scripts
```

## Verification

| What | Evidence |
|---|---|
| The stand-ins | executed (`standin.test.mjs`) |
| The contract above | executed (see the test counts in `STATUS.md`) |
| Mutations of the four scripts | **143 deliberate breaks (options and `set` flags, defaults, which directories/images are protected, the dry run, Drive query and upload calls, deletion versus trash, retry and alarm paths, probe handling); all caught** (`test/mutations.test.mjs`, about 6 minutes on 4 cores, run one at a time). The first run of 146 left 19 alive: some were equivalent and the list went from 146 to 143 entries, the rest showed missing tests (a folder name from the environment, the container name, a `=` inside a value, the first of several matching lines, an alarm without a webhook, an alarm that fails, a missing folder, resumable upload, trash instead of delete, UTC dump names, HTTP errors as failed probes, the outage start kept) or stand-ins that did not look hard enough. The second run of 143: executed, none alive. |
