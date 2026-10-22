# FINDINGS — confirmed facts and hypotheses about the existing Wails product

Date of inspection: 2026-10-22 (Europe/Berlin night session). Production code was only read,
never modified or run against live systems.

## Evidence levels

| Level | Meaning |
|---|---|
| **E3 executed** | I ran the real production code (read-only) and observed the behaviour |
| **E2 read** | I read the code path myself, end to end, in this session |
| **E1 reported** | An exploration agent reported it; I did not re-read it. **Pointers only.** |

**Method note.** The exploration agents' line numbers were wrong for the backend report (for
example it cited `bans.ts:392-415` and `redeem.ts:430` while the files have 136 and 57 lines), and
its claims sometimes mixed files. Every item I carry as E2/E3 was re-read by me. Everything marked
E1 may be wrong in detail; check before acting.

---

## Confirmed (E2/E3)

### F-001 `license_watermark` push can never be delivered — E3 (function) + E2 (pipeline)
`Panel/apps/server/src/routes/console.ts` (`POST /licenses/:id/watermark/push`) publishes
`{ type: "license_watermark" }` through `publishDownstreamEventRequired`. The type is in the hub's
`REQUIRED_DOWNSTREAM_TYPES` and in `ingress.js`'s `ALLOWED_DOWNSTREAM_PUSH_TYPES`, but **not** in
`ALLOWED_DOWNSTREAM_TYPES` / `ACKNOWLEDGEABLE_DOWNSTREAM_TYPES` of
`Panel/apps/ingress-api/src/downstream-delivery.ts`.
- E3: running the real `decodeDownstreamMessage` returns `null` for `license_watermark` and a
  decoded event for `console:execute` (`ideas/idea_003_contract-lint/test/watermark-repro.test.ts`).
- E2: `ws.ts` does `const decoded = decodeDownstreamMessage(message); if (!decoded) return;` (no ACK),
  and `publishDownstreamEventRequired` rejects with `downstream_delivery_timeout` after
  `DOWNSTREAM_ACK_TIMEOUT_MS`, which the route turns into `503 server_unavailable`.
- Existing tests mock the publisher (`console.test.ts`) and `test-license-watermark.mjs` only tests
  the Lua handler, so nothing connects the two halves.
- Impact: the forensic watermark feature (AGENTS.md "Code-/Daten-Watermarking") is dead on the
  Panel→resource path. Nothing breaks for customers; the feature simply never works. Not yet
  deployed to production per AGENTS.md, so there is no live regression.
- Fix: `patches/0001-allow-license-watermark-downstream.patch` (two lines; `git apply --check` passes).
  With the patch applied in memory the contract lint has 0 violations. Order note for rule 4: this is
  Panel-only and additive, no resource release required for the route to start working.

### F-002 `GET /v1/bans/search` filters on a field it redacts — E2
`Panel/apps/server/src/routes/v1/index.ts`: the query matches `reason contains q`, but the response
goes through `serializeBan(ban, false)`. A holder of an API key can recover the hidden reason by
substring probing (a classic oracle). Mitigations that exist: API-key creation is disabled
(`API_KEYS_ENABLED=false`, E1), `q` ≤ 100 chars, `take: 50`. Existing keys are reported as still
working (E1). Fix: drop the `reason` clause from the v1 search (keep `playerName`).

### F-003 `GET /v1/bans/recent` accepts a negative or fractional `limit` — E2 (Prisma semantics from docs, not run)
`const limit = Math.min(Number(req.query.limit) || 20, 100)`. `-1000000` passes through as a negative
`take`; Prisma documents negative `take` as "from the end", i.e. an effectively unbounded read of
that license's own active bans. `1.5` is not an integer and should fail validation (500). Scoped to
the key's license, so low severity. Fix: `z.coerce.number().int().min(1).max(100)`.

### F-004 `DELETE /bans/:id` overwrites revoke metadata on repeat calls — E2
`bans.ts` does `tx.ban.update({ where: { id } , data: { revokedAt: new Date(), revokedBy } })` with no
`revokedAt: null` guard, then publishes `ban:deleted` again. A second call (a double click, a
script, another member) replaces `revokedAt`/`revokedBy`, so the record of who unbanned and when
can be rewritten, and the realtime event repeats. The ingress path (`wails unban`) is atomic
(`updateMany … revokedAt: null`, E1). Fix: `updateMany` with `revokedAt: null` and 404/409 when count is 0.

### F-005 A ban with a non-Panel `evidenceUrl` cannot be revoked — E2
`handlers.ts` accepts `evidenceUrl: z.string().url().max(2048)` from the resource with no
origin/pattern check. Both revocation paths (`bans.ts` DELETE and ingress `unbanPlayer`) require the URL
to match `/api/licenses/<id>/evidence/<captureId>` and otherwise fail closed (`503
evidence_cleanup_not_configured` / `evidence_cleanup_failed`). A ban stored with any other URL (bug,
format change, modified resource on the owner's own server) stays active until someone edits the
database. Options for the owner (a decision, not a patch): constrain the schema to the Panel pattern,
or treat non-matching URLs as "no local evidence to delete" on revoke.

### F-006 Redemption claim and license creation are not one transaction — E2
`redeem.ts` claims the code (`updateMany … redeemedAt: null`) and then calls `license.create`
separately. If the create throws, the code stays claimed and no license exists; the customer must
contact support. The claim itself is correctly atomic. Fix: wrap both in `db.$transaction`.

### F-007 `POST /redeem` has no rate limit and codes have 48 bits — E2
`redeem.ts` has no limiter and `apps/server/src/index.ts` contains no rate-limit middleware for
`/api` (grep). `generateRedemptionCode()` is `REDEEM-` + three groups of `randomBytes(2)` = 48 bits.
Online guessing at 48 bits is impractical, so this is defence in depth, but the three outcomes
(`invalid_code` 404, `already_redeemed` 400, `code_expired` 400) also confirm which codes exist.
Trial codes carry `discordId` (schema) but `redeem.ts` never compares it with the redeemer, so a
trial code can be passed on (E2, by design unless the Discord ID should bind it).

### F-008 Unban and member changes are audited without `licenseId` — E2 (bans) / E1 (members)
`discordAuditMiddleware` derives `licenseId` from `/licenses/<id>` in the URL. `DELETE /api/bans/:id`
has no such segment, so the AuditEvent row has `licenseId = null` and does not appear in a
license-scoped audit view; the Panel's `activity` tab for a server therefore misses unbans. The row
still carries `targetType: "bans"`, `targetId: <banId>`. Fix: resolve the license from the ban in the
route and set it, or look the ban up in the middleware.

### F-009 Audit bodies and Discord admin posts contain free text in clear — E2
The same middleware stores `redactAuditValue(req.body)` and posts `JSON.stringify(body)` to the admin
Discord channel. Redaction is by key name; ban `reason`, console `command` and live-player `message`
bodies are therefore stored and posted as written. Whether that is acceptable is a policy decision.

### F-010 Contract-lint baseline — E3
See IDEA-003: C01 (protocol), C03 (message kinds), C04 (release files), C05 (bundle chain), C06
(identifier limit), C07 (policy key limit) and C08 (runtime setting keys) agree today; only C02
(F-001) fails.

### F-011 Documentation contradicts the manifest and the code — E2
- OneSync: `docs/customer-setup.md` says that without OneSync "player data or the map remain empty".
  `Wails/fxmanifest.lua` declares `dependencies { '/server:14317', '/onesync' }`, so FXServer refuses
  to start the resource; the error comes from FXServer. The bot's knowledge text repeats the old
  symptom (E1).
- "No convars": `server.lua` hard-locks and stops itself when the dashboard switch
  `DisableNPCPopulation` is on and `onesync_population` is not `false` (it prints
  `set onesync_population false`). Not in the customer docs or the bot (E1: grep).
- "Server Details": the docs and the bot tell customers to open **Server Details**; the dashboard has
  no such label (grep over `app/` and `components/` finds it only in the docs page). The IP card is
  titled "Server-IP" (E1).
- IP change lock (E1): owners can change the IP once per 7 days and the first pin starts the timer; docs and bot say nothing.
- `routes/v1/index.ts` comments (E2): `/stats` says it differs from `GET /api/stats/global`, "which scopes to the
  caller's own licenses", but `routes/stats.ts` is network-wide on purpose (owner decision 2026-10-03, comment
  there); the same file points to a `routes/public.ts` that does not exist.

