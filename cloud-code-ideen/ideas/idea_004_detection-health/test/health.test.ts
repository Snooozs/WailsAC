import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { detectionHealth, fleetHealth, wilson, MIN_BANS_TO_JUDGE, type BanRow } from '../src/health.ts'
import { SQLITE } from '../src/query.ts'
// @ts-expect-error plain .mjs helper
import { importPanelModule } from '../../../tools/load-panel-module.mjs'

const NOW = '2026-10-22T12:00:00.000Z'
const iso = (hoursAgo: number) => new Date(Date.parse(NOW) - hoursAgo * 3_600_000).toISOString()
const ban = (over: Partial<BanRow> & { hoursAgo?: number; revokedAfterHours?: number }): BanRow => {
  const hoursAgo = over.hoursAgo ?? 10
  return {
    playerId: over.playerId ?? `p${Math.random()}`,
    detectionType: over.detectionType ?? 'NoClip',
    bannedAt: over.bannedAt ?? iso(hoursAgo),
    revokedAt: over.revokedAt !== undefined ? over.revokedAt : over.revokedAfterHours !== undefined ? new Date(Date.parse(iso(hoursAgo)) + over.revokedAfterHours * 3_600_000).toISOString() : null,
    expiresAt: over.expiresAt ?? null,
    hadEvidence: over.hadEvidence ?? true,
  }
}
const health = (rows: BanRow[], extra = {}) => detectionHealth(rows, { now: NOW, ...extra })
const near = (actual: number, expected: number, tolerance = 0.0006) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected}`)

test('wilson interval matches published reference values', () => {
  const half = wilson(5, 10)
  near(half.low, 0.2366); near(half.high, 0.7634)
  const none = wilson(0, 10)
  near(none.low, 0); near(none.high, 0.2775)
  const one = wilson(1, 2)
  near(one.low, 0.0945); near(one.high, 0.9055)
  assert.deepEqual(wilson(0, 0), { value: 0, low: 0, high: 1 })
  const all = wilson(10, 10)
  near(all.high, 1); near(all.low, 0.7225)
})

test('wilson property: low <= value <= high, all within [0,1], interval narrows with n', () => {
  for (let n = 1; n <= 200; n++) for (const k of [0, 1, Math.floor(n / 2), n - 1, n]) {
    if (k < 0 || k > n) continue
    const w = wilson(k, n)
    assert.ok(w.low >= 0 && w.high <= 1 && w.low <= w.value + 1e-12 && w.value <= w.high + 1e-12, `${k}/${n}`)
  }
  assert.ok(wilson(50, 100).high - wilson(50, 100).low < wilson(5, 10).high - wilson(5, 10).low)
})

test('a hand-checked scenario: counts, quick revokes, median, evidence, players', () => {
  const rows = [
    ban({ playerId: 'a', revokedAfterHours: 1 }),
    ban({ playerId: 'b', revokedAfterHours: 5 }),
    ban({ playerId: 'c', revokedAfterHours: 30, hoursAgo: 100 }),
    ban({ playerId: 'd' }),
    ban({ playerId: 'd', hoursAgo: 20, hadEvidence: false }),
    ban({ playerId: 'e', expiresAt: iso(1), hoursAgo: 40 }),
  ]
  const [row] = health(rows)
  assert.deepEqual(
    { total: row.total, active: row.active, revoked: row.revoked, expired: row.expired, quick: row.quickRevoked, players: row.distinctPlayers, noEvidence: row.withoutEvidence, median: row.medianHoursToRevoke },
    { total: 6, active: 2, revoked: 3, expired: 1, quick: 2, players: 5, noEvidence: 1, median: 5 },
  )
})

test('the review threshold depends on the sample size: 3 of 5 quick revokes is a signal, 2 of 5 is not', () => {
  const make = (quick: number, n: number) => [...Array.from({ length: quick }, () => ban({ revokedAfterHours: 2 })), ...Array.from({ length: n - quick }, () => ban({}))]
  assert.equal(health(make(2, 5))[0].attention, 'ok')
  assert.equal(health(make(3, 5))[0].attention, 'review')
  assert.equal(health(make(4, 10))[0].attention, 'ok')
  assert.equal(health(make(5, 10))[0].attention, 'review')
  assert.equal(health(make(3, 4))[0].attention, 'insufficient-data', `below ${MIN_BANS_TO_JUDGE} bans nothing is judged, even at 75 %`)
  assert.match(health(make(3, 4))[0].reason, /at least 5 are needed/)
  // slow revokes are "watch", not "review"
  const slow = Array.from({ length: 6 }, () => ban({ revokedAfterHours: 200, hoursAgo: 300 }))
  assert.equal(health(slow, { windowDays: 30 })[0].attention, 'watch')
})

test('window, exclusions and data anomalies', () => {
  const windowDays = 30
  const rows = [
    ban({ detectionType: 'A', hoursAgo: windowDays * 24 }),          // exactly at the start: included
    ban({ detectionType: 'A', hoursAgo: windowDays * 24 + 0.01 }),    // just before: excluded
    ban({ detectionType: 'A', hoursAgo: -1 }),                        // in the future: excluded
    ban({ detectionType: 'Manuell', hoursAgo: 5 }),                   // owner-made: excluded by default
    ban({ detectionType: 'B', bannedAt: 'garbage' }),                 // unreadable: skipped
    ban({ detectionType: 'C', hoursAgo: 10, revokedAt: iso(20) }),    // revoked before it was banned
  ]
  const result = health(rows, { windowDays })
  assert.deepEqual(result.map((r) => [r.detectionType, r.total]).sort(), [['A', 1], ['C', 1]])
  const c = result.find((r) => r.detectionType === 'C')!
  assert.deepEqual([c.revoked, c.quickRevoked, c.medianHoursToRevoke], [1, 0, null], 'a revoke before the ban counts as revoked but is never "quick" and has no duration')
  assert.deepEqual(health(rows, { windowDays, excludeTypes: [] }).map((r) => r.detectionType).sort(), ['A', 'C', 'Manuell'])
  assert.deepEqual(health([]), [])
  assert.deepEqual(health([ban({ detectionType: 'Manuell' })]), [])
})

test('weekly buckets: newest week last, boundary at exactly seven days', () => {
  const rows = [ban({ hoursAgo: 0 }), ban({ hoursAgo: 167.9 }), ban({ hoursAgo: 168 }), ban({ hoursAgo: 24 * 7 * 7 + 1 })]
  const [row] = health(rows, { windowDays: 100, weeks: 8 })
  // 0 h and 167.9 h are this week; exactly 168 h is last week; 1177 h (7 weeks and 1 h) is the oldest of eight buckets
  assert.deepEqual(row.weekly, [1, 0, 0, 0, 0, 0, 1, 2])
  assert.equal(row.weekly.reduce((a, b) => a + b, 0), 4)
})

test('beta and enabled flags come from the production list and the license configuration', async () => {
  const types = await importPanelModule('Panel/packages/types/src/index.ts')
  const rows = [ban({ detectionType: 'AntiNoCombatDamages' }), ban({ detectionType: 'NoClip' })]
  const result = health(rows, { unverified: types.UNVERIFIED_DETECTIONS, configuration: { NoClip: true, AntiNoCombatDamages: false } })
  const byType = Object.fromEntries(result.map((r) => [r.detectionType, r]))
  assert.deepEqual([byType.AntiNoCombatDamages.beta, byType.AntiNoCombatDamages.enabled, byType.NoClip.beta, byType.NoClip.enabled], [true, false, false, true])
  assert.equal(health(rows)[0].enabled, undefined, 'unknown configuration stays unknown')
})

test('invariants hold on random data and every ratio is a valid interval', () => {
  let s = 4242
  const rand = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  for (let round = 0; round < 100; round++) {
    const rows = Array.from({ length: Math.floor(rand() * 120) }, () => ban({
      detectionType: ['A', 'B', 'C', 'Manuell'][Math.floor(rand() * 4)],
      playerId: `p${Math.floor(rand() * 30)}`,
      hoursAgo: rand() * 24 * 40,
      revokedAfterHours: rand() < 0.3 ? rand() * 80 - 5 : undefined,
      expiresAt: rand() < 0.1 ? iso(rand() * 100 - 50) : null,
      hadEvidence: rand() < 0.7,
    }))
    for (const row of health(rows, { windowDays: 30 })) {
      assert.equal(row.active + row.revoked + row.expired, row.total)
      assert.ok(row.quickRevoked <= row.revoked && row.revoked <= row.total && row.distinctPlayers <= row.total)
      for (const ratio of [row.revokedRatio, row.quickRatio]) assert.ok(0 <= ratio.low && ratio.low <= ratio.value + 1e-12 && ratio.value <= ratio.high + 1e-12 && ratio.high <= 1)
      assert.ok(row.weekly.reduce((a, b) => a + b, 0) <= row.total)
    }
  }
})

// ---- differential test: the SQL aggregation and the TypeScript implementation agree -------------------------

test('SQLite aggregation equals detectionHealth on random data, including other licenses, anomalies and exact boundaries', () => {
  let s = 20261022
  const rand = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  const second = (hoursAgo: number) => new Date(Math.round((Date.parse(NOW) - hoursAgo * 3_600_000) / 1000) * 1000).toISOString()
  let compared = 0
  for (let round = 0; round < 60; round++) {
    const db = new DatabaseSync(':memory:')
    db.exec('create table bans(licenseId text, playerId text, detectionType text, bannedAt text, revokedAt text, expiresAt text, evidenceUrl text)')
    const insert = db.prepare('insert into bans values (?,?,?,?,?,?,?)')
    const mine: BanRow[] = []
    const count = Math.floor(rand() * 150)
    for (let i = 0; i < count; i++) {
      const licenseId = rand() < 0.8 ? 'lic' : 'other'
      const hoursAgo = Math.floor(rand() * 24 * 45)
      const bannedAt = second(hoursAgo)
      const revokeKind = rand()
      // exact 24 h and 23:59:59 cases sit right on the "quick" boundary
      const revokedAt = revokeKind < 0.15 ? second(hoursAgo - 24) : revokeKind < 0.2 ? new Date(Date.parse(bannedAt) + 86_399_000).toISOString() : revokeKind < 0.35 ? second(hoursAgo - Math.floor(rand() * 200)) : revokeKind < 0.4 ? second(hoursAgo + 3) : null
      const expiresAt = rand() < 0.15 ? second(Math.floor(rand() * 200) - 100) : null
      const detectionType = ['NoClip', 'AntiX', 'Teleport', 'Manuell'][Math.floor(rand() * 4)]
      const playerId = `p${Math.floor(rand() * 25)}`
      const evidenceUrl = rand() < 0.6 ? 'u' : null
      insert.run(licenseId, playerId, detectionType, bannedAt, revokedAt, expiresAt, evidenceUrl)
      if (licenseId === 'lic') mine.push({ playerId, detectionType, bannedAt, revokedAt, expiresAt, hadEvidence: evidenceUrl !== null })
    }
    const windowDays = 30
    const from = new Date(Date.parse(NOW) - windowDays * 86_400_000).toISOString()
    const sql = db.prepare(SQLITE).all({ licenseId: 'lic', from, now: NOW }) as Record<string, number | string>[]
    const ts = health(mine, { windowDays })
    assert.equal(sql.length, ts.length, `round ${round}: group count`)
    for (const row of ts) {
      const reference = sql.find((r) => r.detectionType === row.detectionType)
      assert.ok(reference, `round ${round}: ${row.detectionType} missing in SQL`)
      assert.deepEqual(
        { total: row.total, revoked: row.revoked, expired: row.expired, quick: row.quickRevoked, players: row.distinctPlayers, noEvidence: row.withoutEvidence },
        { total: Number(reference.total), revoked: Number(reference.revoked), expired: Number(reference.expired), quick: Number(reference.quick_revoked), players: Number(reference.distinct_players), noEvidence: Number(reference.without_evidence) },
        `round ${round} ${row.detectionType}`,
      )
      compared++
    }
    db.close()
  }
  assert.ok(compared > 100, `only ${compared} groups compared`)
})

// ---- fleet view -------------------------------------------------------------------------------------------------

test('fleet view aggregates counts across licenses and exposes no identifiers', () => {
  const noisy = (n: number) => Array.from({ length: n }, (_, i) => ban({ detectionType: 'AntiX', playerId: `secret-${i}`, revokedAfterHours: 2 }))
  const calm = Array.from({ length: 6 }, (_, i) => ban({ detectionType: 'AntiX', playerId: `secret-c${i}` }))
  const fleet = fleetHealth([noisy(3), noisy(2), calm], { now: NOW })
  assert.equal(fleet.length, 1)
  const row = fleet[0]
  assert.deepEqual({ licenses: row.licenses, withQuick: row.licensesWithQuickRevoke, total: row.total, quick: row.quickRevoked }, { licenses: 3, withQuick: 2, total: 11, quick: 5 })
  assert.equal(row.attention, 'review')
  const json = JSON.stringify(fleet)
  assert.ok(!json.includes('secret-'), 'player ids never appear in the fleet view')
  assert.deepEqual(Object.keys(row).sort(), ['attention', 'beta', 'detectionType', 'licenses', 'licensesWithQuickRevoke', 'quickRatio', 'quickRevoked', 'revoked', 'total'])
})

test('one noisy license alone does not make a fleet signal', () => {
  const one = Array.from({ length: 8 }, (_, i) => ban({ detectionType: 'AntiX', playerId: `p${i}`, revokedAfterHours: 1 }))
  const fleet = fleetHealth([one], { now: NOW })
  assert.notEqual(fleet[0].attention, 'review')
  assert.equal(fleetHealth([], { now: NOW }).length, 0)
})
