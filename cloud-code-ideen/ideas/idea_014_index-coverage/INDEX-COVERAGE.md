# Index coverage

Generated from schema.prisma, 32 models and 91 server source files by `ideas/idea_014_index-coverage`. Do not edit by hand; regenerate.
Parsed with the TypeScript compiler 6.0.2.

215 Prisma calls with a where/orderBy were read. Verdict per call (the worst OR-branch counts): point 124, indexed 47, scan 25, unfiltered 8, relation 5, unknown 5, range-only 1.
Models treated as large: Ban, Player, PlayerIdentifier, PlayerSession, ServerLog, DevLogBatch, AuditEvent, ServerMetrics, BanIdentifier, BanIdentifierAlias, EventRoute.

| rule | findings |
|---|---|
| I1 | 7 |
| I2 | 0 |
| I3 | 5 |
| I4 | 5 |
| I5 | 14 |
| D1 | 2 |
| D2 | 0 |
| F1 | 8 |
| X1 | 9 |

## I1 Filter on a large table that no index serves (7)

The filter has no equality or range column that leads an index, and the model grows with customer data, so every call reads the table. Deletes and counts count too.

| where | severity | note |
|---|---|---|
| apps/server/src/routes/admin.ts:50 Ban.count | warn | no index serves this filter (range bannedAt); the table grows with customer data |
| apps/server/src/routes/stats.ts:13 Ban.count | warn | no index serves this filter (range bannedAt); the table grows with customer data |
| apps/server/src/routes/v1/index.ts:45 Ban.count | warn | no index serves this filter (range bannedAt); the table grows with customer data |
| apps/server/src/routes/v1/index.ts:137 PlayerIdentifier.findMany | warn | no index serves this filter (= value); the table grows with customer data |
| apps/ingress-api/src/maintenance.ts:82 Ban.count | warn | no index serves this filter (range bannedAt); the table grows with customer data |
| apps/ingress-api/src/maintenance.ts:130 ServerMetrics.deleteMany | warn | no index serves this filter (range timestamp); the table grows with customer data |
| apps/ingress-api/src/maintenance.ts:132 DevLogBatch.deleteMany | warn | no index serves this filter (range createdAt); the table grows with customer data |

## I2 Unfiltered read of a large table without a limit (0)

None.

## I3 Text match on a large table (5)

`contains`/`startsWith`/`endsWith` cannot use a btree index; on a large table this needs a trigram index or a different query.

| where | severity | note |
|---|---|---|
| apps/server/src/routes/globe.ts:196 AuditEvent.findMany | info | contains/startsWith needs a trigram or pattern index; a btree cannot serve it |
| apps/server/src/routes/players.ts:23 Player.findMany | info | contains/startsWith needs a trigram or pattern index; a btree cannot serve it |
| apps/server/src/routes/v1/index.ts:82 Ban.findMany | info | contains/startsWith needs a trigram or pattern index; a btree cannot serve it |
| apps/server/src/routes/v1/index.ts:107 Player.findMany | info | contains/startsWith needs a trigram or pattern index; a btree cannot serve it |
| apps/ingress-api/src/maintenance.ts:153 Ban.findFirst | info | contains/startsWith needs a trigram or pattern index; a btree cannot serve it |

## I4 Index finds the rows, the ORDER BY sorts them afterwards (5)

An index narrows the rows but not in the order asked for, so the database sorts the result. Cheap on a short list, not on a big one.

| where | severity | note |
|---|---|---|
| apps/server/src/routes/bans.ts:19 Ban.findMany | info | the index finds the rows but the ORDER BY is sorted afterwards |
| apps/server/src/routes/logs.ts:15 ServerLog.findMany | info | the index finds the rows but the ORDER BY is sorted afterwards |
| apps/server/src/routes/v1/index.ts:60 Ban.findMany | info | the index finds the rows but the ORDER BY is sorted afterwards |
| apps/server/src/routes/v1/index.ts:82 Ban.findMany | info | the index finds the rows but the ORDER BY is sorted afterwards |
| apps/ingress-api/src/handlers.ts:2448 EventRoute.findMany | info | the index finds the rows but the ORDER BY is sorted afterwards |

