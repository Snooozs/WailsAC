# Route guard matrix

Generated from 104 route registrations in 23 files by `ideas/idea_007_route-matrix`. Do not edit by hand; regenerate.
Parsed with the TypeScript compiler 6.0.2.

Reading guide: **class** is the strongest access evidence found; `via` in the chain says where a middleware comes from: `global` (registered before the mount), `fall-through` (carried by an earlier mount that every later router also passes), `mount`, `router`, `route`.

## Routes by class

| class | routes |
|---|---|
| admin | 36 |
| license:PLAYERS_LOOKUP | 14 |
| license:MANAGE_BANS | 8 |
| api-key | 7 |
| license:owner+admin-aware | 6 |
| user-scoped | 6 |
| license:CONFIGURATION+admin-aware | 5 |
| license:member | 3 |
| public | 3 |
| entitlement | 2 |
| license:CONFIGURATION | 2 |
| license:owner | 2 |
| scoped-list | 2 |
| session-only | 2 |
| shared-secret | 2 |
| license:MANAGE_BANS\|PLAYERS_LOOKUP | 1 |
| license:member+admin-aware | 1 |
| license:member+admin-gate | 1 |
| license:VIEW_LOGS | 1 |

## Findings

### Violations (0)

None.

### Warnings (1)

| rule | route | where | message |
|---|---|---|---|
| R2 | `POST /api/admin/versions/bundle` | routes/admin.ts:738 | same method and path were already registered at line 729; this handler only runs if that one calls next() |

### Blind spots (0)

None.

### Notes (23)

- **R6** (3): `POST /api/payments/webhook/heleket`, `POST /v1/auth/verify`, `POST /internal/trial-keys`
- **R5** (20): `GET /api/licenses`, `GET /api/licenses/server-info`, `GET /api/licenses/:id/health`, `GET /api/licenses/:id/live-players/:serverId/stats`, `GET /api/licenses/:id/bans`, `GET /api/licenses/:id/members`, …

## Matrix

### index.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `ALL /api/auth/*splat` | 57 | public |  |  | n/a |  |
| `POST /api/payments/webhook/heleket` | 61 | public | express.raw@route |  | signature:verifyHeleketSignature | unaudited-mutation |
| `GET /healthz` | 102 | public |  |  | n/a |  |

### routes/stats.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/stats/global` | 50 | session-only | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global |  | n/a |  |

### routes/licenses.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/licenses` | 57 | scoped-list | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | scope:getAccessibleLicenseWhere; admin-check:isAdmin (branch) | n/a | uncapped-list |
| `GET /api/licenses/server-info` | 79 | scoped-list | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | scope:getAccessibleLicenseWhere | n/a | uncapped-list |
| `GET /api/licenses/:id` | 88 | license:member+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | member:getOwnedLicense; admin-check:isAdmin (branch) | n/a |  |
| `GET /api/licenses/:id/info` | 98 | license:member | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | member:getOwnedLicense | n/a |  |
| `GET /api/licenses/:id/health` | 110 | license:member+admin-gate | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | member:getOwnedLicense; admin-check:isAdmin gate | n/a | uncapped-list |
| `GET /api/licenses/:id/metrics` | 141 | license:member | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | member:getOwnedLicense | n/a |  |
| `GET /api/licenses/:id/counts` | 158 | license:MANAGE_BANS\|PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP"); perm:getLicenseForPermission("MANAGE_BANS") | n/a |  |
| `PATCH /api/licenses/:id` | 258 | license:CONFIGURATION+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("CONFIGURATION"); owner:getLicenseForOwnerOrPlatformAdmin; admin-check:isAdmin (branch) | schema:settingsSchema |  |
| `GET /api/licenses/:id/configuration` | 359 | license:CONFIGURATION | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("CONFIGURATION") | n/a |  |
| `GET /api/licenses/:id/settings` | 573 | license:CONFIGURATION+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("CONFIGURATION"); admin-check:isAdmin (branch) | n/a |  |
| `PATCH /api/licenses/:id/settings` | 582 | license:CONFIGURATION+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("CONFIGURATION"); admin-check:isAdmin (branch) | schema:settingsSchemaV2 |  |
| `PATCH /api/licenses/:id/policy` | 635 | license:CONFIGURATION+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("CONFIGURATION"); admin-check:isAdmin (branch) | schema:policyUpdateSchema |  |
| `PATCH /api/licenses/:id/configuration` | 683 | license:CONFIGURATION | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("CONFIGURATION") | schema:configurationSchema |  |

