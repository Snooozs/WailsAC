# Proposal: tell license owners before a license ends (not applied)

Nothing in this folder touches the Panel, the bot or any database. It is a design with running code behind it
(`../src`, `expiring-licenses.ts`, `notifier.ts`), so that the owner can accept, change or drop it.

## What exists today (read, `FINDINGS.md` F-029)

* The dashboard shows "Expires" and a relative or absolute date, in the viewer's zone, with no zone printed
  (`Panel/apps/web/app/dashboard/page.tsx:39`, `app/dashboard/server/page.tsx:33`, `lib/format.ts`).
* Nothing marks a license that is about to end or has ended.
* When it ends, the ingress refuses it, the resource closes its gate, connected players are dropped (AGENTS.md), and the
  Discord bot drops the customer role at its next sync. No message.
* AGENTS.md records that this is intended for trials ("die Server-Owner sind selbst zuständig"). **This proposal does not
  change what happens at the end** (no grace period, no extension). It only makes the end visible.

## Parts, smallest first

### A. One module for "what does this end date mean" — `src/expiry.ts`

Stages 14, 7, 3, 1 days and "expired"; wording; UTC plus the viewer's zone; `bannerFor` picks the one license that matters.
Pure TypeScript, no dependencies, erasable syntax only. In the Panel it would live in `apps/web/lib/` (the `.ts` import
specifiers need the usual change). The boundary is the ingress' own: a license is expired when the end is strictly in the
past, executed against the real function in `test/consistency.test.mjs`.

### B. Dashboard (web only, no API change)

`license.expiresAt` already arrives as an ISO string (`serializeLicense`). Where it is rendered today, use
`expiryState(license.expiresAt, new Date())` for the label and a colour, and `formatEnd(…, browserZone)` for the date. A
banner on `/dashboard` and `/dashboard/server` from `bannerFor(licenses, now)`. `web/` shows exactly this with invented data,
including the team's table (`endingAround`). No Panel file was edited; a TSX change was not written because nothing here can
compile the Panel (no `node_modules`), and an unbuilt production patch is not worth offering.

### C. A bot-only route — `expiring-licenses.ts`

`GET /internal/expiring-licenses`, next to `routes/customer-discord-ids.ts`, behind the same shared secret
(`requireTrialBotSecret`). It returns licenses inside the window (14 days ahead, 7 behind) with the owner's Discord id or
`null`. The response holds no license key, no server address, no ban reason and no settings (pinned by a test on the `select`).
Wiring, 10 lines, to be added in `routes/` and mounted where the other two are:

```ts
import { Router } from "express";
import { db } from "@wails/database";
import { requireTrialBotSecret } from "./trial-keys.js";
import { expiringLicenses } from "./expiring-licenses-query.js"; // the function of this proposal, with the db passed in

export const expiringLicensesRouter = Router({ caseSensitive: true });
expiringLicensesRouter.get("/expiring-licenses", requireTrialBotSecret, async (_req, res) => {
  res.json({ licenses: await expiringLicenses(db) });
});
```

No migration, no new column, no change to a running resource: Rule 4 is not touched. A test reads `schema.prisma` to check
that every column the query names exists with the type it assumes.

### D. The bot job — `notifier.ts`

Every few minutes (the customer-role sync runs the same way): fetch, plan with `planNotices`, send, record. Properties that
the tests run against fakes:

* a stage is sent once; a more urgent stage still goes out after a calmer one; a bot that was down for days sends the current
  stage, not the backlog; a renewal (a new end) starts again, because the key contains the end;
* one message per owner and run: a person with three trial licenses ending together gets one message that names all three
  (more than fifteen are split, so nothing is recorded as told without being named);
* at most 25 messages per run; a rate limit stops the run and nothing is recorded for what did not go out;
* a person whose DMs are closed (`undeliverable`) is recorded and not retried every run; a failure that is not a rate
  limit is retried next run; an owner with no Discord account is counted, not messaged;
* **at-least-once**: the record is written after the message is out. A crash in between repeats one message. The other order
  would lose a warning instead; for a warning, a repeat is the better failure;
* a server name is attacker text (it follows `sv_hostname`): no mention, link, markdown or direction override survives into a
  message, and `allowed_mentions` is empty.

The bot is CommonJS (`module.exports`); the files are ESM TypeScript and need a mechanical port. The store would follow
`ticket-store.js` (atomic file write).

## Decisions that are the owner's

1. **Channel.** A direct message reaches the person, fails when DMs are closed, and uses the Discord id the customer-role sync
   already reads. A ticket or channel ping is visible but public or heavier. The code does not decide.
2. **Stages and wording.** 14/7/3/1/expired are a guess. The text never says "redeem" (a second license is not a renewal) and
   does not explain how anything is detected or protected.
3. **The Discord link.** Three different invites exist in the repository (`FINDINGS.md` F-030). The notices print none without
   an `discordUrl` option, so a wrong link cannot be sent by accident.
4. **Privacy page.** Messaging an owner about their license is processing of their Discord id for a new purpose; `/privacy`
   (`lib/privacy-content.ts`) would need a sentence **together with** the release, not before (Rule 4 reads the same way for
   every panel text).
5. **Trial end.** All trials end at 2026-10-31T23:59:59+01:00; the first stage would already be due for every trial license
   on the day this ships, so the first run sends everyone a message at once (25 per run keeps that gentle).

## What is verified and what is not

| Part | Level |
|---|---|
| Stage/boundary rules against the real ingress function; planner invariants over random licenses; wording | executed (unit, property) |
| Dashboard behaviour with invented data | executed in Chromium, including 375 px and hostile names |
| `expiringLicenses` against a fake database that interprets exactly the operators the query uses; column names and types against `schema.prisma` | executed against a fake; schema **read** |
| That Prisma sends this query as intended; the route wiring | **not run** (no Prisma client, no Express here) |
| Discord: DM delivery, rate-limit headers, closed DMs, the error object shape (`transient`) | **not run**; the job only assumes a thrown error with `transient: true` for a rate limit |
| Any real license, owner, Discord account or message | **none**; every record in the tests is invented |