## I5 Part of the filter could not be read (14)

A spread, a variable `where` or a variable argument: the verdict covers only what is visible.

| where | severity | note |
|---|---|---|
| apps/server/src/lib/license-access.ts:80 License.findFirst | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/server/src/lib/license-access.ts:98 License.findFirst | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/server/src/lib/license-access.ts:125 License.findFirst | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/server/src/lib/license-access.ts:183 License.findFirst | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/server/src/lib/license-access.ts:266 License.findFirst | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/server/src/routes/admin-access.ts:24 License.findFirst | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/server/src/routes/admin.ts:152 DevLogBatch.findMany | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/server/src/routes/admin.ts:159 DevLogBatch.count | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/server/src/routes/admin.ts:202 RedemptionKey.findMany | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/server/src/routes/admin.ts:209 RedemptionKey.count | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/server/src/routes/licenses.ts:60 License.findMany | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/ingress-api/src/handlers.ts:320 PlayerIdentifier.findMany | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/ingress-api/src/handlers.ts:342 PlayerIdentifier.updateMany | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |
| apps/ingress-api/src/maintenance.ts:71 Ban.groupBy | info | part of the filter could not be read (spread, variable); the verdict covers what is visible |

## D1 schema.prisma and the migrations disagree about an index (2)

schema.prisma is what `prisma migrate dev` diffs against; an index in the database that the schema does not declare is dropped by the next generated migration, and one only in the schema is created by it. Partial indexes cannot be written in schema.prisma at all.

| where | severity | note |
|---|---|---|
| PlayerSession | warn | the migrated database has unique:playerId:partial but schema.prisma does not declare it |
| Ban | warn | the migrated database has plain:licenseId but schema.prisma does not declare it |

## D2 A verdict depends on which of the two is believed (0)

None.

## F1 Foreign key with no index that starts with it (8)

PostgreSQL does not index a foreign key by itself. Deleting a row of the referenced table, or joining on the key, scans the child table unless an index leads with the key columns.

| where | severity | note |
|---|---|---|
| TemporaryServerAccess.licenseId | info | foreign key to License (Cascade on delete) has no index that starts with it: small table; loaded by include at apps/server/src/lib/license-access.ts:98, apps/server/src/lib/license-access.ts:183, apps/server/src/lib/license-access.ts:266 |
| RedemptionKey.redeemedByUserId | info | foreign key to User (SetNull on delete) has no index that starts with it: small table |
| Ban.playerId | warn | foreign key to Player (Cascade on delete) has no index that starts with it: a large table, so deleting or joining on the parent scans it; loaded by include at apps/server/src/routes/players.ts:23, apps/server/src/routes/players.ts:51, apps/server/src/routes/v1/index.ts:107, apps/server/src/routes/v1/index.ts:137 |
| DevLogBatch.playerId | warn | foreign key to Player (SetNull on delete) has no index that starts with it: a large table, so deleting or joining on the parent scans it |
| TicketMessage.authorId | info | foreign key to User (Cascade on delete) has no index that starts with it: small table |
| ChatMessage.authorId | info | foreign key to User (Cascade on delete) has no index that starts with it: small table |
| PendingPayment.ownerId | info | foreign key to User (Cascade on delete) has no index that starts with it: small table |
| PendingPayment.apiKeyId | info | foreign key to APIKey (SetNull on delete) has no index that starts with it: small table |

## X1 Index that is a leading prefix of another index (9)

A plain index whose columns are the start of another index (or the same columns as a unique constraint) is written on every insert and update and serves no lookup the longer index cannot. Unique, primary and partial indexes are never reported. Removing one is a schema edit plus a migration; not done here.