### routes/players.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/licenses/:id/players` | 17 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | n/a |  |
| `GET /api/players/:id` | 49 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | n/a |  |

### routes/live-players.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/licenses/:id/live-players` | 21 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | n/a |  |
| `GET /api/licenses/:id/live-players/:serverId/stats` | 57 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | n/a | uncapped-list |
| `POST /api/licenses/:id/live-players/:serverId/ban` | 184 | license:MANAGE_BANS | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("MANAGE_BANS") | schema:banLivePlayerSchema,liveSnapshotSchema |  |
| `POST /api/licenses/:id/live-players/:serverId/kick` | 228 | license:MANAGE_BANS | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("MANAGE_BANS") | schema:kickLivePlayerSchema,liveSnapshotSchema |  |
| `POST /api/licenses/:id/live-players/:serverId/message` | 271 | license:MANAGE_BANS | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("MANAGE_BANS") | schema:liveSnapshotSchema,messageLivePlayerSchema |  |

### routes/screenshots.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/licenses/:id/screenshots` | 52 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | n/a |  |
| `GET /api/licenses/:id/live-players/:serverId/screenshot` | 70 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | n/a |  |
| `POST /api/licenses/:id/screenshots/lease` | 106 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | n/a |  |

### routes/globe.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/licenses/:id/globe` | 163 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | n/a |  |
| `GET /api/licenses/:id/globe/stats` | 243 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | n/a |  |
| `PUT /api/licenses/:id/globe/allowed-countries` | 270 | license:CONFIGURATION+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("CONFIGURATION"); admin-check:isAdmin (branch) | schema:allowedCountriesSchema |  |

### routes/webrtc.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `POST /api/licenses/:id/webrtc/request-stream` | 103 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | schema:liveSnapshotSchema,requestStreamSchema |  |
| `POST /api/licenses/:id/webrtc/claim-heartbeat-liveness-probe` | 147 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | schema:heartbeatProbeClaimSchema,liveSnapshotSchema |  |
| `POST /api/licenses/:id/webrtc/offer` | 200 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | schema:liveSnapshotSchema,offerSchema,targetIdentitySchema |  |
| `POST /api/licenses/:id/webrtc/ice-candidate` | 230 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | schema:iceCandidateSchema,liveSnapshotSchema,targetIdentitySchema |  |
| `POST /api/licenses/:id/webrtc/stop-stream` | 252 | license:PLAYERS_LOOKUP | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("PLAYERS_LOOKUP") | schema:liveSnapshotSchema,stopStreamSchema,targetIdentitySchema |  |

### routes/evidence.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/licenses/:id/evidence/:captureId` | 28 | license:MANAGE_BANS | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("MANAGE_BANS") via getAuthorizedEvidence | n/a |  |
| `GET /api/licenses/:id/evidence/:captureId/:fileName` | 39 | license:MANAGE_BANS | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("MANAGE_BANS") via getAuthorizedEvidence | n/a |  |

### routes/console.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `POST /api/licenses/:id/console/execute` | 20 | license:owner | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | owner:getLicenseForOwnerOrPlatformAdmin | schema:executeSchema |  |
| `POST /api/licenses/:id/watermark/push` | 47 | license:owner | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | owner:getLicenseForOwnerOrPlatformAdmin | n/a |  |

### routes/bans.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/licenses/:id/bans` | 15 | license:MANAGE_BANS | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("MANAGE_BANS") | n/a | uncapped-list |
| `POST /api/licenses/:id/bans` | 70 | license:MANAGE_BANS | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("MANAGE_BANS") | schema:createBanSchema,liveSnapshotSchema |  |
| `DELETE /api/bans/:id` | 109 | license:MANAGE_BANS | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("MANAGE_BANS") | n/a |  |

### routes/logs.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/licenses/:id/logs` | 10 | license:VIEW_LOGS | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | perm:getLicenseForPermission("VIEW_LOGS") | n/a |  |