### F-012 Dead or unreachable panel code — E2
`components/command-palette.tsx` has no importer anywhere in `app/`, `components/`, `lib/` or `hooks/`.
`RedemptionKeyManager` sends only `search` (`lib/api/client.ts` `getRedemptionKeys`) although the
server paginates (E1: default 20), so the admin sees at most 20 keys while the header shows the
total (E1).

### F-012b A second route registration that can never run, with ~50 lines of retired code behind it — E3 (tool) + E2
`routes/admin.ts` registers `POST /admin/versions/bundle` twice (lines 729 and 738). The first answers
`410 zip_upload_retired` and never calls `next()`, so the second handler (with its multer upload and the
`/* c8 ignore */` compatibility block after an unconditional `return`) is unreachable. Found by rule R2 of
`ideas/idea_007_route-matrix`; the comment at 739 says "Keep the route temporarily".

### F-013 A failed fetch looks like "no data" on the bans page — E2 (bans) / E3 (scanner, 57 sites)
`server/[serverId]/bans/page.tsx` has no `isError`/`error` handling at all (grep). A failed request
renders "No bans found". `ideas/idea_008_panel-scanner` (rule Q1) finds the same in 57 places in 27 files,
among them the dashboard home (stats show 0, "Your servers" stays empty), the server layout (title
"Unknown server"), logs, console, lookup, map, multistream, configuration, bypass and the admin pages; see
F-020. The app has no `QueryCache` error handler (`components/app-providers.tsx`, read). There is no
`error.tsx`, `not-found.tsx` or `loading.tsx` under `app/` (E1).

### F-014 CI runs Node 24 while the resource declares Node 22; lint is never run — E2
`.github/workflows/ci.yml` uses `node-version: 24` in all jobs and has no `lint` step;
`Wails/fxmanifest.lua` says `node_version '22'`. `ingress.js` is shipped to run on Node 22
(AGENTS.md: "immer unter Node 22 laufen lassen"). Differences between the two are untested in CI.

### F-015 Two people on the configuration page can silently undo each other — E2 (code) + E3 (effect with the real helpers)
`PATCH /licenses/:id/policy` (and `/settings`, `/configuration`) replace the whole stored state with
the submitted body. `policyUpdateSchema` is `.strict()` with only `configuration` and `settings`, so a
client cannot even send the revision it started from, and `updateLicenseWithPolicyRevision`
(`lib/license-policy.ts`) updates `where: { id }` and only *increments* `policyRevision`. Grepping
`apps` for `If-Match`, `expectedRevision`, `ifMatch`, `baseRevision` finds nothing.
- E3 (simulated route, real helpers): a member switches `NoClip`; the owner's page, opened earlier,
  saves a different field; the stored `NoClip` goes back to its old value and nothing is rejected
  (`ideas/idea_006_config-history/test/history.test.mjs`, test "lost update").
- Impact: an owner can lose a detection switch, a bypass group or a list entry that someone else saved
  minutes before, with a success toast. The audit ledger shows both saves, so it is recoverable by hand.
- Related E2: `bypass/page.tsx` comments "Only this field travels … a bypass save could quietly revert a
  setting someone changed on another page", but the code sends `{ ...(settings ?? {}), BypassGroups: draft }`,
  i.e. the whole cached settings object. The comment describes the intent; the code does not do it.
- Fix direction (not applied): an `expectedRevision` in the policy body with `where: { id, policyRevision }`
  and a 409 the dashboard turns into "someone else changed this, reload". Additive for older pages only if
  the field is optional at first. Needs an owner decision (rule 4: Panel changes are deploys).

### F-016 What the audit ledger can and cannot show about configuration saves — E3 (real middleware executed)
Running the real `discordAuditMiddleware` against a stubbed database shows what `AuditEvent.metadata`
holds for a save: the whole submitted body, redacted **by key name** (all webhook settings become
`[redacted]`), arrays cut at 100 entries, depth limited. Consequences, all demonstrated:
- A webhook address change is invisible (only "something was saved").
- Edits beyond the 100th entry of a list are invisible. The default `BlackListedVehicles` (146) and
  `BlackListedObjects` (212) are already over that, so the first edit to either is partly unrecorded.
- A dashboard save carries the whole state, so the body says what was submitted, not what the server
  kept: for a non-owner the server restores owner-only keys and for a non-staff caller `DevMode`/
  `AutoUpdate` (`preserveAdminOnlySettings`), and the ledger still shows the submitted value.
  A history built on it must re-apply that rule (done in IDEA-006).
- Nothing in `apps` or `packages` deletes audit rows, and `(licenseId, createdAt)` is indexed.

### F-017 `@wails/types` says a delegated member "sees none" of the owner-only settings; the code shows them read-only — E2
`packages/types/src/index.ts` (comment above `OWNER_ONLY_LICENSE_SETTING_KEYS`): "A delegated
CONFIGURATION member sees and writes none of them." The code: `GET /licenses/:id/settings` and the
policy response go through `settingsForViewer`, which masks **only webhooks**; the configuration page
comment says "the owner-only values are shown read-only". AGENTS.md matches the code ("andere Mitglieder
sehen Webhooks maskiert"). Low severity (documentation only), but it matters for any new view: copy the
code's behaviour or decide deliberately. IDEA-006 hides owner-only *changes* from members on purpose and
documents that it is stricter than the page.

### F-018 An API key needs only membership to be created, serves permissioned data, and outlives the membership — E2 (dormant)
Found through the `license:member` class of the route matrix (`ideas/idea_007_route-matrix`).
- `POST /api/api-keys` authorises with `getOwnedLicense`, which is the dashboard scope: the owner, **any**
  member (even one with an empty permission list) or a staff member with a temporary window
  (`lib/license-access.ts`, read). The comment in `routes/evidence.ts` records that exactly this level was
  once the evidence gate and was raised to `MANAGE_BANS`.
- A key reads, per `routes/v1/index.ts`, the license's active bans with identifiers (`/bans/recent`,
  `/bans/search`, which also filters on the redacted `reason`, see F-002) and its players with all identifiers
  (`/player/search`): the data behind `MANAGE_BANS` and `PLAYERS_LOOKUP`.
