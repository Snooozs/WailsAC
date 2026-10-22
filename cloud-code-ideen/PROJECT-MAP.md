# PROJECT-MAP — Wails ecosystem as found on 2026-10-22

Sources: own reading of `AGENTS.md`, `docs/customer-setup.md`, Prisma schema, selected route and
handler files, plus four read-only exploration reports (panel UX, backend authorization, onboarding
and messages, cross-file contracts). Items marked **(agent)** come from an exploration report and
were not re-read by me; line numbers in those reports proved unreliable (see `FINDINGS.md`
"Method note"), so use them as pointers only.

## 1. Components

| Component | Location | Stack | Notes |
|---|---|---|---|
| FiveM resource (client) | `Wails/stuff/client/client.lua` | Lua 5.4 (Luraph in production) | detections, native invoker, secure transport glue; 200-locals limit |
| FiveM resource (server) | `Wails/stuff/server/server.lua` (~22k lines), `ingress.js` (~4.3k lines) | Lua + Node (js-confuser) | auth, heartbeat, ban pipeline, live state, control-plane crypto |
| Shared instrumentation | `Wails/stuff/shared/shared.{lua,js}` | Lua/JS | copied into customers' other resources by the installer |
| Client loader | `Wails/stuff/clientloader/clientloader.lua` | Lua | optional beta loader |
| NUI page | `Wails/web/ui.{html,js}` | JS | multistream capture, secure-transport (WebCrypto), evidence, screenshots |
| Panel web | `Panel/apps/web` | Next.js 16 (App Router), React 19, Tailwind v4, shadcn on Base UI, TanStack Query | dark theme only |
| Panel API | `Panel/apps/server/src` | Express 5, better-auth, Prisma, Redis | ~45 route files, WebSocket realtime hub |
| Ingress API | `Panel/apps/ingress-api/src` | Express 5 + `ws`, Prisma, Redis | `/auth/challenge`, `/auth`, WS for FXServers, evidence store (local or Drive) |
| Shared packages | `Panel/packages/{types,crypto,database}` | TS, Prisma 7 (PostgreSQL) | `@wails/types` is imported by all three apps |
| Discord bot | `discord-bot/` | discord.js | tickets, verification, AI support, customer role sync |
| Test chain | `scripts/test-*.mjs` (75 files, ~55k lines), `package.json` `test:security` (one `&&` string of 72) | Node, fengari, real Lua optional | plus Panel vitest (26 + 39 + 25 files) and 5 Playwright specs |
| Bench tooling | `scripts/bench*`, `scripts/luraph-bench` | builds real Lua 5.4 | needs curl/make/cc and network |
| CI | `.github/workflows/ci.yml` (4 jobs); `.gitea/workflows/ci.yml` (older, probably dead) | | lint is never run in CI (agent) |

## 2. Data model (Prisma, 783 lines)

Models: `User, Session, Account, Verification, TwoFactor, License, TemporaryServerAccess,
RedemptionKey, ServerInfo, ServerMetrics, GlobalStats, AuditEvent, Member, Player,
PlayerIdentifier, PlayerSession, Ban, BanIdentifier, BanIdentifierAlias, ServerLog, DevLogBatch,
Ticket*, ChatMessage, APIKey, Version, VersionBundle, Coupon, PendingPayment, EventRoute*`.

Facts relevant to the experiments (read from `schema.prisma`):

- `Ban`: `detectionType`, `reason`, `bannedAt`, `expiresAt`, `revokedAt`, `revokedBy`,
  `evidenceUrl`; indexes `(licenseId, playerId, bannedAt)`, `(licenseId, revokedAt)`, `(expiresAt)`.
- `ServerLog`: `severity`, `category`, `message`, `playerName` (string, no player FK); indexes
  `(licenseId, createdAt)`, `(licenseId, severity)`.
- `AuditEvent`: append-only, no FKs, `metadata Json`; indexes on `(licenseId, createdAt)`,
  `(actorId, createdAt)`, `(source, action, createdAt)`, `(createdAt)`.