### routes/members.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/licenses/:id/discord/lookup` | 131 | license:owner+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | owner:getLicenseForOwnerOrPlatformAdmin via handleDiscordLookup>getLicenseForMembershipManagement; owner:getLicenseForExplicitPlatformAdminMembership via handleDiscordLookup>getLicenseForMembershipManagement; admin-check:isAdmin (branch) | n/a |  |
| `GET /api/licenses/:id/discord/lookup/:discordId` | 136 | license:owner+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | owner:getLicenseForOwnerOrPlatformAdmin via handleDiscordLookup>getLicenseForMembershipManagement; owner:getLicenseForExplicitPlatformAdminMembership via handleDiscordLookup>getLicenseForMembershipManagement; admin-check:isAdmin (branch) | n/a |  |
| `GET /api/licenses/:id/members` | 143 | license:owner+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | owner:getLicenseForOwnerOrPlatformAdmin via getLicenseForMembershipManagement; owner:getLicenseForExplicitPlatformAdminMembership via getLicenseForMembershipManagement; admin-check:isAdmin (branch) | n/a | uncapped-list |
| `POST /api/licenses/:id/members` | 156 | license:owner+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | owner:getLicenseForOwnerOrPlatformAdmin via getLicenseForMembershipManagement; owner:getLicenseForExplicitPlatformAdminMembership via getLicenseForMembershipManagement; admin-check:isAdmin (branch) | schema:addMemberSchema |  |
| `PATCH /api/members/:id` | 205 | license:owner+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | owner:getLicenseForOwnerOrPlatformAdmin via getLicenseForMembershipManagement; owner:getLicenseForExplicitPlatformAdminMembership via getLicenseForMembershipManagement; admin-check:isAdmin (branch) | schema:updateMemberPermissionsSchema |  |
| `DELETE /api/members/:id` | 222 | license:owner+admin-aware | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | owner:getLicenseForOwnerOrPlatformAdmin via getLicenseForMembershipManagement; owner:getLicenseForExplicitPlatformAdminMembership via getLicenseForMembershipManagement; admin-check:isAdmin (branch) | n/a |  |

### routes/api-keys.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/api-keys` | 17 | user-scoped | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global |  | n/a | uncapped-list |
| `POST /api/api-keys` | 29 | license:member | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | member:getOwnedLicense | schema:createSchema |  |
| `DELETE /api/api-keys/:id` | 53 | user-scoped | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global |  | n/a |  |
| `PATCH /api/api-keys/:id/status` | 68 | user-scoped | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global |  | schema:updateStatusSchema |  |

### routes/versions.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/versions` | 39 | entitlement | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | entitlement:hasActiveAccessibleLicense | n/a | uncapped-list |
| `GET /api/versions/download` | 54 | entitlement | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global | entitlement:hasResourceDownloadEntitlement | n/a | uncapped-list |

### routes/redeem.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `POST /api/redeem` | 14 | user-scoped | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global |  | schema:redeemSchema |  |

### routes/payments.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/payments/plans` | 27 | session-only | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global |  | n/a |  |
| `POST /api/payments/plans/:planId/checkout` | 41 | user-scoped | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global |  | schema:checkoutSchema | uncapped-list |
| `GET /api/payments/:orderId/status` | 174 | user-scoped | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global |  | n/a |  |

### routes/admin-access.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/admin/licenses/:id/temporary-access` | 43 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@mount | scope:getPermanentAccessibleLicenseWhere via readAccessStatus | n/a |  |
| `POST /api/admin/licenses/:id/temporary-access` | 50 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@mount | scope:getPermanentAccessibleLicenseWhere via readAccessStatus | schema:grantSchema |  |
| `DELETE /api/admin/licenses/:id/temporary-access` | 78 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@mount |  | n/a |  |

