# IDEA-018 — The privacy policy against the code: a ledger that notices when either moves

**Question it answers:** `Panel/apps/web/lib/privacy-content.ts` (the text of `/privacy`) makes 42 statements. The code behind
it changes every week. Nothing connects the two: a new column, a new host, a changed retention period or a rewritten sentence
can make the page untrue (or incomplete) without any test failing. Can the statements that *can* be checked against the source
be checked mechanically, and can the rest be marked as unchecked instead of silently trusted?

Status: **PASSED as a prototype.** `bin/privacy-claims.mjs` reads the real policy and the real source (read-only), classifies
every sentence, runs 25 checks and compares the result with a reviewed ledger. On the repository as checked out it finds
**8 gaps** (the code does something the policy does not say) and **17 statements that hold**, all written down in
`PRIVACY-CLAIMS.md` and as findings F-032 to F-036. Nothing in the Panel was changed; no data was read, only source files.

This reads source code. It does not say whether any sentence is enough under any law, it cannot see data (whether the old ticket
tables hold rows, whether any password hash exists), hosting, backups or what is done by hand, and a regular expression over
source is a net with holes. Where a statement is about people or contracts, the ledger says so (`legal`, `organizational`,
`external`) and does not pretend to check it.

## How it works

1. **Sentences with fingerprints.** `src/privacy.ts` gives every sentence of the policy an id (`3.4` is the fourth of section 3)
   and a fingerprint of its words. `src/ledger.ts` records, per sentence, what kind of claim it is (`code`, `legal`,
   `organizational`, `external`, `unchecked`), which checks speak to it, and the fingerprint it was reviewed with. An edited,
   added, removed or reordered sentence is reported by id: *re-read this one against the code*.
2. **Checks.** `src/checks.ts` has 25 checks, each one a function over a `Repo` (the real tree, or strings in the tests)
   answering **holds**, **gap** or **unreadable**. *Unreadable* means a file or an anchor moved: the answer is "ask a person",
   never "fine". A gap check reads the policy text too, so it **closes itself** once a sentence says the thing.
3. **A decision for every column and every host.** `src/inventory.ts` finds the columns of `schema.prisma` that can hold
   something about a person (text columns by name, every Json column; 65 today); each has a line in the ledger saying what it
   is and which sentence covers it. `src/hosts-table.ts` does the same for every host the code names (browser, server, link,
   namespace, switched-off integration). A new column or host without a decision fails the run.
4. **Expected answers.** The ledger holds what each check answered when it was last reviewed. A different answer — a gap that
   closed, a statement that stopped holding, a check that cannot find its code any more — is reported as a thing to look at.
5. **Reports.** Text, JSON and `PRIVACY-CLAIMS.md` (every sentence with its answer, each gap with sentence, facts and
   `file:line`, the column register, the host table). Exit code 1 when anything needs a person, which makes it usable as a check
   if the Panel team wants one: `node cloud-code-ideen/ideas/idea_018_privacy-claims/bin/privacy-claims.mjs`.

The schema parser is the one of IDEA-017, copied (`src/prisma-schema.ts`) so this idea stands alone; a test holds the copy equal
to the original.

## Verification

Run: `node --no-warnings --test test/privacy.test.mjs test/repo.test.mjs test/inventory.test.mjs test/schema.test.mjs test/checks.test.mjs test/audit.test.mjs test/report.test.mjs test/real.test.mjs test/vendored.test.mjs test/cli.test.mjs`
(`test/mutations.test.mjs` is the slow one).

