// Test support: synthetic ban/log rows, the Panel's real serializers, a small in-memory evaluator for the subset of
// Prisma `where` the export uses, and the same subset translated to SQL for SQLite (the independent oracle).
import { DatabaseSync } from 'node:sqlite'
import { importPanelModule } from '../../../tools/load-panel-module.mjs'

export const serialize = await importPanelModule('Panel/apps/server/src/serialize.ts')

export function rng(seed) {
  let s = seed >>> 0
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32)
}

const NAMES = ['Alex', '=HYPERLINK("http://x.test","a")', '+1+1', '-2+3', '@SUM(1,1)', 'Zoë, "the" Ünïcode', 'multi\nline', ' lead', 'trail ', 'ok', '\tTab', '漢字', 'a;b']
const DETECTIONS = ['NoClip', 'AimBot', 'SpeedHack', 'AntiNoCombatDamages', 'Manuell']
const ID_TYPES = ['LICENSE', 'STEAM', 'DISCORD', 'IP', 'HWID']

/** Database-shaped ban rows (what `db.ban.findMany({ include: { player, identifiers } })` returns). Timestamps repeat on purpose. */
export function makeBans(count, seed = 1, licenseId = 'lic_a') {
  const r = rng(seed)
  const base = Date.parse('2026-09-01T00:00:00Z')
  const rows = []
  for (let i = 0; i < count; i++) {
    const bannedAt = new Date(base + Math.floor(r() * 40) * 3_600_000) // few distinct hours: many ties
    const revoked = r() < 0.25
    const expires = r() < 0.3 ? new Date(bannedAt.getTime() + (r() < 0.5 ? 3_600_000 * 24 : 86_400_000 * 400)) : null
    rows.push({
      id: `ban_${String(i).padStart(4, '0')}`, licenseId, playerId: `ply_${i}`,
      reason: `SECRET-REASON-${i}: ${DETECTIONS[i % 5]} value ${Math.floor(r() * 99)}`,
      detectionType: DETECTIONS[i % 5], evidenceUrl: r() < 0.5 ? `https://panel.example/e/${i}` : null, ruleVersion: '0.4.51', evidenceHash: r() < 0.5 ? 'f'.repeat(64) : null,
      appealDiscordUrl: null, bannedAt, expiresAt: expires, bannedBy: r() < 0.8 ? 'Wails Anticheat' : 'Owner', revokedAt: revoked ? new Date(bannedAt.getTime() + 600_000) : null, revokedBy: revoked ? 'Owner' : null,
      player: { id: `ply_${i}`, licenseId, playerName: NAMES[Math.floor(r() * NAMES.length)], playerLicense: `license:L${i}`, firstJoin: bannedAt, lastJoin: bannedAt, playTimeSeconds: 0 },
      identifiers: ID_TYPES.filter(() => r() < 0.7).map((type) => ({ type, value: `${type.toLowerCase()}:SYNTH-${type}-${i}` })),
    })
  }
  return rows
}

export const makeLogs = (count, seed = 2, licenseId = 'lic_a') => {
  const r = rng(seed)
  const base = Date.parse('2026-09-01T00:00:00Z')
  const sev = ['info', 'warning', 'detection', 'critical']
  return Array.from({ length: count }, (_, i) => ({
    id: `log_${String(i).padStart(4, '0')}`, licenseId, severity: sev[Math.floor(r() * 4)], category: ['Join', 'NoClip', 'Console'][i % 3],
    message: `SECRET-DETAIL-${i} value ${Math.floor(r() * 99)}`, playerName: r() < 0.7 ? NAMES[Math.floor(r() * NAMES.length)] : null,
    createdAt: new Date(base + Math.floor(r() * 40) * 3_600_000),
  }))
}

// ------------------------------------------------------------------ in-memory evaluator
// The demo page uses this very module as its database; the oracle test below compares it with SQLite.
export { findMany, matches } from '../web/mock-db.js'
const iso = (v) => (v instanceof Date ? v.toISOString() : v)

// ------------------------------------------------------------------ the same subset as SQL
const q = (s) => `"${s}"`
export function toSql(where, params = []) {
  const parts = []
  for (const [key, cond] of Object.entries(where)) {
    if (key === 'AND') { parts.push(`(${cond.map((w) => toSql(w, params)).join(' AND ') || '1'})`); continue }
    if (key === 'OR') { parts.push(`(${cond.map((w) => toSql(w, params)).join(' OR ') || '0'})`); continue }
    if (cond === null) { parts.push(`${q(key)} IS NULL`); continue }
    if (typeof cond !== 'object') { params.push(cond); parts.push(`${q(key)} = ?`); continue }
    for (const [op, arg] of Object.entries(cond)) {
      if (op === 'equals') { params.push(arg); parts.push(`${q(key)} = ?`) }
      else if (op === 'in') { arg.forEach((a) => params.push(a)); parts.push(arg.length ? `${q(key)} IN (${arg.map(() => '?').join(',')})` : '0') }
      else if (op === 'not') { if (arg === null) parts.push(`${q(key)} IS NOT NULL`); else { params.push(arg); parts.push(`(${q(key)} IS NOT NULL AND ${q(key)} <> ?)`) } }
      else { params.push(arg); parts.push(`${q(key)} ${{ gt: '>', gte: '>=', lt: '<', lte: '<=' }[op]} ?`) }
    }
  }
  return parts.length ? parts.join(' AND ') : '1'
}
export function sqliteTable(name, rows, columns) {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE ${q(name)} (${columns.map(q).join(', ')})`)
  const insert = db.prepare(`INSERT INTO ${q(name)} VALUES (${columns.map(() => '?').join(',')})`)
  for (const r of rows) insert.run(...columns.map((c) => { const v = iso(r[c]); return v === undefined ? null : v }))
  return {
    db,
    findMany({ where = {}, orderBy = [], take } = {}) {
      const params = []
      const sql = `SELECT ${q('id')} FROM ${q(name)} WHERE ${toSql(where, params)}${orderBy.length ? ` ORDER BY ${orderBy.map((o) => { const [k, d] = Object.entries(o)[0]; return `${q(k)} ${d.toUpperCase()}` }).join(', ')}` : ''}${take === undefined ? '' : ` LIMIT ${take}`}`
      return db.prepare(sql).all(...params).map((r) => r.id)
    },
  }
}
