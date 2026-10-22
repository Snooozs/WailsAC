# IDEA-005 — Player Investigation Timeline

One chronological view of a player: sessions with drop reasons, bans (and unbans, expiries), the
detection/warning log lines around them, identifier history and the Panel actions on those bans.
A ban is tied to the session it happened in, shows the findings of the 10 minutes before it, and
carries explicit cautions (Beta detection, no evidence stored, reason hidden for your role, manual,
expired). Pure functions plus a runnable browser prototype.

## Problem

Investigating one player means opening four places and joining them by hand (panel inventory 2a, E1;
the sources I re-read are named below):

- The lookup card shows identifiers, play time and a "banned" flag only.
- Bans are in another page, and `GET /licenses/:id/bans` returns active bans only
  (`revokedAt: null`, `bans.ts` read) so a revoked ban cannot be seen at all.
- Logs are in a third page, filterable by severity only, 200 newest, and linked to a player by the
  `playerName` string (`ServerLog` has no player key, `schema.prisma` read).
- `PlayerSession` (joins, leaves, drop reasons) is stored but no route exposes it (the only reader in
  `apps/server/src` is the globe route, grep).
- Evidence appears only inside the ban sheet; the panel actions on a ban (who unbanned) are only in
  the platform-admin Activity tab and, because of F-008 in `FINDINGS.md`, an unban is missing there.

## What it does

- `buildTimeline(input)` merges the sources, sorts newest first, assigns each event to the session
  that contains it (2 s tolerance), and builds the summary.
- Ban context: minutes into the session, detection/critical findings up to 10 minutes before the ban,
  identifiers first seen **after** the ban and not covered by it ("a hint worth checking, not proof
  of evasion"), and cautions. `beta-detection` uses the production `UNVERIFIED_DETECTIONS` list, which
  matters because Beta detections start **on** for new licenses (AGENTS.md, owner decision 2026-10-21).
- Honest uncertainty: log lines are matched by name and say so; when other players share the name the
  badge changes and a warning appears. Open sessions are "connected now" only when the live roster
  says so, otherwise "never closed?" after 12 hours. Session total vs stored play time and overlapping
  sessions are reported as data-quality notes.
- `timelineScope(viewer)` says which parts a viewer may receive, mirroring what the existing routes
  check one by one.
- **Redaction stays upstream.** The builder consumes data that already went through `serializeBan` /
  `serializeLog` for that viewer. The fixtures are produced by the **real production serializers**
  (`fixtures/build.mjs` loads `Panel/apps/server/src/serialize.ts` read-only), so a member's ban reason
  is `null` and a detection log reads "Details nur für Panel-Admins sichtbar" exactly as in production,
  and a test proves nothing redacted re-appears in the timeline.

## Proposed backend (not implemented here)

`GET /licenses/:id/players/:playerId/timeline`, composed from existing checks:

| Part | Needs | Redaction |
|---|---|---|
| player, sessions, identifiers | `PLAYERS_LOOKUP` | none |
| bans, unbans | `MANAGE_BANS` | `serializeBan(ban, isLicenseAdminTier(...))` |
| log lines | `VIEW_LOGS` | `serializeLog(log, isLicenseAdminTier(...))` |
| panel actions on the bans | platform admin | staff data |

Queries: `Player` + identifiers; `PlayerSession` by `(playerId, joinedAt)` (index exists); `Ban` incl.
revoked by `(licenseId, playerId, bannedAt)` (index exists); `ServerLog` by `licenseId`, `playerName` and a
time window. **The last one has no matching index** (`(licenseId, createdAt)` and `(licenseId, severity)`
exist, schema read): bound it to a window (e.g. 90 days, newest 2000) and consider an additive
`@@index([licenseId, playerName, createdAt])`, which is a Panel deploy decision (rule 4). Namesakes:
`count(Player where licenseId and playerName)`.

## Run / test

```bash
node --no-warnings fixtures/build.mjs               # regenerate fixtures through the real serializers
node tools/serve.mjs .                              # open /ideas/idea_005_player-timeline/web/index.html
cd ideas/idea_005_player-timeline && node --no-warnings --test "test/*.test.*"
```

## Verification actually performed

- 17 tests: merge/sort/session assignment, ban context (session, minutes in, leading findings,
  evasion hint, cautions), unban/expiry/manual, member vs admin redaction through production-serialized
  fixtures, name ambiguity, ongoing/unclosed/overlapping/bad sessions, boundary tolerance, the
  initial-identifier collapse, play-time mismatch warning, a seeded property test (200 random
  inputs: sorted, unique ids, session links consistent, counts equal inputs), a 20,000-event
  performance check (< 1 s asserted), and a real-Chromium UI test (filters, keyboard collapse,
  viewer switch, failed-load error state, 375 px width, screenshots in `reports/idea_005/`).
- **Permission matrix:** all 128 permission subsets × owner × temporary access × platform admin
  (1024 viewers) are compared with the real `hasPermission` from `@wails/types` and the tier formula;
  a second test reads `isLicenseAdminTier` in `license-access.ts` and fails if the formula changes.
- Seven mutation checks (session end, evasion comparison, beta caution, tier gate, finding severities,
  sort order, audit visibility) each failed at least one test.
- A first fixture had a play time that disagreed with its sessions; the new data-quality warning
  caught it (the fixture was wrong, not the code). Screenshot review found a timestamp formatting bug
  that dropped the minutes ("21Z"); fixed and now asserted.

## Limits

- Fixtures are synthetic. No real customer data was used and no real route was called.
- The route is a proposal; the timeline has not been run against a database or the live Panel.
- Logs by name can still be wrong when a player renamed: the log table has no key to fix that.
- `detectionType` is assumed to equal the configuration key (true for the Lua server lanes I read;
  not verified for every report path), so the Beta caution can miss a differently spelled type.
- The evasion hint compares identifiers only; shared IPs/HWIDs between different players are not
  searched here.
- Panel actions are shown only when the caller supplies audit rows; the proposed route would pass
  them for platform admins only.

## Path to production

1. Add the route above with the existing permission helpers; serialize first, then call `buildTimeline`.
2. Port `src/timeline.ts` to `Panel/apps/web/lib/timeline/` (pure TS, no imports) and `web/app.js` to a
   page under `server/[serverId]/lookup/[playerId]`, replacing the lookup card's dead end.
3. Add the index and the F-008 fix so unbans show up in the audit rows.
