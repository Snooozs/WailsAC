# IDEA-016 — License expiry guard

**Question it answers:** what does an owner see when a license is about to end, and when it has? Today: "Expires 2 days ago",
in a zone nobody names, and then the servers stop (`FINDINGS.md` F-029). Can the missing part be built without touching the
Panel, and can its edge cases (the exact end, time zones, the trial campaign that ends everything at once, hostile server names)
be held to what the Panel really does?

Status: **PASSED as a prototype and a proposal.** A tested module, a demo page, and a bot-side design with running code. Nothing in
the Panel, the bot, the database or Discord was touched or contacted.

## What is here

| Path | What |
|---|---|
| `src/expiry.ts` | stages (14, 7, 3, 1, expired), wording, UTC plus viewer zone, the team's list, the banner choice |
| `src/notices.ts` | `planNotices` (what is due, never twice), `renderNotice`, `renderDigest` (one message for several licenses), `safeServerName` |
| `web/` | demo page: owner view with banner and cards, team view, the messages a job would send now, a movable clock, six time zones |
| `proposal/expiring-licenses.ts`, `proposal/notifier.ts`, `proposal/PROPOSAL.md` | a bot-only route body and the job, run against fakes; the design and the owner's decisions |
| `fixtures/build.mjs` | invented licenses pushed through the **real** `serializeLicense`, so the page gets the shape the dashboard gets |
| `reports/idea_016/*.png` (workspace root) | screenshots from the Chromium test |

## Verification

Run: `node --no-warnings --test test/expiry.test.mjs test/notices.test.mjs test/consistency.test.mjs test/proposal.test.mjs test/ui.test.mjs`
(`test/mutations.test.mjs` is the slow one, about the same again).

| What | Evidence |
|---|---|
| "Expired" at the exact millisecond equals the real `findLicenseByCallerIp` (Panel TS executed read-only, `Date` mocked): at offsets −1000…1000 ms and on 300 random offsets | executed |
| The other four sites that decide "expired" (API keys, customer role, license list, metrics) still read as pinned; the facts behind the copy (redeeming creates a license, a pinned IP is unique, one change a week, only staff extend) are pinned | read, pinned |
| `parseInstant` against a calendar reference on 4000 random field combinations, valid and not; V8's `Date.parse` accepts `02-30`, `24:00:00`, `+0100` and ten fraction digits, the module does not | executed |
| `stageOf` against a plain reference on 5000 times; every wording boundary (48 h, 2 h, 1 h) | executed |
| Planner: a job every 30 minutes for 40 days sends each stage exactly once; 500+ runs on random licenses with a flaky job never repeat, never skip ahead, never speak early or too late | executed |
| Messages: no mention, link (any case), markdown, control or direction character survives from a server name; cut between code points; embed limits hold with 200 licenses of worst-case names | executed |
| Notifier against fakes: 60 days, a job every 20 minutes, 25 % failures (rate limit, error, closed DMs); stages once, in order, never early, every message names what it records | executed |
| `expiringLicenses`: window edges inclusive, one id format, oldest linked account wins, banned account/license left out, nothing secret selected; the database prefilter loses nothing the planner would use (60 random worlds) | executed against a fake |
| The columns and types the query assumes exist in `schema.prisma` | read, pinned |
| Real Chromium: stages at the invented "now", banner, zone, the trial end to the millisecond, the clock slider, the message plan and "mark as sent", the team view, 375 px, injected text | executed |
| **173 deliberate breaks** of `src/` and `proposal/` (list in `test/mutation-list.mjs`) | executed: all 173 caught by the other tests, 0 survivors (about 3 minutes) |

## What it found while being built

* **The first notice title lied.** "ends in 14 days" was sent at 9 days left (a stage is a window, not a countdown). The demo showed
  the title next to the card's own "Expires in 9 days". Now "ends within 14 days", and a property test holds the title to the time left.
* **`safeServerName` cut after escaping.** The first version could leave half a surrogate pair or a lone backslash at the cut. A fuzz test found
  it; the cut now comes first.
* **A bidi override in a server name reversed the last word of a card** (screenshot). Names are now plain text first.
* **Dead code, found by mutations:** five calendar checks in `parseInstant` that `Date.parse` or the day check already covered, an early return
  in `formatEnd`, a null check the later one subsumed. Removed instead of tested.
* **Findings about the Panel:** F-029 (no expiry state), F-030 (three Discord invites).

## Limits — read before trusting it

* The stages (14/7/3/1) and the 7-day window for "expired" are a guess.
* The demo uses invented data and a simulated clock. The Panel was not changed; a TSX patch was not written.
* `expiringLicenses` ran against a fake that interprets the operators it uses, not against Prisma or PostgreSQL.
* The notifier assumes a thrown error with `transient: true` for a rate limit; discord.js errors have to be mapped to that.
* `Intl` zone names (`GMT+1`, `PDT`) come from the Node/Chromium ICU build; other browsers may print slightly different names.
* A license that ends while the bot is down for more than 7 days gets no "expired" message at all.
