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
- **Prisma indexes** (agent): `Ban.bannedAt` alone, `PlayerIdentifier/BanIdentifier/BanIdentifierAlias`
  `value`-only lookups (`@@index([type, value])` cannot serve them; AGENTS.md already records
  `@@index([value])` as a deliberately deferred change that needs a deploy slot), `DevLogBatch.createdAt`,
  `License(isBanned, expiresAt)`, trigram needs for `contains`/`insensitive` searches. A schema drift:
  the partial unique index on open `PlayerSession` exists only in a migration (agent).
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