| where | severity | note |
|---|---|---|
| RedemptionKey.redemption_keys_code_idx | info | (code) is a leading prefix of redemption_keys_code_key (code, unique); it costs a write on every change and the longer index serves the same lookups. schema.prisma declares it |
| ServerMetrics.server_metrics_licenseId_timestamp_idx | warn | (licenseId, timestamp) is a leading prefix of server_metrics_licenseId_timestamp_key (licenseId, timestamp, unique); it costs a write on every change and the longer index serves the same lookups. schema.prisma declares it |
| Member.members_licenseId_idx | info | (licenseId) is a leading prefix of members_licenseId_discordId_key (licenseId, discordId, unique); it costs a write on every change and the longer index serves the same lookups. schema.prisma declares it |
| Ban.bans_licenseId_idx | warn | (licenseId) is a leading prefix of bans_licenseId_playerId_bannedAt_idx (licenseId, playerId, bannedAt); it costs a write on every change and the longer index serves the same lookups. only the database has it |
| BanIdentifier.ban_identifiers_banId_idx | warn | (banId) is a leading prefix of ban_identifiers_banId_type_value_key (banId, type, value, unique); it costs a write on every change and the longer index serves the same lookups. schema.prisma declares it |
| BanIdentifierAlias.ban_identifier_aliases_banId_idx | warn | (banId) is a leading prefix of ban_identifier_aliases_banId_type_value_key (banId, type, value, unique); it costs a write on every change and the longer index serves the same lookups. schema.prisma declares it |
| APIKey.api_keys_accessKey_idx | info | (accessKey) is a leading prefix of api_keys_accessKey_key (accessKey, unique); it costs a write on every change and the longer index serves the same lookups. schema.prisma declares it |
| PendingPayment.pending_payments_orderId_idx | info | (orderId) is a leading prefix of pending_payments_orderId_key (orderId, unique); it costs a write on every change and the longer index serves the same lookups. schema.prisma declares it |
| PendingPayment.pending_payments_heleketUuid_idx | info | (heleketUuid) is a leading prefix of pending_payments_heleketUuid_key (heleketUuid, unique); it costs a write on every change and the longer index serves the same lookups. schema.prisma declares it |

## Every call that no index serves

| call | verdict | filter | order by | large |
|---|---|---|---|---|
| apps/server/src/lib/license-access.ts:80 License.findFirst | scan | = isBanned, expiresAt; 2 OR-branches | - | no |
| apps/server/src/routes/admin.ts:50 Ban.count | scan | range bannedAt | - | yes |
| apps/server/src/routes/admin.ts:52 Ban.count | unfiltered | no filter | - | yes |
| apps/server/src/routes/admin.ts:86 Version.findMany | scan | = isActive | - | no |
| apps/server/src/routes/admin.ts:267 Coupon.findMany | unfiltered | no filter | createdAt | no |
| apps/server/src/routes/admin.ts:321 Version.findMany | unfiltered | no filter | - | no |
| apps/server/src/routes/admin.ts:554 Version.findMany | scan | = isActive; 2 OR-branches | - | no |
| apps/server/src/routes/admin.ts:790 User.findMany | unfiltered | no filter | createdAt | no |
| apps/server/src/routes/admin.ts:840 License.findMany | unfiltered | no filter | createdAt | no |
| apps/server/src/routes/customer-discord-ids.ts:11 License.findMany | scan | = isBanned, expiresAt; 2 OR-branches | - | no |
| apps/server/src/routes/licenses.ts:60 License.findMany | scan | text serverName; 2 OR-branches | createdAt | no |
| apps/server/src/routes/licenses.ts:118 Version.findMany | scan | = isActive | - | no |
| apps/server/src/routes/payments.ts:67 Version.findMany | scan | = isActive | - | no |
| apps/server/src/routes/stats.ts:9 ServerInfo.count | scan | = isOnline | - | no |
| apps/server/src/routes/stats.ts:10 ServerInfo.aggregate | scan | = isOnline | - | no |
| apps/server/src/routes/stats.ts:12 Ban.count | unfiltered | no filter | - | yes |
| apps/server/src/routes/stats.ts:13 Ban.count | scan | range bannedAt | - | yes |
| apps/server/src/routes/v1/index.ts:42 ServerInfo.count | scan | = isOnline | - | no |
| apps/server/src/routes/v1/index.ts:43 ServerInfo.aggregate | scan | = isOnline | - | no |
| apps/server/src/routes/v1/index.ts:44 License.count | scan | = isBanned, expiresAt; 2 OR-branches | - | no |
| apps/server/src/routes/v1/index.ts:45 Ban.count | scan | range bannedAt | - | yes |
| apps/server/src/routes/v1/index.ts:137 PlayerIdentifier.findMany | scan | = value | - | yes |
| apps/server/src/routes/versions.ts:67 Version.findMany | scan | = isActive | - | no |
| apps/ingress-api/src/handlers.ts:1179 Version.findMany | scan | = isActive | - | no |
| apps/ingress-api/src/handlers.ts:1392 Version.findMany | unfiltered | no filter | - | no |
| apps/ingress-api/src/maintenance.ts:34 ServerInfo.findMany | scan | = isOnline; range lastActiveAt | - | no |
| apps/ingress-api/src/maintenance.ts:68 ServerInfo.findMany | unfiltered | no filter | - | no |
| apps/ingress-api/src/maintenance.ts:76 License.count | scan | = isBanned, expiresAt; 2 OR-branches | - | no |
| apps/ingress-api/src/maintenance.ts:82 Ban.count | scan | range bannedAt | - | yes |
| apps/ingress-api/src/maintenance.ts:130 ServerMetrics.deleteMany | scan | range timestamp | - | yes |
| apps/ingress-api/src/maintenance.ts:132 DevLogBatch.deleteMany | scan | range createdAt | - | yes |
| apps/ingress-api/src/routes/auth.ts:267 Version.findMany | scan | = isActive | - | no |
| apps/ingress-api/src/routes/auth.ts:326 Version.findMany | scan | = isActive | - | no |

