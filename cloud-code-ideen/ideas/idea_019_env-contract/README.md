# IDEA-019 — The environment contract: what the code reads, what the container gets, what the operator is told

**Question it answers:** a Panel service can only use an environment variable if three documents agree: the code reads it,
`Panel/docker-compose.prod.yml` passes it into the container, and `Panel/.env.production.example` tells the operator to set it.
Today nothing compares the three. A variable that is documented and read but never passed fails silently: the operator sets it,
the container never sees it, and the code takes its default (or turns the feature off). Can that be found mechanically?

Status: **PASSED as a prototype.** `bin/env-contract.mjs` reads the real compose file, the example, the four Dockerfiles and
the source of the four deployed services (read-only) and applies five rules. On the repository as checked out it reports
**14 findings: 1 error, 5 warnings, 8 info**. The error is real and is finding **F-037**: `STEAM_API_KEY` is documented for
the ingress service and never passed to it, so the Steam ban check cannot work in the compose deployment. Nothing in the Panel
was changed.

The tool itself is static: it does not run Docker (the tests do, as a second reader of the compose file), does not see the
`.env.production` on the host, the platform's variables or anything a container gets from outside this repository; a compose feature it does not read (`extends`, profiles,
anchors, `environment:` written inline) is reported as a note, not guessed. Source is scanned with regular expressions, so
`process.env[name]` with a computed name is counted but cannot be attributed to a variable.

## The rules

| Rule | What it says | Why it matters |
|---|---|---|
| **E1** | A service reads `NAME` and the compose file never passes it (not in `environment`, not as a build argument, not as a Dockerfile `ENV`) | The operator's value cannot take effect. **error** when the example documents it and the code has no default; **warn** when documented with a default, or undocumented without one; **info** when only the code's default is possible |
| **E2** | The compose file substitutes `${NAME}` and the example does not list it | Nobody setting up a second instance is told. **info** when the substitution has a default |
| **E3** | The example lists `NAME` (uncommented) and neither the compose file (as `${NAME}`) nor the deploy script uses it | A dead line in the operator's checklist; says when the compose file sets the same name to a fixed value |
| **E4** | The compose file passes `NAME` and nothing in that service's source names it | Dead configuration (info) |
| **E5** | `NAME: ${OTHER}` without a default, while the code reads `NAME ?? "fallback"` | An unset `OTHER` arrives as an empty string and `??` never falls back |

The bot has no compose file: its contract is `discord-bot/.env.example` and the variables its `config.js` reads through the
`env` parameter, and only E1 applies to it.

## Using it

```
node cloud-code-ideen/ideas/idea_019_env-contract/bin/env-contract.mjs                  # text, exit 1 on a warning or error
node …/env-contract.mjs --format md --out ENV-CONTRACT.md                                # the report in this folder
node …/env-contract.mjs --baseline env-baseline.json                                      # fail only on a NEW warning or error
node …/env-contract.mjs --baseline env-baseline.json --update-baseline                    # accept today's findings
```

`ENV-CONTRACT.md` is the full report with the inventory (one row per variable per service: how often it is read, in which form,
who provides it, whether it is documented). `env-baseline.json` holds the 14 findings of today, so a CI step would fail only for
something new.

## Verification

Run: `node --no-warnings --test test/parsers.test.mjs test/reads.test.mjs test/contract.test.mjs test/report.test.mjs test/input.test.mjs test/repo.test.mjs test/real.test.mjs test/docker.test.mjs test/cli.test.mjs`
(`test/mutations.test.mjs` is the slow one).

| What | Evidence |
|---|---|
| Compose reader: map and list environments, build args, `env_file` in three forms, comments, blank lines inside blocks, empty blocks, the last service, what it does not understand (a note) | executed |
| `${…}` references in every form (plain, `-`, `:-`, `?`, `:?`), scalar unquoting, `.env` and Dockerfile `ENV`/`ARG` readers | executed |
| Source scanner: bare / `??` / `\|\|` reads with the fallback text, methods between the variable and its fallback, bracket access, computed keys, mixed-case names (`process.env.Mixed` is not a read of `M`), parameter-style reads without double counting | executed |
| **Every rule against a small repository in which everything agrees (no finding) and the same repository changed in one way**: all four severities of E1, the evidence, defaults that are empty, a reviewed downstream default, Prisma's `env()` for the two Express services only, the bot, the order of findings | executed |
| **The real repository:** the compose file is read without a single unread line; the parsed `${…}` references equal a plain text search; every finding is re-confirmed by a search that does not use the rules; the 14 findings, F-037 in detail | executed |
| **Docker as a second reader:** `docker compose config` (no daemon, empty environment, made-up values `SYN_<NAME>` for every substituted variable) resolves the real compose file; environment keys, build argument keys and all 51 values of the 8 services equal the reader's, and with `STEAM_API_KEY` set for the substitution no container receives it (F-037, E3) | executed |
| CLI: exit codes 0 / 1 / 2, baseline update / known / new / resolved, `--out`, JSON, an unreadable repository named by file, compose notes on stderr; the Markdown report and the baseline equal a fresh run | executed |
| Mutations of `src/` | **367 deliberate breaks of the parsers, scanner, rules, input reader and report; all caught** (`test/mutations.test.mjs`, about 5 minutes on 4 cores). The first run left 40 of 380 alive: 9 were dead code that was deleted (a redundant blank-line test, ignored return values, a redundant sort, a form test that a fallback test already implied), 4 were equivalent mutants that were dropped, 2 showed a real semantic hole (a compose build argument counted as provided even when the Dockerfile declares no `ARG` for it, so it never reaches the image) and the rest were missing tests (comments after keys, blank lines in blocks, Windows line endings, spaces in bracket keys, trimmed text, unreadable files in the middle of a walk). The second run's two survivors were equivalent too. A third bug came out of the new tests: `ENV 9LIVES=1` was read as `LIVES=1`. executed |

Two bugs in the scanner were found while writing the tests, before any mutation run: `process.env.Mixed` was read as the
variable `M`, and in a file that reads `env.NAME` as a parameter, `process.env.NAME` was counted twice.

## What it found

* **F-037** — `STEAM_API_KEY`: documented, read with an empty default in `ingress-api/src/handlers.ts:56`, absent from the twelve
  variables the compose file gives that container. The handler answers "not banned" for everyone.
* **F-038** — `DEVLOG_PRIVATE_KEY` is substituted by the compose file and appears in no example; `WEB_URL` is read by the server
  but the compose file passes `WEB_ORIGIN` built from it, not `WEB_URL`; `PANEL_API_URL: ${API_URL}` without a default in front
  of a `??` fallback; `INGRESS_URL` is listed in the example with a public URL while the compose file hard-codes the internal
  one; `TURN_REALM` is passed to a service that never names it; six variables can only ever have their code defaults.

## Not done

Reading the `.env.production` of a real host (not available and not sought), the host's real Docker state, variables read by the web service's build step beyond `ARG`, and a rule for variables the code requires to be set
(`throw` on a missing value) — it would need a data-flow pass the regular-expression scanner does not have.
