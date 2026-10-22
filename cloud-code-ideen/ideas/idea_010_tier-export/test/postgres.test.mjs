// PostgreSQL 16 as the second oracle for the where objects, against the REAL bans table (built from the 44 real migrations),
// and the plan shape of a deep export page with and without a row-value comparison.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ex, whereMod } from './load.mjs'
import { findMany, makeBans, rng, toSql } from './support.mjs'
import { postgresAvailable, startTempPostgres } from '../../../tools/tmp-postgres.mjs'

const migrations = new URL('../../../../Panel/packages/database/prisma/migrations', import.meta.url).pathname
const names = (() => { try { return readdirSync(migrations, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() } catch { return null } })()
const skip = (!postgresAvailable() && 'no local PostgreSQL server') || (!names && 'Panel migrations not found')
const { banWhere, BAN_ORDER } = whereMod
const NOW = new Date('2026-10-22T12:00:00Z')

let pg = null
before(async () => {
  if (skip) return
  pg = await startTempPostgres()
  pg.createDb('panel')
  for (const name of names) pg.run(readFileSync(join(migrations, name, 'migration.sql'), 'utf8'), { db: 'panel' })
})
after(() => pg?.stop())

const literal = (v) => (v === null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`)
const inline = (where) => { const params = []; const sql = toSql(where, params); let i = 0; return sql.replace(/\?/g, () => literal(params[i++])) }
const ts = (d) => (d === null ? 'NULL' : `'${d.toISOString().replace('T', ' ').replace('Z', '')}'`)
const insertBans = (rows) => `SET session_replication_role = replica;
DELETE FROM bans;
INSERT INTO bans (id, "licenseId", "playerId", reason, "detectionType", "bannedBy", "bannedAt", "expiresAt", "revokedAt") VALUES
${rows.map((b) => `(${literal(b.id)}, ${literal(b.licenseId)}, ${literal(b.playerId)}, 'r', ${literal(b.detectionType)}, 'Wails Anticheat', ${ts(b.bannedAt)}, ${ts(b.expiresAt)}, ${ts(b.revokedAt)})`).join(',\n')};`

test('oracle: PostgreSQL returns the same ids in the same order as the evaluator for random request shapes, with and without a cursor', { skip }, () => {
  const bans = [...makeBans(200, 61, 'lic_a'), ...makeBans(80, 62, 'lic_b').map((b) => ({ ...b, id: `x${b.id}` }))]
  pg.run(insertBans(bans), { db: 'panel' })
  const r = rng(9)
  const states = ['all', 'active', 'revoked', 'expired']
  const hours = (n) => new Date(Date.parse('2026-09-01T00:00:00Z') + n * 3_600_000).toISOString()
  const statements = []
  const expected = []
  for (let k = 0; k < 300; k++) {
    const request = { ...ex.parseExportRequest({ dataset: 'bans' }, { adminTier: true }).request, state: states[k % 4], from: r() < 0.5 ? hours(Math.floor(r() * 30)) : null, to: r() < 0.5 ? hours(30 + Math.floor(r() * 10)) : null }
    const cursor = r() < 0.7 ? { at: hours(Math.floor(r() * 40)), id: `ban_${String(Math.floor(r() * 200)).padStart(4, '0')}` } : null
    const where = banWhere('lic_a', request, NOW, cursor)
    expected.push(findMany(bans, { where, orderBy: BAN_ORDER, take: 25 }).map((b) => b.id).join(','))
    statements.push(`SELECT coalesce(string_agg(id, ',' ORDER BY "bannedAt" DESC, id DESC), '') FROM (SELECT id, "bannedAt" FROM bans WHERE ${inline(where)} ORDER BY "bannedAt" DESC, id DESC LIMIT 25) s`)
  }
  const got = pg.batch(statements, { db: 'panel' })
  let nonEmpty = 0
  got.forEach((ids, k) => { assert.equal(ids, expected[k], `case ${k}: ${statements[k].slice(0, 300)}`); if (ids) nonEmpty++ })
  assert.ok(nonEmpty > 150, `${nonEmpty} non-empty results`)
})

test('keyset reading through PostgreSQL with a small page size returns every ban once, newest first, ties included', { skip }, () => {
  const bans = makeBans(300, 71, 'lic_a')
  pg.run(insertBans(bans), { db: 'panel' })
  const request = ex.parseExportRequest({ dataset: 'bans' }, { adminTier: true }).request
  const got = []
  let cursor = null
  for (;;) {
    const page = pg.run(`SELECT id || '|' || to_char("bannedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM bans WHERE ${inline(banWhere('lic_a', request, NOW, cursor))} ORDER BY "bannedAt" DESC, id DESC LIMIT 17`, { db: 'panel' }).trim().split('\n').filter(Boolean).map((l) => l.split('|'))
    if (!page.length) break
    got.push(...page.map(([id]) => id))
    const [id, at] = page[page.length - 1]
    cursor = { at, id }
    if (page.length < 17) break
  }
  const all = findMany(bans, { where: { licenseId: 'lic_a' }, orderBy: BAN_ORDER }).map((b) => b.id)
  assert.deepEqual(got, all)
  assert.equal(new Set(got).size, 300)
})

test('plan shape of a deep page with the proposed index: the OR keyset is an index scan with a filter, the row-value comparison an index condition', { skip }, () => {
  pg.run(`SET session_replication_role = replica;
DELETE FROM bans;
INSERT INTO bans (id, "licenseId", "playerId", reason, "detectionType", "bannedBy", "bannedAt")
  SELECT 'big' || g, 'licBig', 'p' || g, 'x', 'NoClip', 'Wails Anticheat', timestamp '2026-01-01' + (g % 40000) * interval '10 minutes' FROM generate_series(1, 40000) g;
CREATE INDEX bans_export_idx ON bans ("licenseId", "bannedAt", id);
ANALYZE bans;`, { db: 'panel' })
  const orForm = `SELECT * FROM bans WHERE "licenseId" = 'licBig' AND ("bannedAt" < '2026-05-01' OR ("bannedAt" = '2026-05-01' AND id < 'x')) ORDER BY "bannedAt" DESC, id DESC LIMIT 500`
  const rowForm = `SELECT * FROM bans WHERE "licenseId" = 'licBig' AND ("bannedAt", id) < ('2026-05-01', 'x') ORDER BY "bannedAt" DESC, id DESC LIMIT 500`
  const [orPlan, rowPlan] = pg.batch(['EXPLAIN (FORMAT JSON) ' + orForm, 'EXPLAIN (FORMAT JSON) ' + rowForm], { db: 'panel' })
  const walk = (plan, out = []) => { out.push(plan); (plan.Plans ?? []).forEach((c) => walk(c, out)); return out }
  const indexNode = (json) => walk(JSON.parse(json)[0].Plan).find((n) => n['Index Name'] === 'bans_export_idx')
  const or = indexNode(orPlan)
  const row = indexNode(rowPlan)
  assert.ok(or && row, 'both forms use the proposed index')
  assert.ok(or.Filter && !/ROW\(/i.test(or['Index Cond'] ?? ''), `the OR form keeps the keyset test as a filter: ${or['Index Cond']} / ${or.Filter}`)
  assert.match(row['Index Cond'], /ROW\("?bannedAt"?, id\) </i, 'the row-value form is an index condition')
  assert.ok(!row.Filter, 'and leaves nothing to filter')
})
