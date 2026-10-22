# IDEA-002 — Console Explainer and Ticket Redactor

Paste lines from the FXServer console, the dashboard console, or what a player saw. The explainer
says what state the server is in and what to do, and a second box gives a copy with private data
removed that is safe to paste into a ticket. CLI and one browser page, no dependencies, nothing
is uploaded.

## Problem

The resource prints dozens of operational messages, and a customer cannot act on most of them:
the exploration report on messages found, among others, tamper reasons, an integrity mismatch that
is only `logDev`, `Fatal resource error E2/E4/E5` (which makes txAdmin restart in a loop), and ~50
player kick texts that all say "please reconnect". The Discord support bot knows eight situations.
Customers who do ask for help paste raw console text with their IPs, license and Steam identifiers,
webhooks and user names in it. (Sources: FINDINGS F-011, F-017 reported; the message texts
themselves were re-read in `server.lua`/`ingress.js` for this catalogue.)

## What is new

- A catalogue of **88 messages** (60 console lines, 18 Panel notices, 10 player-facing texts) with cause and
  steps, each tied to the literal text in `server.lua`/`ingress.js` (the **anchor**).
- A **drift guard**: the test reads the shipped source and fails when an anchor is no longer there,
  and a second test proves the guard notices a reworded message. The Discord bot text has no such guard.
- A **coverage measure**: of the 66 distinct string literals that `server.lua` passes to
  `logWarn`/`logOk`/`log`, the catalogue explains 61. The other five are two activity lines
  ("joined the server", "disconnected"), `Remote console: …`, the continuation line
  `set onesync_population false` (shown as detail of its message) and a literal that only
  matches with a number appended. The measure is an extraction by regex, not a guarantee of
  completeness (messages built by concatenation across lines are only seen by their first part).
- A **redactor** with stable placeholders (`<ip-1>` is the same everywhere), a reversible mapping
  that stays with the customer, and an option to keep the server's own address that Wails prints.
- No existing equivalent in the repository (bot knowledge, docs and Panel were checked in the
  exploration reports; the bot's `support-knowledge.js` has no redaction and no message catalogue).

## Content rule

Explanations state what the server is doing and what the customer should do. They never describe
how detection or self-protection works (AGENTS.md rule for customer-visible text). A test scans every
title, cause and step for a list of internal terms (poly1305, heartbeat key, threshold, strike, …).
That list is a tripwire, not a review.

## Run / test

```bash
node --no-warnings ideas/idea_002_console-explainer/cli.mjs fixtures/startup-problem.log
node --no-warnings ideas/idea_002_console-explainer/cli.mjs server.log --json
node --no-warnings ideas/idea_002_console-explainer/cli.mjs server.log --redact [--keep-server-ip]
node tools/strip-ts.mjs ideas/idea_002_console-explainer/src ideas/idea_002_console-explainer/web/dist
node tools/serve.mjs .      # open /ideas/idea_002_console-explainer/web/index.html
cd ideas/idea_002_console-explainer && node --no-warnings --test "test/*.test.*"
```

## Verification actually performed

- 27 tests, including a real-Chromium UI test (examples, hostile markup rendered as text, 375 px width
  without horizontal overflow, no console errors) and screenshots in `reports/idea_002/`.
- Every catalogue entry has a realistic sample (colour codes, txAdmin timestamps, Panel category
  prefix, multi-line player text) and is explained as exactly its own entry. This found two real design
  problems during development: a generic entry hiding a specific one (`Server tamper detected: …`
  vs `resource renamed`), and a Panel row that quotes another message
  (`Join refused while protection is paused: <gate text>`). Both fixed structurally: the entry whose match
  starts earliest in the line wins, ties go to catalogue order.
- Redaction property tests with a seeded generator: 1500 random IPv4/Steam/license/token/Discord-ID/
  e-mail blocks and 1500 random IPv6 addresses (full, compressed, upper case, followed by a sentence
  period) never survive, the mapping restores the original text exactly, and a second pass changes
  nothing. The IPv6 test found a real leak (an address followed by a full stop, which is exactly how
  the console prints "Detected public IP: <v6>.").
- Mutation checks: six deliberate breaks (earliest-start rule, continuation lines, leftover-only player
  matching, hex redaction, IPv6 redaction, colour-code stripping) each made at least one test fail.
- Degenerate and oversized input (200k-character lines, 50k repeated tokens) finishes in well under
  the test's 3–4 s budgets.

## Limits

- **Player names are only replaced where Wails prints them** (`BANNED`, `BLOCKED BAN EVASION`,
  `joined/disconnected/connection rejected`, the two `wails` command outputs). A name anywhere else is
  not recognised; a test documents this and the page says so. This is not anonymisation.
- Anchors prove the *text* still exists, not that the explanation is still *true*. If behaviour changes
  while the message stays, the entry goes stale silently.
- Several explanations rest on documentation and reading, not on a live FXServer: the two-minute
  grace period (X050/X063), the effect of `onesync_population` (X012), the txAdmin restart behaviour
  (X008/X047). Nothing here ran against a real server.
- The first step of X002 refers to the server.cfg check (IDEA-001), which is a prototype and not yet
  in the Panel. In production the step would link to it.
- The redactor errs on the side of over-redacting (version strings with four numeric parts such as
  `10.0.19045.3` look like addresses).

## Path to production

1. Move `catalogue.ts`, `clean.ts`, `explain.ts`, `redact.ts` into `Panel/apps/web/lib/log-explainer/`;
   add the page under the docs or the server console.
2. Run `findDriftedEntries` in the `wails-security` CI job against `Wails/stuff/server/*` so a reworded
   message fails the build.
3. Feed the same catalogue to `discord-bot/src/support-knowledge.js` so the bot and the page cannot disagree.
4. Offer the redacted copy as a button in the Panel console.