### routes/admin.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/admin/system-metrics` | 44 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `GET /api/admin/ban-stats` | 48 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `GET /api/admin/servers/:licenseId/audit-events` | 58 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount | member:getOwnedLicense | n/a |  |
| `GET /api/admin/server-health` | 79 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount | scope:getAccessibleLicenseWhere; admin-check:isAdmin (branch) | n/a | uncapped-list |
| `GET /api/admin/devlogs` | 140 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `GET /api/admin/redemption-keys` | 191 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `POST /api/admin/redemption-keys` | 231 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | schema:createRedemptionKeysSchema |  |
| `DELETE /api/admin/redemption-keys/:id` | 250 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `GET /api/admin/coupons` | 266 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a | uncapped-list |
| `PATCH /api/admin/coupons/:id/toggle` | 271 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `POST /api/admin/coupons` | 287 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | schema:createCouponSchema |  |
| `DELETE /api/admin/coupons/:id` | 308 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `GET /api/admin/versions` | 320 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a | uncapped-list |
| `POST /api/admin/versions/:version/rollback` | 330 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a | uncapped-list |
| `DELETE /api/admin/versions/:version` | 350 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `POST /api/admin/versions` | 360 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | schema:upsertVersionSchema |  |
| `GET /api/admin/versions/:version/files` | 438 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `POST /api/admin/versions/hotfix/files` | 611 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount, releaseFileUpload.array@route |  | schema:uploadReleaseFieldsSchema | uncapped-list |
| `POST /api/admin/versions/:version/files` | 646 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount, releaseFileUpload.array@route |  | schema:uploadReleaseFieldsSchema | uncapped-list |
| `DELETE /api/admin/versions/:version/files` | 708 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | schema:deleteReleaseFilesSchema |  |
| `POST /api/admin/versions/bundle` | 729 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `POST /api/admin/versions/bundle` | 738 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount, bundleUpload.single@route |  | schema:uploadBundleFieldsSchema | shadowed-by-line-729 |
| `GET /api/admin/users` | 789 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a | uncapped-list |
| `PATCH /api/admin/users/:id/toggle-ban` | 794 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `PATCH /api/admin/users/:id/toggle-admin` | 808 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount | admin-check:isAdmin (branch) | n/a |  |
| `DELETE /api/admin/users/:id` | 822 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `GET /api/admin/licenses` | 839 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a | uncapped-list |
| `PATCH /api/admin/licenses/:id/toggle-ban` | 857 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | schema:toggleLicenseBanSchema |  |
| `DELETE /api/admin/licenses/:id` | 880 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `POST /api/admin/licenses/:id/reset-ip` | 895 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | n/a |  |
| `POST /api/admin/licenses/:id/modify-duration` | 931 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount |  | schema:modifyDurationSchema |  |
| `POST /api/admin/licenses/:licenseId/native-watch` | 976 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@mount | member:getOwnedLicense | schema:liveSnapshotSchema,nativeWatchSchema |  |

### routes/devlogs.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /api/admin/servers/:id/devlogs` | 68 | admin | requireTrustedOrigin@global, discordAuditMiddleware@global, requireAuth@global, requireAdmin@fall-through, requireAdmin@fall-through | member:getOwnedLicense; admin-check:isAdmin gate | n/a |  |

### routes/v1/index.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `POST /v1/auth/verify` | 12 | api-key | apiAuthMiddleware@mount |  | n/a | unaudited-mutation |
| `GET /v1/keys/usage` | 23 | api-key | apiAuthMiddleware@mount |  | n/a |  |
| `GET /v1/stats` | 37 | api-key | apiAuthMiddleware@mount |  | n/a |  |
| `GET /v1/bans/recent` | 57 | api-key | apiAuthMiddleware@mount |  | n/a |  |
| `GET /v1/bans/search` | 77 | api-key | apiAuthMiddleware@mount |  | n/a |  |
| `GET /v1/player/search` | 102 | api-key | apiAuthMiddleware@mount |  | n/a |  |
| `GET /v1/player/:identifier` | 136 | api-key | apiAuthMiddleware@mount |  | n/a | uncapped-list |

### routes/trial-keys.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `POST /internal/trial-keys` | 53 | shared-secret | requireTrialBotSecret@route |  | schema:trialKeySchema | unaudited-mutation |

### routes/customer-discord-ids.ts

| route | line | class | chain | evidence | body | flags |
|---|---|---|---|---|---|---|
| `GET /internal/customer-discord-ids` | 29 | shared-secret | requireTrialBotSecret@route |  | n/a | uncapped-list |

