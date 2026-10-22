// The export reads a growing table page by page. Its real Prisma calls (generated from the where builders) are run
// through the index analysis of IDEA-014 against the real schema and migrations.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../../idea_014_index-coverage/src/analyze.ts'
import { extractQueries } from '../../idea_014_index-coverage/src/queries.ts'
import { evaluateQuery } from '../../idea_014_index-coverage/src/coverage.ts'
import { realPanel, ts } from '../../idea_014_index-coverage/test/load.mjs'
import { ex, whereMod } from './load.mjs'

const { parseExportRequest } = ex
const { BAN_ORDER, LOG_ORDER, banWhere, logWhere } = whereMod

const panel = realPanel()
const skip = !panel && 'Panel sources not found'
const NOW = new Date('2026-10-22T12:00:00Z')
const request = (input) => { const r = parseExportRequest(input, { adminTier: true }); assert.ok(r.ok, JSON.stringify(r)); return r.request }
const CURSOR = { at: '2026-10-01T00:00:00.000Z', id: 'ban_0001' }

const analysis = panel ? analyze({ ts, ...panel }) : null
const evaluate = (model, call, extra = []) => {
  const text = `async function f(db) {\n${call}\n}`
  const [query] = extractQueries(ts, text, 'route.ts', analysis.schema)
  assert.equal(query.model, model)
  return evaluateQuery(query, [...analysis.dbIndexes[model], ...extra])
}
const order = (o) => JSON.stringify(o)
const banPage = (input, cursor = null) => `await db.ban.findMany({ where: ${JSON.stringify(banWhere('lic_a', request({ dataset: 'bans', ...input }), NOW, cursor))}, orderBy: ${order(BAN_ORDER)}, take: 500 });`
const logPage = (input, cursor = null) => `await db.serverLog.findMany({ where: ${JSON.stringify(logWhere('lic_a', request({ dataset: 'logs', ...input }), cursor))}, orderBy: ${order(LOG_ORDER)}, take: 500 });`

const PROPOSED = { ban: { columns: ['licenseId', 'bannedAt', 'id'], unique: false }, log: { columns: ['licenseId', 'createdAt', 'id'], unique: false } }

test('bans: every page and the row count are served through licenseId; the sort is a full sort today, and the proposed (licenseId, bannedAt, id) gives the order where the analysis lets it win', { skip }, () => {
  // The analysis ranks by the longest equality prefix first. A state that fixes revokedAt (active, expired) is served by
  // (licenseId, revokedAt), which gives no time order, so it keeps `needed` even with the proposed index present.
  const gives = { all: 'covered', revoked: 'covered', range: 'covered', active: 'needed', expired: 'needed' }
  const shapes = { all: {}, active: { state: 'active' }, revoked: { state: 'revoked' }, expired: { state: 'expired' }, range: { from: '2026-09-01', to: '2026-10-01' } }
  for (const [name, shape] of Object.entries(shapes)) {
    for (const cursor of [null, CURSOR]) {
      const label = `${name} ${cursor ? 'with cursor' : 'first page'}`
      const now = evaluate('Ban', banPage(shape, cursor))
      assert.ok(['indexed', 'point'].includes(now.verdict), `${label}: ${now.verdict}`)
      assert.equal(now.sort, 'needed', `${label}: with the indexes the database has, every page sorts all of the license's matching rows`)
      const proposed = evaluate('Ban', banPage(shape, cursor), [PROPOSED.ban])
      assert.ok(['indexed', 'point'].includes(proposed.verdict), `${label} proposed: ${proposed.verdict}`)
      assert.equal(proposed.sort, gives[name], `${label} with the proposed index`)
    }
  }
  const count = evaluate('Ban', `await db.ban.count({ where: ${JSON.stringify(banWhere('lic_a', request({ dataset: 'bans', state: 'active' }), NOW))} });`)
  assert.equal(count.verdict, 'indexed')
})

test('logs: (licenseId, createdAt) already gives the time order, the tie-break on id is sorted; a severity filter changes the index and with it the sort', { skip }, () => {
  assert.equal(evaluate('ServerLog', logPage({})).sort, 'partial')
  const next = evaluate('ServerLog', logPage({}, { at: '2026-10-01T00:00:00.000Z', id: 'log_1' }))
  assert.equal(next.branches.length, 2, 'the keyset OR is two branches')
  assert.deepEqual(next.branches.map((b) => [b.verdict, b.sort]), [['indexed', 'partial'], ['indexed', 'needed']], 'later than the cursor: the time order comes from the index; the same instant as the cursor: only those few rows are sorted by id')
  assert.equal(evaluate('ServerLog', logPage({}), [PROPOSED.log]).sort, 'covered')
  assert.equal(next.verdict, 'indexed')
  const proposedNext = evaluate('ServerLog', logPage({}, { at: '2026-10-01T00:00:00.000Z', id: 'log_1' }), [PROPOSED.log])
  assert.deepEqual(proposedNext.branches.map((b) => b.sort), ['covered', 'covered'])
  const filtered = evaluate('ServerLog', logPage({ severities: ['detection', 'critical'] }))
  assert.equal(filtered.verdict, 'indexed')
  assert.equal(filtered.sort, 'needed', '(licenseId, severity) wins on the longer equality prefix and gives no time order')
})

test('the bans export asks for an index the schema lacks: the analysis names the gap and the proposal closes it', { skip }, () => {
  const existing = analysis.dbIndexes.Ban.map((i) => i.columns.join(','))
  assert.ok(!existing.includes('licenseId,bannedAt,id') && !existing.includes('licenseId,bannedAt'), existing.join(' | '))
  const logs = analysis.dbIndexes.ServerLog.map((i) => i.columns.join(','))
  assert.ok(logs.includes('licenseId,createdAt'))
})
