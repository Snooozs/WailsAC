// The PostgreSQL text of the aggregation, run on a real PostgreSQL 16 against the REAL bans table (built from the 44 real
// migrations) and compared with the TypeScript implementation, the median included (SQLite has no percentile_cont).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { detectionHealth } from '../src/health.ts'
import { POSTGRES } from '../src/query.ts'
import { postgresAvailable, startTempPostgres } from '../../../tools/tmp-postgres.mjs'

const migrations = join(new URL('../../../../Panel/packages/database/prisma/migrations', import.meta.url).pathname)
const skip = (!postgresAvailable() && 'no local PostgreSQL server') || (!readdirSyncSafe(migrations) && 'Panel migrations not found')
function readdirSyncSafe(dir) { try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() } catch { return null } }

let pg = null
before(async () => {
  if (skip) return
  pg = await startTempPostgres()
  pg.createDb('panel')
  for (const name of readdirSyncSafe(migrations)) pg.run(readFileSync(join(migrations, name, 'migration.sql'), 'utf8'), { db: 'panel' })
})
after(() => pg?.stop())

const NOW = '2026-10-22T12:00:00.000Z'
const literal = (s) => `'${s}'`

test('PostgreSQL text equals detectionHealth on random data in the real bans table: counts, expired, quick, players, evidence and the median', { skip }, () => {
  let s = 20261022
  const rand = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  const second = (hoursAgo) => new Date(Math.round((Date.parse(NOW) - hoursAgo * 3_600_000) / 1000) * 1000).toISOString()
  const sqlTime = (iso) => (iso === null ? 'NULL' : `'${iso.replace('T', ' ').replace('Z', '')}'`)
  let compared = 0
  let withMedian = 0
  for (let round = 0; round < 60; round++) {
    const mine = []
    const values = []
    const count = Math.floor(rand() * 150)
    for (let i = 0; i < count; i++) {
      const licenseId = rand() < 0.8 ? 'lic' : 'other'
      const hoursAgo = Math.floor(rand() * 24 * 45)
      const bannedAt = second(hoursAgo)
      const kind = rand()
      const revokedAt = kind < 0.15 ? second(hoursAgo - 24) : kind < 0.2 ? new Date(Date.parse(bannedAt) + 86_399_000).toISOString() : kind < 0.35 ? second(hoursAgo - Math.floor(rand() * 200)) : kind < 0.4 ? second(hoursAgo + 3) : null
      const expiresAt = rand() < 0.15 ? second(Math.floor(rand() * 200) - 100) : null
      const detectionType = ['NoClip', 'AntiX', 'Teleport', 'Manuell'][Math.floor(rand() * 4)]
      const playerId = `p${Math.floor(rand() * 25)}`
      const evidenceUrl = rand() < 0.6 ? 'u' : null
      values.push(`('b${i}', ${literal(licenseId)}, ${literal(playerId)}, 'r', ${literal(detectionType)}, ${evidenceUrl ? literal(evidenceUrl) : 'NULL'}, 'Wails Anticheat', ${sqlTime(bannedAt)}, ${sqlTime(expiresAt)}, ${sqlTime(revokedAt)})`)
      if (licenseId === 'lic') mine.push({ playerId, detectionType, bannedAt, revokedAt, expiresAt, hadEvidence: evidenceUrl !== null })
    }
    const windowDays = 30
    const from = new Date(Date.parse(NOW) - windowDays * 86_400_000).toISOString()
    const query = POSTGRES.replace('$1', literal('lic')).replace(/\$2/g, sqlTime(from)).replace(/\$3/g, sqlTime(NOW))
    const out = pg.run(`SET session_replication_role = replica;
DELETE FROM bans;
${values.length ? `INSERT INTO bans (id, "licenseId", "playerId", reason, "detectionType", "evidenceUrl", "bannedBy", "bannedAt", "expiresAt", "revokedAt") VALUES ${values.join(',')};` : ''}
SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (${query}) t;`, { db: 'panel' }).trim().split('\n').pop()
    const sql = JSON.parse(out)
    const ts = detectionHealth(mine, { now: NOW, windowDays })
    assert.equal(sql.length, ts.length, `round ${round}: group count`)
    for (const row of ts) {
      const reference = sql.find((r) => r.detectionType === row.detectionType)
      assert.ok(reference, `round ${round}: ${row.detectionType} missing in SQL`)
      assert.deepEqual(
        { total: row.total, revoked: row.revoked, expired: row.expired, quick: row.quickRevoked, players: row.distinctPlayers, noEvidence: row.withoutEvidence },
        { total: Number(reference.total), revoked: Number(reference.revoked), expired: Number(reference.expired), quick: Number(reference.quick_revoked), players: Number(reference.distinct_players), noEvidence: Number(reference.without_evidence) },
        `round ${round} ${row.detectionType}`,
      )
      if (row.medianHoursToRevoke === null) assert.equal(reference.median_hours_to_revoke, null, `round ${round} ${row.detectionType}: median is absent without revokes`)
      else {
        withMedian++
        assert.ok(Math.abs(row.medianHoursToRevoke - Number(reference.median_hours_to_revoke)) < 1e-6, `round ${round} ${row.detectionType}: median ${row.medianHoursToRevoke} vs ${reference.median_hours_to_revoke}`)
      }
      compared++
    }
  }
  assert.ok(compared > 100, `only ${compared} groups compared`)
  assert.ok(withMedian > 60, `only ${withMedian} medians compared`)
})

test('the PostgreSQL text can use an index of the real bans table (EXPLAIN on the real schema)', { skip }, () => {
  const query = POSTGRES.replace('$1', literal('lic')).replace(/\$2/g, "'2026-09-22 12:00:00'").replace(/\$3/g, "'2026-10-22 12:00:00'")
  const plan = pg.run(`SET enable_seqscan = off; EXPLAIN ${query}`, { db: 'panel' })
  assert.match(plan, /Index (Only )?Scan|Bitmap Index Scan/, plan)
  assert.match(plan, /licenseId/, 'the license filter leads an index of bans')
})