| What | Evidence |
|---|---|
| Sentence ids, fingerprints (whitespace-insensitive), selectors by id and by section ("1." does not pick up section 10) | executed |
| The `Repo` abstraction on strings and on a real temporary tree (dependency, build and test directories skipped); host extraction; line numbers and evidence | executed |
| **Every one of the 25 checks against a made-up repository in which it holds and against that repository changed in the one way that should move it** (a provider added, a hook removed, a TTL lengthened, two orders swapped, a host added, a sentence rewritten, a file gone, an anchor renamed); a failure of the check itself is not hidden as "unreadable" | executed |
| The column inventory: every name the pattern looks for as a column, plain words not matched, ids/counts/timestamps excluded, only String and Json | executed |
| The audit against the real repository with one thing changed at a time: an edited, a new and a removed sentence; a new column; a column that disappeared; a gap that the text closes; a ledger that contradicts itself; a check whose code moved | executed |
| **The real repository:** the 42 sentences and their fingerprints equal the ledger; every check answers as reviewed; evidence quotes the line it points at (all pieces, checked character by character); every gap has a finding in `FINDINGS.md`; each host is counted as disclosed by its own name and no other | executed |
| The reports on a hand-made audit, character by character; `PRIVACY-CLAIMS.md` equals a fresh run | executed |
| CLI: exit codes 0 / 1 / 2, `--out`, JSON, a repository with the policy and none of the code (every check unreadable) | executed |
| Mutations of `src/` | **418 deliberate breaks of the ledger machinery, checks, audit, report and host table; all caught** (`test/mutations.test.mjs`, 12 minutes on 4 cores). The first full run missed 66 of 419: they found one real bug (`constant()` matched `RETENTION_MS` inside `DEV_LOG_RETENTION_MS`), one check that held vacuously on an empty tree, and a lot of missing assertions. The 66 were fixed, then the subset and the complete list re-run: executed |

## What it found

Each is a difference between the text and the source (E2: both read; the checks run on the real files). See `FINDINGS.md`.

* **F-032** — four hosts the browser may contact (`docs.fivem.net`, CARTO twice, NASA GIBS) and the Steam Web API (which receives a
  joining player's Steam ID once its key is passed to the container, F-037) are not in sections 2 and 7.
* **F-033** — Discord access, refresh and id tokens are stored and used; the list of stored profile fields has none.
* **F-034** — "We have no passwords": the schema and `auth.ts` still handle password hashes for older accounts (rows unknown).
* **F-035** — the map position is shown for 15 minutes and stored up to 24 hours; the VPN answer is cached 6 hours under an IP digest.
* **F-036** — revoked bans and their identifier receipts, `Member` names and Discord IDs after an account is deleted,
  `RedemptionKey.discordId`, `TicketTranscript` copies, and the four panel ticket/chat tables nothing reads any more.

What holds, and was worth knowing: no IP or browser details in the login session (a hook empties them — the sentence is true),
the audit log has no relation so nothing deletes it, live values live 10 seconds in Redis and no player table has a position
column, the geo record is `{ c, la, lo, t }` and holds no address, both ways of lifting a ban delete the evidence **before** they
revoke it, 90/14 days match the retention jobs, deleting a license cascades through eight tables, AI support is off without a key.

`SUGGESTED-WORDING.md` has plain sentences for each gap, for the owner to take or leave. It is not legal advice.

## Limits — read before trusting it

* **It is a net, not a proof.** Checks are regular expressions and a schema parser over source. A different spelling of the same
  thing is "unreadable" (and asks for a person), but a new data flow that avoids every pattern (a `fetch` through a helper that
  builds its URL from parts, a new table with an unusually named column) is not seen. The column pattern has holes by design
  (a column called `handle` slips through); the host scan sees `http(s)://` literals only.
* **It does not read data.** Whether `Account.password` has rows, whether the ticket tables are empty, what Redis holds right now:
  unknown, and not to be found out from here.
* **Statements about people are not checked**: who operates the service, how requests are handled, what the hosting provider
  does, how long backups live. They are listed as such.
* **A code path the deployment never enables still counts.** The Steam call above is in the source and absent from the running
  system until the compose file passes the key; the ledger reads the source.
* **Hosts that exist only in deployment** (Apache, Cloudflare, the Drive backup timer) are not in this repository.
* One sentence (5.6, evidence clips) is marked `unchecked`: a check would have to follow the resource-to-ingress upload path.
* The ledger is a snapshot of one person's reading. Its value is that it breaks loudly when the text or the code moves, not that
  today's reading cannot be wrong.
