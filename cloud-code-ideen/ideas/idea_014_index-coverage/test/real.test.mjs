// The real Panel: schema, migrations and query sites, checked against independent text counts and against facts I read in the sources.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzeMod, migrationsMod, queriesMod, realPanel, schemaMod, ts } from './load.mjs'

const panel = realPanel()
const skip = !panel && 'Panel sources not found'
const a = panel ? analyzeMod.analyze({ ts, ...panel }) : null
const find = (file, line, model) => a.located.find((l) => l.query.file === file && l.query.line === line && l.query.model === model)

test('the schema: model and index counts equal independent text counts', { skip }, () => {
  const text = panel.schemaText
  assert.equal(Object.keys(a.schema.models).length, (text.match(/^model\s+\w+\s*\{/gm) ?? []).length)
  const blockIndexes = (text.match(/^\s*@@(index|unique|id)\(/gm) ?? []).length
  // field-level @id / @unique on scalar fields (a relation field never carries them)
  let fieldLevel = 0
  for (const line of text.split('\n')) if (/^\s+\w+\s+\w+[?\[\]]*\s.*@(id|unique)\b/.test(line) && !/@relation/.test(line)) fieldLevel++
  const total = Object.values(a.schema.models).reduce((n, m) => n + m.indexes.length, 0)
  assert.equal(total, blockIndexes + fieldLevel)
  assert.equal(total, 102)
})

test('the migrations: one table per model, and the replayed index set is the one the schema declares except two known differences', { skip }, () => {
  const tables = migrationsMod.replayMigrations(panel.migrations)
  for (const m of Object.values(a.schema.models)) assert.ok(tables.has(m.table), `no table ${m.table} for ${m.name}`)
  assert.equal(tables.size, 32)
  assert.deepEqual(a.drift.map((d) => [d.model, d.schemaOnly, d.dbOnly]).sort(), [
    ['Ban', [], ['plain:licenseId']],
    ['PlayerSession', [], ['unique:playerId:partial']],
  ])
})

test('the two differences, read in the migrations: bans_licenseId_idx was never dropped; the open-session index is a partial unique index', { skip }, () => {
  const sql = Object.fromEntries(panel.migrations.map((m) => [m.name, m.sql]))
  const all = Object.values(sql).join('\n')
  assert.match(all, /CREATE INDEX "bans_licenseId_idx" ON "bans"\("licenseId"\)/)
  assert.ok(!/DROP INDEX[^;]*"bans_licenseId_idx"/.test(all), 'no migration drops it')
  assert.ok(!/@@index\(\[licenseId\]\)/.test(a.schema.models.Ban.indexes.map((i) => `@@index([${i.columns.join(', ')}])`).join('\n')), 'and schema.prisma does not declare it')
  const open = a.dbIndexes.PlayerSession.find((i) => i.name === 'player_sessions_one_open_per_player')
  assert.deepEqual([open.columns, open.unique, open.partial], [['playerId'], true, true])
  assert.match(all, /CREATE UNIQUE INDEX "player_sessions_one_open_per_player"[\s\S]*?WHERE/)
})

test('query sites: the extraction finds the same number of Prisma calls as a text count', { skip }, () => {
  const clients = Object.values(a.schema.models).map((m) => m.client).join('|')
  const ops = [...queriesMod.OPS].join('|')
  const re = new RegExp(`\\b(?:${[...queriesMod.DB_RECEIVERS].join('|')})\\.(?:${clients})\\.(?:${ops})\\(`, 'g')
  let expected = 0
  for (const text of Object.values(panel.files)) expected += (text.match(re) ?? []).length
  assert.equal(a.located.length, expected)
  assert.ok(expected >= 200, `${expected} query sites`)
})

test('verdicts I confirmed by reading the code at the site', { skip }, () => {
  const verdict = (file, line, model) => find(file, line, model).result.verdict
  assert.equal(verdict('apps/server/src/routes/v1/index.ts', 137, 'PlayerIdentifier'), 'scan', 'where: { value: req.params.identifier }, [type, value] cannot serve it')
  assert.equal(verdict('apps/server/src/routes/stats.ts', 13, 'Ban'), 'scan', 'bannedAt >= 24 h ago, no index leads with bannedAt')
  assert.equal(verdict('apps/ingress-api/src/maintenance.ts', 82, 'Ban'), 'scan')
  assert.equal(verdict('apps/ingress-api/src/maintenance.ts', 130, 'ServerMetrics'), 'scan', 'retention delete by timestamp; the indexes lead with licenseId')
  assert.equal(verdict('apps/ingress-api/src/maintenance.ts', 132, 'DevLogBatch'), 'scan')
  assert.equal(verdict('apps/server/src/routes/bans.ts', 19, 'Ban'), 'indexed', '[licenseId, revokedAt]')
  assert.equal(find('apps/server/src/routes/bans.ts', 19, 'Ban').result.sort, 'needed', 'orderBy bannedAt is not the next column')
  assert.equal(find('apps/server/src/routes/logs.ts', 15, 'ServerLog').query.take, true)
  assert.equal(verdict('apps/ingress-api/src/handlers.ts', 372, 'Player'), 'point', 'upsert by (licenseId, playerLicense)')
})

test('the large-table scans are exactly the seven I confirmed; the drift findings are the two above; no verdict depends on schema versus database', { skip }, () => {
  const warn = a.findings.filter((f) => f.severity === 'warn' && f.rule === 'I1').map((f) => f.where).sort()
  assert.deepEqual(warn, [
    'apps/ingress-api/src/maintenance.ts:130 ServerMetrics.deleteMany',
    'apps/ingress-api/src/maintenance.ts:132 DevLogBatch.deleteMany',
    'apps/ingress-api/src/maintenance.ts:82 Ban.count',
    'apps/server/src/routes/admin.ts:50 Ban.count',
    'apps/server/src/routes/stats.ts:13 Ban.count',
    'apps/server/src/routes/v1/index.ts:137 PlayerIdentifier.findMany',
    'apps/server/src/routes/v1/index.ts:45 Ban.count',
  ].sort())
  assert.equal(a.findings.filter((f) => f.rule === 'D1').length, 2)
  assert.equal(a.findings.filter((f) => f.rule === 'D2').length, 0)
})

test('foreign keys without a leading index: the eight I read in the schema; Ban.playerId cascades from Player', { skip }, () => {
  const missing = a.foreignKeys.filter((f) => !f.indexed).map((f) => `${f.model}.${f.columns.join(',')}->${f.references}:${f.onDelete}`).sort()
  assert.deepEqual(missing, [
    'Ban.playerId->Player:Cascade',
    'ChatMessage.authorId->User:Cascade',
    'DevLogBatch.playerId->Player:SetNull',
    'PendingPayment.apiKeyId->APIKey:SetNull',
    'PendingPayment.ownerId->User:Cascade',
    'RedemptionKey.redeemedByUserId->User:SetNull',
    'TemporaryServerAccess.licenseId->License:Cascade',
    'TicketMessage.authorId->User:Cascade',
  ])
  assert.deepEqual(a.dbIndexes.Ban.map((i) => i.columns.join(',')).sort(), ['expiresAt', 'id', 'licenseId', 'licenseId,playerId,bannedAt', 'licenseId,revokedAt'])
  const warnFks = a.findings.filter((f) => f.rule === 'F1' && f.severity === 'warn').map((f) => f.where).sort()
  assert.deepEqual(warnFks, ['Ban.playerId', 'DevLogBatch.playerId'], 'the two on tables that grow with customer data')
})

test('the first unindexed uncapped read: unfiltered reads of large tables, if any, are named; unknown filters are counted not hidden', { skip }, () => {
  const i2 = a.findings.filter((f) => f.rule === 'I2').map((f) => f.where)
  for (const w of i2) assert.match(w, /^apps\//)
  const i5 = a.findings.filter((f) => f.rule === 'I5').length
  assert.ok(i5 >= 5 && i5 <= 60, `${i5} queries with a part of the filter that could not be read`)
})

test('redundant indexes: the nine I read in schema.prisma and the migrations, five of them a @unique next to an @@index on the same column', { skip }, () => {
  const x1 = a.findings.filter((f) => f.rule === 'X1').map((f) => f.where).sort()
  assert.deepEqual(x1, [
    'APIKey.api_keys_accessKey_idx',
    'Ban.bans_licenseId_idx',
    'BanIdentifier.ban_identifiers_banId_idx',
    'BanIdentifierAlias.ban_identifier_aliases_banId_idx',
    'Member.members_licenseId_idx',
    'PendingPayment.pending_payments_heleketUuid_idx',
    'PendingPayment.pending_payments_orderId_idx',
    'RedemptionKey.redemption_keys_code_idx',
    'ServerMetrics.server_metrics_licenseId_timestamp_idx',
  ])
  const text = panel.schemaText
  for (const [model, col] of [['RedemptionKey', 'code'], ['APIKey', 'accessKey'], ['PendingPayment', 'orderId'], ['PendingPayment', 'heleketUuid']]) {
    const body = new RegExp(`^model ${model} \\{[\\s\\S]*?^\\}`, 'm').exec(text)[0]
    assert.match(body, new RegExp(`^\\s+${col}\\s+String\\??\\s+@unique`, 'm'), `${model}.${col} is @unique`)
    assert.match(body, new RegExp(`@@index\\(\\[${col}\\]\\)`), `and also has @@index([${col}])`)
  }
  const server = a.schema.models.ServerMetrics.indexes.map((i) => `${i.kind}:${i.columns.join(',')}`).sort()
  assert.deepEqual(server, ['index:licenseId,timestamp', 'pk:id', 'unique:licenseId,timestamp'])
  assert.equal(a.findings.find((f) => f.where === 'Ban.bans_licenseId_idx').message.endsWith('only the database has it'), true, 'the Ban one is the migration drift, not the schema')
  assert.equal(a.findings.find((f) => f.where === 'BanIdentifier.ban_identifiers_banId_idx').message.includes('ban_identifiers_banId_type_value_key'), true)
})

test('the unindexed Ban.playerId is loaded by the four one-to-many includes I read in players.ts and v1/index.ts; DevLogBatch.playerId by none', { skip }, () => {
  const fk = (model) => a.foreignKeys.find((f) => f.model === model && f.columns.join() === 'playerId')
  assert.deepEqual(fk('Ban').loadedBy.sort(), ['apps/server/src/routes/players.ts:23', 'apps/server/src/routes/players.ts:51', 'apps/server/src/routes/v1/index.ts:107', 'apps/server/src/routes/v1/index.ts:137'])
  assert.deepEqual(fk('DevLogBatch').loadedBy, [])
  const read = (file) => panel.files[file].split('\n')
  assert.match(read('apps/server/src/routes/players.ts')[22], /db\.player\.findMany/)
  assert.match(read('apps/server/src/routes/players.ts')[50], /db\.player\.findUnique/)
  assert.match(read('apps/server/src/routes/v1/index.ts')[106], /db\.player\.findMany/)
  assert.match(read('apps/server/src/routes/v1/index.ts')[136], /db\.playerIdentifier\.findMany/)
  assert.match(read('apps/server/src/routes/v1/index.ts')[138], /include: \{ player: \{ include: \{ bans:/)
  const bans = a.dbIndexes.Ban.filter((i) => !i.partial).map((i) => i.columns.join(','))
  assert.ok(bans.every((c) => !c.startsWith('playerId')), 'no index of bans starts with playerId: ' + bans.join(' | '))
  assert.equal(panel.files['apps/server/src/routes/admin.ts'].includes('server_has_history'), true, 'the only license delete refuses a license that has players or bans')
  assert.ok(!Object.values(panel.files).some((t) => /db\.player\.delete(Many)?\(/.test(t)), 'no code deletes a player')
})