## Indexes the migrated database has

| model | indexes (leading column first) |
|---|---|
| User | id (pk); username (unique); email (unique); legacyKeyLookupHash (unique) |
| Session | id (pk); token (unique); userId |
| Account | id (pk); userId; providerId, accountId (unique) |
| Verification | id (pk); identifier |
| TwoFactor | id (pk); userId (unique) |
| License | id (pk); licenseKey (unique); ownerId; serverIp (unique) |
| TemporaryServerAccess | id (pk); userId, licenseId (unique); expiresAt |
| RedemptionKey | id (pk); code (unique); code; discordId |
| ServerInfo | licenseId (pk) |
| ServerMetrics | id (pk); licenseId, timestamp; licenseId, timestamp (unique) |
| GlobalStats | id (pk); timestamp (unique) |
| AuditEvent | id (pk); licenseId, createdAt; actorId, createdAt; source, action, createdAt; createdAt |
| Member | id (pk); licenseId; userId; discordId; licenseId, discordId (unique) |
| Player | id (pk); licenseId, lastJoin; playerName; licenseId, playerLicense (unique) |
| PlayerIdentifier | id (pk); type, value; playerId, type, value (unique); playerId, isCurrent |
| PlayerSession | id (pk); licenseId, joinedAt; playerId, joinedAt; licenseId, leftAt; playerId (unique) (partial) |
| Ban | id (pk); licenseId; expiresAt; licenseId, playerId, bannedAt; licenseId, revokedAt |
| BanIdentifier | id (pk); banId, type, value (unique); type, value; banId |
| BanIdentifierAlias | id (pk); banId, type, value (unique); type, value; banId |
| ServerLog | id (pk); licenseId, createdAt; licenseId, severity |
| DevLogBatch | id (pk); licenseId, createdAt; licenseId, scope, createdAt |
| Ticket | id (pk); authorId; status, createdAt |
| TicketMessage | id (pk); ticketId |
| TicketTranscript | id (pk); deletedAt |
| ChatMessage | id (pk); createdAt |
| APIKey | id (pk); accessKey (unique); userId; accessKey; licenseId |
| Version | id (pk); version (unique) |
| VersionBundle | id (pk); versionId (unique) |
| Coupon | id (pk); code (unique) |
| PendingPayment | id (pk); orderId (unique); heleketUuid (unique); orderId; heleketUuid; couponId |
| EventRoute | id (pk); licenseId, status; licenseId, resource, runtime, direction, eventName, sourceFile, sourceLine (unique) |
| EventRouteStrictResource | id (pk); licenseId, resource (unique) |