- `Player`/`PlayerIdentifier`/`PlayerSession`: durable history with first/last seen and drop reason.

## 3. Panel pages (agent, one line each; verified items marked ✔)

Customer: dashboard home, server list, server overview, **players** (live cards/list, history
search), **bans** (active only, client-side search), **logs** (severity tabs, 200 newest),
**lookup**, **configuration** (1706 lines, 7 tabs, option search, dirty banner), bypass, admins,
console, map (3D), globe, multistream, account (2FA), download, models, redeem, shop (closed), tos.
Admin: overview + system metrics, users, servers/licenses, per-server tabs (overview, logs,
activity = AuditEvent list, devlogs), versions, coupons, redemption keys.
Dead or stubbed: `api-keys` ("Coming soon"), `components/command-palette.tsx` ✔ (no importer),
`devlogs`/`licenses`/`redemption-keys` redirect stubs, unused fetchers `useDevLogs`,
`useServerHealthOverview`, `usePlayer`, `useCreateBan` (agent).

Design language ✔ (read from `app/globals.css`): Geist/Geist Mono, red primary `oklch(0.604 0.213 29)`,
near-black background `oklch(0.114 0.009 354)`, card `oklch(0.145 0.013 9)`, radius `0.625rem`.
Prototypes in this workspace copy these tokens into `tools/wails-theme.css`.

## 4. Backend authorization model (agent, with ✔ for what I re-read)

- Global order in `apps/server/src/index.ts`: security headers, CORS, canonical path, better-auth,
  raw Heleket webhook, `express.json`, trusted-origin (CSRF) check, Discord audit middleware,
  `requireAuth`, routers, `/v1` API-key auth, `/internal` shared secret.
- License scoping helpers in `lib/license-access.ts`: owner/any member (`getOwnedLicense`),
  per-permission (`getLicenseForPermission`), owner-or-platform-admin (`getLicenseForOwnerOrPlatformAdmin`).
  Load-then-check with uniform 404 is the pattern ✔ (`bans.ts` DELETE).
- Ban/log reason redaction: `serializeBan(ban, canSeeReason)`, `serializeLog`, per-recipient
  redaction in the WebSocket hub (agent).
- Rate limiting exists for better-auth, `/v1` keys, version download, auth on ingress (Redis,
  30/min/IP) and per-message-class WebSocket budgets (agent).

## 5. Wire contracts that span files (see IDEA-003 for an executable check)

Protocol version 5; downstream push types; secure message kinds (`KIND_LIMITS`, handlers,
`RATE_LIMITS`); runtime setting keys (four places); identifier limit 64; policy key limit 1024;
nine release files; bundle size chain; `*_MIN_VERSION` gates. All but the downstream type lists
agree today ✔ (IDEA-003 run on 2026-10-22).

## 6. Operations

Production: Apache in front of Docker containers (`wailsac.eu` → web :3001, `api.` → server :3000,
`ingress.` → :3002), deploy script `dist/Panel/deploy-remote.sh`, maintenance page during web/server
swaps, daily Drive backup timer. `ingress-api` is replaced with `--force-recreate`; an ingress outage
over 2 minutes drops every customer player (AGENTS.md rule 4). **Nothing in this workspace touches
production.**

## 7. Installation path for a customer (docs, ✔ read)

Redeem license → pin the public IP (no port) on the license → copy folder `Wails` → add three
permission lines above `ensure Wails` → restart the whole FXServer. Required: OneSync on, artifact
≥ 14317 (`fxmanifest.lua` declares both as dependencies ✔).

## 8. Existing self-diagnostics (agent + ✔)

- Resource prints missing permissions and the detected IP at boot, once (`server.lua`).
- `wails` console command: help, version, bypass, ban, unban, install, uninstall; no `status`/`doctor`.
- Panel health card (`/licenses/:id/health`) is **admin-only**; customers see only Online/Offline.
- Support notices in the Panel console (`Protection gate`, `Join refused`, `Bootstrap timeout`, …),
  throttled to one per category per 5 minutes.
- Discord bot knowledge base (`support-knowledge.js`) — see FINDINGS F-020 for gaps.
