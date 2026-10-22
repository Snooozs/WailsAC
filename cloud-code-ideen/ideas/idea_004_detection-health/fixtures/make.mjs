// Generates synthetic ban rows (no real data) with deliberate patterns, deterministically.
// Usage: node fixtures/make.mjs
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importPanelModule } from '../../../tools/load-panel-module.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const types = await importPanelModule('Panel/packages/types/src/index.ts')
const NOW = '2026-10-22T12:00:00.000Z'
let seed = 1022
const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
const hoursAgoIso = (h) => new Date(Math.round((Date.parse(NOW) - h * 3_600_000) / 1000) * 1000).toISOString()

// [type, bans, share revoked quickly, share revoked slowly, share evidence]
const PATTERNS = [
  ['NoClip', 40, 0.03, 0.02, 0.85],
  ['Teleport', 25, 0.0, 0.04, 0.8],
  ['AntiNoCombatDamages', 14, 0.7, 0.1, 0.0],
  ['AntiReplicatedPlayerFlags', 7, 0.1, 0.45, 0.1],
  ['AntiVehicleModifications', 12, 0.25, 0.08, 0.5],
  ['SpeedHack', 4, 0.0, 0.0, 0.9],
  ['Manuell', 20, 0.1, 0.0, 0.0],
]

function licenseRows(scale = 1, noisy = true) {
  const rows = []
  let player = 0
  for (const [detectionType, count, quick, slow, evidence] of PATTERNS) {
    const n = Math.max(1, Math.round(count * scale))
    for (let i = 0; i < n; i++) {
      const hoursAgo = rand() * 24 * 58
      const bannedAt = hoursAgoIso(hoursAgo)
      const r = rand()
      const q = noisy ? quick : quick / 4
      let revokedAt = null
      if (r < q) revokedAt = hoursAgoIso(hoursAgo - (0.5 + rand() * 20))
      else if (r < q + slow) revokedAt = hoursAgoIso(hoursAgo - (30 + rand() * 120))
      if (revokedAt && Date.parse(revokedAt) > Date.parse(NOW)) revokedAt = null
      rows.push({ playerId: `p${player++ % 60}`, detectionType, bannedAt, revokedAt, expiresAt: null, hadEvidence: rand() < evidence })
    }
  }
  return rows
}

const configuration = { NoClip: true, Teleport: true, AntiNoCombatDamages: true, AntiReplicatedPlayerFlags: true, AntiVehicleModifications: false, SpeedHack: true }
const fleet = Array.from({ length: 12 }, (_, i) => licenseRows(0.4 + (i % 4) * 0.2, i % 3 !== 0))
writeFileSync(join(here, 'bans.json'), `${JSON.stringify({ now: NOW, unverified: types.UNVERIFIED_DETECTIONS, configuration, rows: licenseRows(1, true), fleet }, null, 1)}\n`)
console.log('wrote bans.json')