- `apiAuthMiddleware` checks key status, license ban and license expiry only; it does not re-check that the
  creator is still a member, and `DELETE /members/:id` (`routes/members.ts`) does not touch `APIKey`.
- **Dormant:** `API_KEYS_ENABLED = false` in `routes/api-keys.ts` makes all four key routes answer 410, so
  nobody can create one now. Keys minted while the feature was enabled would still authenticate on `/v1`;
  whether any exist is not knowable from the code (E1, check the table).
- Before re-enabling: require `getLicenseForPermission(..., "MANAGE_BANS")` plus `PLAYERS_LOOKUP` (or owner only)
  at creation, and revoke or re-check keys when a member is removed. Not applied.

### F-019 The active-ban list of a license is returned whole — E2 (route) + E3 (tool)
`GET /api/licenses/:id/bans` (`routes/bans.ts:19`) calls `db.ban.findMany` without `take`, with
`include: { player: true, identifiers: true }`, and serialises every active ban on each request (read).
The route matrix lists 20 route registrations whose own file holds a `findMany` without `take`
(`ROUTE-MATRIX.md`, note R5). Most read small fixed-size tables (versions, coupons, the caller's own API keys).
The ban list is the one that grows with a customer's data: a new license collected 17 false bans in three days
(`AGENTS.md`), and a revoked ban leaves the list but an active one stays until it expires. `/licenses/:id/counts`
was added to spare the overview page this cost (comment in `licenses.ts`), so the ban page is the remaining
unbounded read. Logs are capped (`take: 200`, no cursor; see the E1 "Large lists" item). Fix direction (not
applied): a `take` plus cursor on this route and a page size in the Panel table.

### F-020 Panel scan: error states, success toasts, button names, labels, keyboard rows — E3 (scanner) + E2 (hits read)
`ideas/idea_008_panel-scanner/PANEL-SCAN.md` lists every hit with file and line; the browser semantics of the
accessibility rules were checked in Chromium. Totals on the current sources:
- **Q1, 57 hits in 27 files:** a query result is shown without ever reading `isError`/`error`/`status`. I read
  the server layout (`useLicense`: "Unknown server" header on failure), the dashboard home (`useGlobalStats`:
  zeros) and the bans page (F-013). No global handler exists, so every one of them shows its empty state.
- **T1, 6 hits:** `x.mutate(...); toast.success(...)` in the same click handler: unban (bans page, twice), remove
  member, coupon delete, toggle admin, toggle suspension. The success toast shows even if the request fails;
  I read all six blocks.
- **A1, 10 hits:** icon-only buttons with no name: pagination chevrons on the models page, the delete/edit triggers
  on the bans, admins, players, coupons, versions and users pages (several are Base UI `render={<Button/>}` triggers).
- **A2, 18 hits:** `<Label>` that labels nothing (account, coupon, version, admin dialogs, redemption keys).
- **A3, 2 hits:** the clickable rows of the bans and admin servers tables have no keyboard path (their inner buttons do).
Not claimed: that these are the only occurrences (the scanner reads known shapes), or the severity: a Q1 hit on an
admin page used by two people is not the same as one on the customer dashboard.

### F-021 Seven filters on large tables that no index serves — E3 (index facts, verdicts) + E2 (cadence and context read)
`ideas/idea_014_index-coverage/INDEX-COVERAGE.md` replays the 44 migrations to the indexes the database really has
and reduces 215 Prisma calls to their filter shape. The index facts equal what a PostgreSQL 16.15 has after applying the 44 real migrations (`pg_index`, `pg_constraint`),
and the verdicts agree with that server's planner and with SQLite's. The production image is `postgres:16-alpine`
(compose file, read), the same major version, so no btree skip scan (PostgreSQL 18, from memory of its notes) can rescue the
second item. Timings below are from a throwaway server with synthetic rows (`PG-MEASUREMENTS.md`, medians of five).
- **`Ban` by `bannedAt` (4 sites).** `bannedAt >= 24 h ago` is counted in `GET /api/stats/global` (cached 15 s, shared by
  all dashboards), `GET /api/admin/ban-stats` (staff, uncached), `GET /v1/stats` (API-key endpoint, uncached) and the
  hourly metrics cycle in ingress. No index of `bans` starts with `bannedAt`: they lead with `licenseId` or are `expiresAt` alone. The
  unfiltered `db.ban.count()` next to two of them reads every row too.
- **`GET /v1/player/:identifier`** (`routes/v1/index.ts:137`) filters `PlayerIdentifier` by `value` alone. The comment
  above the route says `@@index([type, value])` makes it "a straightforward indexed lookup rather than a scan"; with
  `type` first it does not. `AGENTS.md` already lists `@@index([value])` as a known deferred change.
- **Hourly retention deletes** (`maintenance.ts:130,132`): `ServerMetrics` by `timestamp` and `DevLogBatch` by
  `createdAt`; both tables' indexes lead with `licenseId`. `server_metrics` gets one row per server per hour and is
  kept 90 days (constants read).
Measured (synthetic: 300 000 bans, 600 000 identifiers, 648 000 metric rows): counting the last 24 h of bans 87–128 ms
as a Seq Scan, 3 ms with an index on `bannedAt`; the identifier lookup by `value` 96 ms as a Seq Scan, 0.11 ms with an
index on `value` and **0.14 ms with the existing `(type, value)` index when `type` is added to the `where`** (`seed.ts` and the ingress
simulator store values with their type prefix, E2; whether real resource data does the same and how the prefix maps to the
enum is not checked); the hourly
`server_metrics` delete reads all 648 000 rows (157 ms) to find nothing older than 90 days. These are not emergencies
at this size; they grow linearly with the tables. Real row counts are unknown here. Fix directions (not applied): `@@index([bannedAt])` and `@@index([value])` are additive but take a write lock on a large
table without `CONCURRENTLY`, which `AGENTS.md` Regel Nr. 4 puts behind an owner decision and a deploy slot; the stats
endpoints could share the 15-second cache that `/api/stats/global` already has. 18 further scan sites are on small tables
(`Version.isActive`, `ServerInfo.isOnline`, `License(isBanned, expiresAt)`) and are listed in the report only.

### F-022 `bans.playerId` has no index, and four one-to-many includes load bans by it — E3 (index) + E2 (Prisma behaviour not run)
No index of `bans` starts with `playerId` (`[licenseId, playerId, bannedAt]` leads with `licenseId`; the legacy unique
on `playerId` was dropped by `20260726133000_drop_legacy_ban_player_unique_index`). The tool finds the include sites:
`players.ts:23` (list) and `:51` (`/players/:id`), `v1/index.ts:107` (`/player/search`) and `:137`
(`/player/:identifier`, nested `player → bans`). Prisma loads a one-to-many include as a second query on the child's
key (documented behaviour, E2, not executed here), so each of these reads `bans` by `playerId` without a matching
index, and `bans` is one table for all customers. The `ON DELETE CASCADE` from `Player` is **dormant**: nothing in the
Panel deletes a player, and the only license delete (`DELETE /api/admin/licenses/:id`, `admin.ts:880`) answers 409 `server_has_history` when the license
has players or bans, so it would matter only for deletion outside the Panel or a future erase feature.
Measured: loading the bans of 500 players is a Seq Scan of 56 ms today and 5.6 ms with an index on `bans.playerId`.
The dormant cascade is expensive: deleting the 500 players of one license took 29–30 s (300 000 bans, 100 000 dev-log
batches), 17 s of it the `bans_playerId_fkey` check and 10 s the `dev_log_batches_playerId_fkey` one; an index on
`bans.playerId` alone brings it to 9.9 s, the `dev_log_batches` key needs one too. `DevLogBatch.playerId` (SetNull) is the same shape with no include on it. Six smaller tables have the same gap on
their user/license keys (`TicketMessage`, `ChatMessage`, `PendingPayment` ×2, `RedemptionKey`,
`TemporaryServerAccess`) and are not worth a write lock. Fix direction (not applied): `@@index([playerId])` on `Ban`,
subject to the same owner decision as F-021.

### F-023 Nine redundant indexes, five of them a `@unique` next to an `@@index` on the same columns — E3 (tool) + E2 (schema read)
A plain index that is a leading prefix of another index costs a write on every insert and update and serves no lookup
the longer index cannot. I read the declarations in `schema.prisma`: `RedemptionKey.code`, `APIKey.accessKey`,
`PendingPayment.orderId` and `.heleketUuid` (each `@unique` and also `@@index`), `ServerMetrics`
(`@@unique([licenseId, timestamp])` and `@@index([licenseId, timestamp])`); `Member` (`@@index([licenseId])` under
`@@unique([licenseId, discordId])`); `BanIdentifier` and `BanIdentifierAlias` (`@@index([banId])` under
`@@unique([banId, type, value])`); and `bans_licenseId_idx`, which only the database has (F-024). Dropping one leaves
its foreign key indexed, because the longer index leads with the same column. Write amplification matters most on the
identifier tables, which are written on every join and ban (`AGENTS.md`, "Panel-Schreiblast pro Join"). Measured:
50 000 inserts into a table with a unique constraint took 530 ms and 800 ms with a duplicate index next to it (+50 %, about 5 µs
per row). The affected tables are small or written in small batches (`redemption_keys`, `api_keys`, `pending_payments`,
`members`, hourly `server_metrics`, a few `ban_identifiers` per ban), so this is housekeeping, not a hot spot. Fix direction
(not applied): remove the `@@index` lines and add `DROP INDEX` migrations.

### F-024 `schema.prisma` and the migrations disagree about two indexes — E3 (replay) + E2 (migrations read)
`bans_licenseId_idx` was created in the init migration and never dropped; `schema.prisma` does not declare it (it is
also redundant, F-023). `player_sessions_one_open_per_player` is a partial unique index created by raw SQL in
`20260726221500_player_sessions_and_identifier_history`; `schema.prisma` cannot express it. This confirms the E1 note
that the open-session index exists only in a migration. `packages/database/package.json` defines
`"migrate": "prisma migrate dev"`; `migrate dev` generates its next migration from the difference between
`schema.prisma` and the migrated database, and an index the schema lacks is what that difference proposes to drop
(Prisma's documented behaviour for indexes it cannot represent; not run here). A developer who runs it after an
unrelated schema change would see the guard for "at most one open session per player" in the generated SQL.
Fix direction (not applied): a comment next to `PlayerSession` in `schema.prisma`, and the baseline check of the tool
in CI so a third difference cannot appear silently.

**Confirmed a second way (IDEA-017):** the migrations replayed on PostgreSQL and the DDL implied by `schema.prisma` compared
column by column, index by index and foreign key by foreign key (282 / 72 / 33) differ in exactly these two indexes plus the two
items of F-031. CI compares nothing (`migrate deploy` only, `ci.yml:78`), so a third difference would not be noticed;
`ideas/idea_017_schema-drift/` has the check with a baseline.

### F-025 A GET never reaches the audit ledger, so reading all of a license's players and bans leaves no trace — E2
`discordAuditMiddleware` writes an `AuditEvent` only for POST, PUT, PATCH and DELETE (`discord-webhooks.ts`, the
`res.on("finish")` filter, read). Every read route is therefore unaudited: `GET /licenses/:id/bans` returns the ban
list with all identifiers to any member with `MANAGE_BANS`, `GET /licenses/:id/players` and `GET /players/:id` return identifiers to
`PLAYERS_LOOKUP`, and the live-player data goes to the dashboard over the WebSocket. The privacy page
(`privacy-content.ts`) says that "actions you take in the panel (for example changing a server's configuration or a
ban) are written to an audit log", which is accurate for writes and says nothing about reads. Not claimed: that this
is a defect. A viewing log would be noisy (the same reason the screenshot lease is excluded), and the permission model
already limits who reads. It matters for a new bulk-read feature: the export prototype (IDEA-010) is a POST for exactly
this reason, so that the existing middleware records who took which range of data out.

### F-026 `20260813160000_disable_unverified_detection_rollout` changes every license's configuration without raising `policyRevision` — E3 (rows on PostgreSQL) + E2 (mechanism read)
The migration `UPDATE "licenses" SET "configuration" = "configuration" || '{…false…}'` for all rows (no WHERE) and sets a
new column default. `policyRevision` had existed since `20260729090000_license_policy_revision`. The migration linter
(IDEA-015) reports M7 for exactly this file and no other; on the throwaway PostgreSQL the seeded licenses row changed in
`configuration` and not in `policyRevision`. Every later configuration migration (`20260814120000`, `20260831100500`,
`20260905120000`, `20260905130000`) raises it. By AGENTS.md, a resource accepts policy only by monotone revision and the
heartbeat answer carries the database revision, so a migration that changes the policy under an unchanged revision is
invisible to a connected resource until it reconnects (mechanism read, not run). The migration predates the production
release; whether any server ever ran that window is not known. Not a current defect, a pattern the linter now catches.

### F-027 The CI deploy applies migrations to an empty database; two migrations fail as soon as a table has a row — E3 (executed) + E2 (workflow read)
`.github/workflows/ci.yml` runs `prisma migrate deploy` on a fresh database and then seeds. On PostgreSQL 16.15 with one
coherent row in every table, `20260711223205_ingress_secret_encrypted` (`ADD COLUMN "ingressSecretEncrypted" … NOT NULL`
without default) and `20260713021806_extend_payments_and_api_keys` (`ADD COLUMN "ownerId" … NOT NULL` on
`pending_payments`) fail with "contains null values"; from an empty database all 44 apply. Both predate the release.
The point is the method, not the two files: no step in the repository ever runs a migration against a table that has a
row, and the Panel's own unique-index migration (`20261010`) needs a hand-written duplicate check for the same reason.
The linter calls both files an M3 error, and generates the read-only pre-flight query that would have shown the problem.

### F-028 `20261010120000_unique_account_and_member` is additive in name and narrowing in effect, and the owner's duplicate check is exactly right — E3
The header says "Additive: two unique indexes, nothing dropped or renamed". True for drops and renames; the two unique
indexes are still the narrowing kind (M3): they fail on duplicates and make older code that writes a duplicate fail.
The file says so and ships `scripts/check-unique-duplicates.sql`. The generated pre-flight queries (IDEA-015) return the
same duplicate groups as that script on 25 random datasets, including NULLs (the script's `discordId IS NOT NULL` is
correct: PostgreSQL does not compare NULLs in a unique index). Positive finding: the hand-made check was sound; the
tool makes it automatic for the next file. Build locks: both indexes are built without CONCURRENTLY under a lock that
blocks writes to `account` and `members` (small tables, information level).

### F-029 The dashboard has no state for a license that has ended or is about to, and prints the end without a time zone — E2 (code read) + E3 (the ingress boundary executed)
`Panel/apps/web/app/dashboard/page.tsx:39` prints `formatRelative(license.expiresAt)` after the label "Expires";
`app/dashboard/server/page.tsx:33` prints `formatDate` (`lib/format.ts`: date-fns `format(…, "MMM d, yyyy HH:mm")`, which uses the
viewer's zone and prints no zone). A search of `app/`, `components/` and `lib/` for "expired" and "expiring" finds nothing about
licenses (only the redeem code and the screenshot age). So a license that ended two days ago reads "Expires | 2 days ago" (the
string date-fns builds for a past date with `addSuffix`; date-fns is not installed here, so this one string was not run) with
no colour, no banner and no hint that protection stopped. What the end does is known and was run: the ingress refuses a license
whose end is strictly in the past (`license-check.ts`, executed through `tools/load-panel-module.mjs` at the boundary and on 300
random offsets in IDEA-016's `consistency.test.mjs`), the resource closes its gate and players are dropped (AGENTS.md), and the bot
only drops the customer role at its next sync. AGENTS.md records the owner's decision that trial licenses simply end and server
owners are responsible; this finding does not question that, only that nothing tells them. The trial campaign ends every trial
at one instant, 2026-10-31T23:59:59+01:00. Two facts that decide what a notice may say, both read and pinned by test: redeeming a
code **creates a second license** (`redeem.ts` has `license.create` and no update), and `serverIp` is unique with a one-change-a-week
limit for owners (clearing counts), so "redeem a new code" is not a renewal; only staff extend (`admin.ts`). The first draft of the
copy said "redeem a new code"; the test now pins its absence. The places that decide "expired" differ at the exact millisecond of
the end (ingress: `expiresAt < now` is expired; customer role, license list, metrics: `expiresAt > now` is active), which is
harmless at one millisecond and pinned so that nobody copies the wrong one. IDEA-016 holds the module, a demo and a bot-side proposal.

### F-030 Three different Discord invite links in the repository — E2
`Panel/apps/web/lib/site-links.ts:1` has `https://discord.gg/wails` (landing page, footer, docs, closed-shop page),
`components/checkout-dialog.tsx:25` defaults to `https://discord.gg/6bCaNecCZQ` (overridable with `NEXT_PUBLIC_DISCORD_URL`), and
`docs/adaptive-ban-card.md` names `https://discord.gg/wailsac`. Which of them is current cannot be told from here (no network,
and an invite can be a vanity name or a code); a link in a message about a license that just ended is the one place a dead
invite does damage. IDEA-016's notices take the link as a parameter and print none when it is absent; the owner has to name the
one source.

### F-031 `coupons.validLatestVersions` is NOT NULL in the database; the list columns Prisma wrote itself are nullable — E3 (catalog diff) + E2 (migrations read)
`20260726090000_server_history_controls` adds `"validLatestVersions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`; the init
migration, written by Prisma, has `"permissions" TEXT[] DEFAULT ARRAY[]::TEXT[]` (nullable) and every other scalar list in the schema
follows that shape. The comparison of `schema.prisma` with the migrated database reports this one column as a nullability
difference (a warning, because what Prisma's diff makes of a stricter list column is not known here: not run). Harmless for the
code as long as no row is written with NULL; the difference is that a developer who runs `prisma migrate dev` may get a
migration they did not ask for. Also reported, harmless: the enum `IdentifierType` lists its values in another order in the
schema than the database has them (`ALTER TYPE … ADD VALUE` appends).

### F-032 The privacy policy does not name four hosts the browser may contact, nor the Steam API that receives a player's Steam ID — E2 (code and text read; IDEA-018's checks executed on the real files)
The Content-Security-Policy (`apps/web/lib/content-security-policy.ts`) lets a logged-in visitor's browser contact
`docs.fivem.net` (`img-src`; the Models page hotlinks vehicle, ped and weapon pictures, `lib/gta-models.ts`) and, for the Globe
page, `basemaps.cartocdn.com`, `tiles.basemaps.cartocdn.com` and `gibs.earthdata.nasa.gov` (`connect-src`; style, tiles and
imagery). Section 2 of `/privacy` names one third party the browser talks to (Discord's image servers, for profile pictures) and
section 7 lists recipients; none of the four appears in either. These requests carry the visitor's address like any other.
On the server side, `ingress-api/src/handlers.ts:977` (`handleCheckSteamBan`) sends a joining player's Steam ID64 to
`api.steampowered.com` when a server has the Steam-ban check on and a key is configured (the code comment says the call is made
there so the key does not ship in every customer's resource); section 7 names Discord, Google, NVIDIA and ipinfo.app as
recipients and not Steam (section 5 lists Steam only as one of the identifiers received). **As deployed today that call is not
made**: the compose file never passes `STEAM_API_KEY` to the ingress container (F-037), so the handler returns "not banned"
before it reaches Steam; the sentence would be needed once the key is passed. AGENTS.md records the hosts and an
unchecked CARTO licence question; it does not record that `/privacy` is silent about them, and it says the VPN lookup is in the
text, which it is. Not a legal opinion: which of these a policy must name is for the owner (and a lawyer) to say; the finding is
the factual difference between what the code contacts and what the page lists. IDEA-018's ledger closes it by itself once a
sentence in section 2 or 7 names each host (the checks read the text).

### F-033 Discord access, refresh and id tokens are stored and used, and the policy's list of stored profile fields has none of them — E2
`Account` (`schema.prisma:63`) has `accessToken`, `refreshToken`, `idToken` and `scope`; `auth.ts` does not set the sign-in
library's `encryptOAuthTokens`, and three files read them (`lib/discord-guild-join.ts` renews the token and adds the user to the
Wails Discord, `lib/session-avatar.ts` and `lib/discord.ts` look up the avatar). Section 3 of `/privacy` lists "Discord account
link, username, display name, email address and avatar URL" and that sign-in asks for permission to add the user to the Discord
server; it does not say that the tokens that permission produces are kept. Whether the tokens are stored in plain text in
the database cannot be told from the code alone (the library's default is plain), only that the application does not turn
encryption on.

### F-034 "We have no passwords" — the schema and `auth.ts` still handle password hashes — E2
`Account.password` exists, `auth.ts` configures `emailAndPassword.password.hash/verify` with a comment saying the hooks let
two-factor verification check "passwords stored before the Discord-only switch", and `User.legacyKeyLookupHash` holds a lookup
hash for anonymous and imported account keys. New sign-ins cannot create a password (e-mail sign-in is off), so the sentence is
true for them; for older accounts it depends on whether such rows exist, which only a look at the database can show (not done,
and not to be done here). The ledger flags the sentence as a gap for as long as the code path exists and the sentence says it
does not.

### F-035 The map position is shown for 15 minutes and stored for up to 24 hours (longer while joins continue); the VPN answer is cached for 6 hours — E2, lifetimes E3 since IDEA-022
Section 5 says the country and blurred position are kept "while the player is online and for 15 minutes after joining". The Globe
page reads only players who are online or joined in the last 15 minutes (`GLOBE_RECENT_JOIN_WINDOW_MS`), but
`ingress-api/src/globe-store.ts` sets a 24-hour expiry on the whole Redis hash each time any player of that server is recorded
(`GEO_HASH_TTL_SECONDS`), and the entries of players who left are removed earlier only when somebody opens the Globe page
(`pruneStaleGeo`, `routes/globe.ts`). So a record can outlive the displayed window by up to a day. The record is `{ c, la, lo, t }`
(country, blurred latitude and longitude, time; confirmed from the type and the single write), no address. The VPN answer is cached
for 6 hours under a SHA-256 digest of the address (`vpnCacheKey`), which makes "checked every time a player joins" more cautious
than the code; the digest is not mentioned. Redis only, nothing in PostgreSQL.
**Executed (IDEA-022, real redis-server 7.0.15, the Panel's own `globe-store.ts`):** the 24-hour lifetime is renewed by every write to
the hash, so it is "up to a day after the *last* join on that server", not "up to a day": a player who left stays in the hash for as long as
anyone keeps joining and nobody opens the Globe page (23 hours of waiting simulated by shortening the lifetime to the hour left; the earlier
player's field was still there with its original time). The cache key is `globe:vpn:` plus the first 32 hex characters of SHA-256 of the
address: no readable address, but the address can be recovered from it by enumeration (65,536 candidates tried in well under a second; measured
~725,000 SHA-256 per second on one core in Node, so the whole IPv4 space is about an hour and a half of one core by extrapolation, not measured).
"Redis never holds a readable IP" (comment in `globe-store.ts`) is true; "no IP" is not the same thing. Also executed: with the production Redis'
default snapshot rules (F-043) all of this reaches the disk of the Redis host.

### F-036 What stays after a ban is lifted, an account is deleted, or the old panel tickets and chat were switched off — E2
Lifting a ban (console command or panel) deletes its evidence first and marks the row revoked; nothing deletes the `Ban` row or its
`BanIdentifier`/`BanIdentifierAlias` rows (identifiers including IP and hardware ids) before the license itself goes. Deleting a
user cascades their sessions, accounts, two-factor secret, API keys, tickets and chat messages, but `Member.displayName` and
`Member.discordId` stay (the `userId` link is set to null), `RedemptionKey.discordId` stays on the row, and `TicketTranscript`
holds author names and message texts as plain copies with no link to the account. The panel tickets and chat were removed in
October (AGENTS.md, rule 4: the tables stay); no code reads, writes or deletes `Ticket`, `TicketMessage`, `TicketTranscript` or
`ChatMessage` any more, so whatever rows they hold are kept without end. Section 8 says ban records are kept "as long as the ban
exists", account data "until the account is deleted" and names the audit log as the exception; it mentions none of the above.
Whether the old tables hold rows in production was not looked at.

### F-037 `STEAM_API_KEY` is documented for ingress-api and never passed to its container, so the Steam ban check cannot work in production — E3 (the committed compose file resolved by `docker compose config`) + E2 (example and code read)
`Panel/.env.production.example:97` says: "AntiSteamBan (server.lua). Steam Web API key for GetPlayerBans, used by ingress-api's
checkSteamBan handler. Missing/empty fails open to 'not banned' - never an outage." `ingress-api/src/handlers.ts:56` reads
`process.env.STEAM_API_KEY ?? ""` and `:973` returns `{ vacBanned: false }` when it is empty. `docker-compose.prod.yml` lists
twelve variables for the `ingress-api` service and `STEAM_API_KEY` is not one of them; the file has no `env_file:` and
`deploy-remote.sh` runs `docker compose --env-file .env.production -f …`, which only feeds `${…}` substitution inside the compose
file. So whatever the operator writes after `STEAM_API_KEY=` in `.env.production`, the container never sees it, the handler
always answers "not banned", and a server with `AntiSteamBan` switched on gets no Steam ban check at all (the failure is silent
by design: fail-open). What this does not show: the running container's environment was not inspected (no access, and none
sought), and a different compose file on the host could differ from the committed one. Also a privacy side effect, in F-032:
as long as the key is not passed, no Steam ID leaves the system. The fix is one line under `ingress-api: environment:`
(`STEAM_API_KEY: ${STEAM_API_KEY:-}`); it is a compose change and a deploy (rule 4), so it is not proposed as a patch here.
IDEA-019 reports it as the one **error** of its run, and its `test/docker.test.mjs` re-checks the mechanism with Docker's own reader: `docker compose config`
(no daemon needed, run with an empty environment and made-up values for every substituted variable, including `STEAM_API_KEY=SYN_STEAM_API_KEY`) resolves
the `ingress-api` service without `STEAM_API_KEY`, and no value of any service contains the made-up key. The same test shows that IDEA-019's compose
reader agrees with Docker on all eight services (environment keys, build argument keys and 51 values).

### F-038 Smaller disagreements between the code, the compose file and the example — E2
Found by IDEA-019's rules E1–E5; none stops anything, each is a place where an operator or a later change can be misled.
`DEVLOG_PRIVATE_KEY` is substituted by the compose file (`:219`, the key that decrypts staff-only developer logs) and appears in
no example, `PRODUCTION.md` or README: nobody setting up a second instance is told about it, and unset it becomes an empty
string and the feature is off. `WEB_URL` is read by `server/src/lib/discord-webhooks.ts:83` (links in Discord embeds) with the
default `https://wailsac.eu`; the compose file passes `WEB_ORIGIN: ${WEB_URL},…` and not `WEB_URL`, so a deployment on another
domain gets embeds that link to `wailsac.eu`. `PANEL_API_URL: ${API_URL}` is passed without a default while the code falls back
with `??`: if `API_URL` were left empty the empty string beats the fallback (harmless today because `BETTER_AUTH_URL` needs the
same value). `INGRESS_URL` is listed in the example and used by nothing (the compose file hard-codes `http://ingress-api:3002`).
`TURN_REALM` is passed to `server`, which never names it (coturn uses it). `EVIDENCE_PENDING_MAX_BYTES`, `GEOIP_DB_DIR`,
`GOOGLE_DRIVE_ROOT_FOLDER`, `DISCORD_CUSTOMER_ROLE_ID`, `NEXT_PUBLIC_DISCORD_URL` and `NEXT_PUBLIC_SITE_URL` can only have their
code defaults in production because nothing passes them (info).

### F-039 `deploy-remote.sh` with a `SERVICES` value of only whitespace builds and recreates every service of the compose project — E3 (the committed script executed in a sandbox) + E1 (what Compose does with no service name)
`SERVICES` is meant to be a list of `ingress-api`, `server` and `web`. The script tests it with `[ -n "${SERVICES:-}" ]`, so `" "`, a tab or a
newline counts as "a partial deploy"; the loop that checks every name then has nothing to check; and `$DC build $APP_SERVICES` and
`$DC up -d --no-deps --force-recreate $APP_SERVICES` expand to **no service names at all**. IDEA-020 ran the committed script with stand-in
`docker` and `curl` commands: for `SERVICES=" "` the calls are `build migrate`, `run --rm --no-deps migrate`, `build`,
`up -d --no-deps --force-recreate` and `ps`, no maintenance page, and `current` is not moved (it is a "partial deploy"). By Docker
Compose's documentation `up` without service names acts on all services of the project, which here are postgres, redis, ingress-api, server, web,
coturn and the two one-shot services — a database restart and a dropped ingress, which AGENTS.md rule 4 treats as a fleet intervention. That
last step is documentation, not something this sandbox could run (no daemon). How likely: `deploy.bat` writes `SERVICES=%*`; an empty
argument list gives an empty value (a full deploy, as intended) and a quoted space gives `" "` with the quotes (refused as an unknown
service; reasoned from the batch syntax, the batch file was not run here). The value reaches the script only if someone runs it by hand or changes the batch file. Fix, one line after the name loop:
`[ -n "$(echo $APP_SERVICES)" ] || fail "SERVICES names no service"` (word splitting drops the whitespace). Not applied (production
file, rule 4). A test in `idea_020_deploy-harness/test/edge.test.mjs` pins today's behaviour as KNOWN GAP and will fail, on purpose, when it is fixed. A proposed patch for
F-039 and F-040 is `patches/0002-…patch` (`git apply --check` passes; with it exactly the three KNOWN GAP tests fail and the PROPOSED tests pass); not applied.

### F-040 The "backup is empty" guard of `deploy-remote.sh` cannot fire — E3 (gzip measured, script executed in a sandbox)
`docker exec … pg_dump … | gzip > "$BACKUP"` is followed by `[ -s "$BACKUP" ] || fail "backup $BACKUP is empty"`. `printf '' | gzip | wc -c` is
**20**: gzip turns "nothing" into a 20-byte file, so the test is true for every outcome in which the pipeline itself succeeded. A failing
`pg_dump` is caught by `set -o pipefail` (a test shows the deploy stops before the first Compose call); the guard was meant for the case
where `pg_dump` exits 0 and prints nothing. IDEA-020's stand-in `docker exec` does exactly that: the deploy goes on and prints
`backup: … (4.0K)` (`du` rounds a 20-byte file up to one block). Whether that case can happen with the real client is not known, so this is a
dead guard rather than a demonstrated risk. A check that works: `gzip -t "$BACKUP"` plus a minimum size, or `zcat "$BACKUP" | head -c 1 | wc -c`
greater than zero (a real dump always starts with a comment header). Not applied (production file).

### F-041 `prune-releases.sh` and `prune-docker-images.sh` treat an unknown option as "not a dry run"; `prune-releases.sh` also carries on when docker cannot answer — E3 (both scripts executed in a sandbox with a stand-in `docker`)
Both daily clean-up scripts take `[--dry-run]` and test it with `[[ ${1:-} == "--dry-run" ]]`. Anything else in that place — `--dryrun`, `-n`,
`--dry`, `-h`, `dry-run`, or `--dry-run` as the second argument — is not rejected: the script runs for real. In the sandbox `prune-releases.sh --dryrun`
removed three of six release directories, and `prune-docker-images.sh -n` cleared the build cache and removed three image tags. The usage line
is the only help there is. A person trying to see what the script would do is exactly who types a flag from memory. Fix: refuse anything but no
argument or `--dry-run` (`exit 2` with the usage line).
The second difference is between the siblings. When `docker ps` fails (a docker restart at the minute the timer fires), `prune-docker-images.sh`
stops before removing any tag, because `running_images=$(… | sort -u)` fails under `set -e` and `pipefail`. `prune-releases.sh` reads its
running containers inside `done < <(docker ps -q | xargs -r docker inspect …)`, a process substitution whose failure `set -e` does not see:
the list of protected releases silently shrinks to `current`, and in the sandbox a release that a container runs from (and that
`docker compose` re-reads its configuration from) was removed. Likelihood is small (docker unavailable at that moment, and a running service
outside `current` plus the two newest releases); the effect is that the running container keeps running but `up`/`restart`/`logs` for it fail until
a redeploy. Fix: collect the list first and stop if it fails. Third, `KEEP_OLD=-1` and `KEEP_OLD=2.5` keep no backup release (the second prints an
arithmetic error and goes on); a word aborts with "unbound variable", which is safe. None applied: `Panel/scripts` is installed on the host as is (rule 4).
Tests in `idea_021_ops-scripts/test/{releases,images}.test.mjs` pin today's behaviour as KNOWN GAP and fail, on purpose, when a script is fixed. A proposed patch is
`patches/0003-…patch` (`git apply --check` passes; with it exactly the four KNOWN GAP tests fail and the PROPOSED tests pass); not applied.

### F-042 `drive-backup.sh`: a failure is silent without `DISCORD_WEBHOOK_SERVER`, and `KEEP=0` trashes the dump it just uploaded — E3 (sandbox with stand-ins for docker, Google Drive and the webhook)
The script's own header says "a backup that fails silently is worse than none"; its only alarm is the Discord post, which `notify_failure` skips
without a webhook value, so a run that fails in a host whose env file has no `DISCORD_WEBHOOK_SERVER` (or after a typo in the name) is visible only
as a failed systemd unit. The sandbox shows the exit code is non-zero and no request goes out. `KEEP=0` (an environment override, not the timer's
default of 14) selects `.files[0:]`, which includes the new dump, so after a successful upload every dump is moved to the Drive trash. What
holds, checked with made-up credentials: every failure path (dump, restore check, token, upload session, upload, size mismatch, listing,
trashing) sends exactly one alarm, no secret and no access token appears in the alarm or in the output, the working directory is always removed,
nothing is sent to Google before the dump has been checked with `pg_restore --list`, and nothing is trashed after a failed upload. The ordering of "newest"
is Drive's (`orderBy=createdTime desc`); the script does not sort, which is fine as long as the API honours the parameter.

### F-043 The production Redis snapshots to disk with its built-in defaults, so "held for seconds only" data, session keys and caller IPs reach `dump.rdb` — E3 (the compose command line executed on a real redis-server 7.0.15) + E1 (the `redis:7-alpine` image version was not run)
`docker-compose.prod.yml` starts `redis-server --requirepass …` with `./.docker-data/redis:/data` mounted and no `save`, `appendonly` or config
file. Started with exactly that command line, a real Redis reports `save = 3600 1 300 100 60 10000` and `appendonly = no`: snapshot rules are
active (IDEA-022 `persistence.test.mjs`). The image tag is `redis:7-alpine`, which is not the version tested here; the default snapshot rules are
the same in every 7.x I know of, but that is E1. What sits in Redis: the pending-session record with the **caller IP in clear and, for a protocol-5
session, the control-plane session keys** (≤ 120 s), the live player snapshot (names, positions, health), up to two minutes of screenshot JPEG per
server, the Globe records (F-035) and their VPN verdicts. A test writes a pending session through the Panel's own code, issues `SAVE`, restarts a
second server on the same directory and finds the record again with the IP and its remaining lifetime. Consequences: (1) `/privacy` says the live
values "are held for seconds only and are not stored in the database"; they are not in PostgreSQL, but a snapshot copy lives on the host's disk
until the next snapshot replaces it (an hour at the latest while anything changes, the file stays when the server is idle), and the deploy keeps
`.docker-data/redis` across releases on purpose; (2) after a Redis restart a pending session token that was in the last snapshot is valid again for the rest of its life;
(3) anyone who can read `.docker-data/redis/dump.rdb` (host root, a backup of the data directory) reads session keys of sessions that may still be
live. For contrast, the earlier step is sealed: the key-exchange record (IP and master key) is AES-GCM encrypted at rest under a key derived from the
signing key (`exchange.test.mjs` finds neither in the stored value), while the pending-session record that follows holds the keys *derived* from that
master key, and the IP, in clear. This is probably intended for continuity; it is not what the privacy text says. Proposal, not applied (`dist/Panel`, compose are production
deploy files): `--save ""` and `--appendonly no` on the Redis command, or one sentence in `/privacy`. Which of the two is the owner's decision; as far as I can tell
nothing in the Panel needs the data to survive a Redis restart (all lifetimes are short; `ingress:socket-owner:{id}:generation` is the one key
without a lifetime, and losing it only restarts the counter at 1, the owner value also carries a random token).

### F-044 `socket-ownership.ts` and `session-token.ts` cannot run on Redis Cluster: the scripts mix keys of different hash slots — E3 (a cluster-enabled redis-server answers CROSSSLOT)
`downstream-delivery.ts` builds the owner keys with a `{licenseId}` hash tag so that lease and generation share a slot, which reads like a
cluster-compatibility intention. `ingressSocketBootKey` (`ingress:socket-boot:<id>`) has no tag, and the acquire script takes all three keys.
A single node started with `--cluster-enabled yes` and all 16,384 slots refuses `acquireSocketOwnership` with `CROSSSLOT` (CLUSTER KEYSLOT shows the
lease and generation in one slot and the boot key in another; a control script over two `{x}` keys runs). `issuePendingSessionToken` fails the same way
(pending and index key differ, and the script also deletes a key it was not given in `KEYS`). Production runs one Redis container, so nothing is
broken today; the finding is that the hash tags suggest a property the code does not have, and a move to a managed or clustered Redis would
fail at the first `/auth` and the first ingress socket. The fix is small (tag the boot key `{id}`, tag the pending and index keys with the license)
and changes live key names, so it needs a deploy plan; not proposed as a patch here.

### F-045 AGENTS.md says the session token is deleted on every WebSocket connect attempt; the code leaves it when the caller's license does not match — E3 (Lua script executed on a real Redis) + E2 (`ws.ts` read)
AGENTS.md (Ingress-Auth step 2 and "Session-Token ist single-use"): the Redis entry is deleted "sofort beim WS-Connect-Versuch (egal ob er am Ende
erfolgreich ist)". `ws.ts` first resolves the license from the caller IP and then calls `redeemSessionToken` with that license id; the script returns
`license_mismatch` **without** deleting the record when `decoded.licenseId` differs, and the code comment says why ("A stolen token presented from another
host can neither consume the victim's token nor blacklist the victim"). Executed: a token tried by two other licenses stays redeemable by its own
license, afterwards a different license sees `license_mismatch`, not `replayed`; 50 parallel redemptions of one token give exactly one `redeemed`.
The token is also left alone when no license matches the caller's IP (the upgrade is refused before redemption). So the behaviour is better than the sentence (a stolen token cannot burn the real one), and the sentence is stale. A documentation fix, nothing to change in code.

## Reported, not verified (E1) — check before acting

- **Rate limiting gaps** (agent): checkout, players search (unanchored `ILIKE`), Discord lookup
  (outbound call without timeout), evidence download (buffered), WebRTC signalling (each mints a
  TURN credential), console execute, WebSocket upgrades, `/internal`.
- **Cross-tenant ban lookups** (agent): live-player stats query reads bans without a license filter;
  `/v1/player/:identifier` is cross-license by design (comment in code, E2) and returns
  `detectionType` and `bannedAt` including revoked bans.
- **Owner-only gating inconsistency** (agent): a platform admin who is also a CONFIGURATION member
  can edit webhooks/allowed countries/DevMode without a temporary access window.
- **Raw Prisma ban in `ban:created`** (agent): ingress publishes the raw record; the hub only nulls `reason`.
- **Prisma indexes** — checked, see F-021 to F-024. What stays unverified: `License(isBanned, expiresAt)` (a
  small table, listed in the report) and trigram needs for `contains`/`insensitive` searches (five sites on large
  tables, rule I3 in the report; nothing recognises a trigram index, so none was looked for).
- **Large lists** (agent): bans and admin tables load everything, logs cap at 200 without a cursor,
  players default 500/max 2000, history search is not debounced.
- **Accessibility, remaining** (agent): colour-only severity in the console, two `h1` on server pages.
  The icon-only buttons, clickable rows and unlabeled `<Label>`s of the same item are confirmed and
  located by the scanner (F-020).
- **Resource messages without an action** (agent): `Server tamper detected: <reason>` has no
  guidance; integrity mismatch and update failures are `logDev` only; `Fatal resource error E2/E4/E5`
  (interlock) causes a txAdmin restart loop and is undocumented; the 50-odd player kick texts say only
  "please reconnect".
- **Test infrastructure** (agent): the stale hand-copied `ingress.js` extract in
  `test-wails-security.mjs` that says `AUTH_PROTOCOL_VERSION = 4`; two real-Lua checks skip silently
  without the bench-built Lua; the Discord bot's `node --test` suite is in no workflow.
- **TODO.md items that are tooling, not detections** (agent): release-checklist script, uptime
  alerting, split of `client.lua`/`server.lua` with a build step, Discord status embed.

## Not touched on purpose

- Detection logic: AGENTS.md rule 2 requires an explicit double confirmation by the owner, and the
  scratch exception covers only `test/test_detections/`. No detection was written. See
  `STATUS.md` for the text that asks for that confirmation.
