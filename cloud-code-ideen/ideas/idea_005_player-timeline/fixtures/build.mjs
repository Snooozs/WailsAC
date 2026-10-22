// Generates API-shaped fixtures by running synthetic database rows through the REAL production
// serializers (Panel/apps/server/src/serialize.ts, read-only). The data is invented; the shapes and
// the redaction for each viewer tier are production behaviour.
// Usage: node fixtures/build.mjs   (rewrites player-admin.json and player-member.json)
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importPanelModule } from '../../../tools/load-panel-module.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const serialize = await importPanelModule('Panel/apps/server/src/serialize.ts')
const types = await importPanelModule('Panel/packages/types/src/index.ts')

const d = (iso) => new Date(iso)
const DAY = '2026-10-18'
const dbPlayer = {
  id: 'ply_alex', licenseId: 'lic_demo', playerName: 'Alex Example', playerLicense: 'license:SYNTHETIC0001',
  firstJoin: d('2026-10-01T18:02:11Z'), lastJoin: d(`${DAY}T21:40:00Z`), playTimeSeconds: 50_700,
}
const dbIdentifiers = [
  { type: 'LICENSE', value: 'license:SYNTHETIC0001', firstSeenAt: d('2026-10-01T18:02:11Z'), lastSeenAt: d(`${DAY}T21:40:00Z`), seenCount: 14, isCurrent: true },
  { type: 'STEAM', value: 'steam:SYNTH0001', firstSeenAt: d('2026-10-01T18:02:12Z'), lastSeenAt: d(`${DAY}T21:40:00Z`), seenCount: 14, isCurrent: true },
  { type: 'DISCORD', value: 'discord:100000000000000001', firstSeenAt: d('2026-10-01T18:02:12Z'), lastSeenAt: d(`${DAY}T21:40:00Z`), seenCount: 14, isCurrent: true },
  { type: 'HWID', value: 'hwid:SYNTHHW-A', firstSeenAt: d('2026-10-01T18:02:13Z'), lastSeenAt: d('2026-10-12T20:00:00Z'), seenCount: 9, isCurrent: false },
  { type: 'HWID', value: 'hwid:SYNTHHW-B', firstSeenAt: d('2026-10-13T19:31:00Z'), lastSeenAt: d(`${DAY}T21:40:00Z`), seenCount: 5, isCurrent: true },
]
const banIds = [{ type: 'LICENSE', value: 'license:SYNTHETIC0001' }, { type: 'STEAM', value: 'steam:SYNTH0001' }, { type: 'HWID', value: 'hwid:SYNTHHW-A' }]
const dbBans = [
  { id: 'ban_1', licenseId: 'lic_demo', playerId: 'ply_alex', reason: 'AntiNoCombatDamages: bullet proof active for 12s (confirm 3/3)', detectionType: 'AntiNoCombatDamages', evidenceUrl: null, ruleVersion: '0.4.51', evidenceHash: null, appealDiscordUrl: null, bannedAt: d('2026-10-12T20:41:30Z'), expiresAt: null, bannedBy: 'Wails Anticheat', revokedAt: d('2026-10-12T22:05:00Z'), revokedBy: 'ServerOwner', identifiers: banIds.map((i) => ({ ...i })), player: dbPlayer },
  { id: 'ban_2', licenseId: 'lic_demo', playerId: 'ply_alex', reason: 'NoClip: vertical rate 31 m/s without grant', detectionType: 'NoClip', evidenceUrl: 'https://panel.example/api/licenses/lic_demo/evidence/1760000000-1-1', ruleVersion: '0.4.51', evidenceHash: 'a'.repeat(64), appealDiscordUrl: null, bannedAt: d(`${DAY}T21:31:10Z`), expiresAt: null, bannedBy: 'Wails Anticheat', revokedAt: null, revokedBy: null, identifiers: banIds.map((i) => ({ ...i })), player: dbPlayer },
]
const dbLogs = [
  { id: 'log_1', licenseId: 'lic_demo', severity: 'detection', category: 'NoClip', message: 'vertical-rate 31.2 m/s (sample 1/3)', playerName: 'Alex Example', createdAt: d(`${DAY}T21:29:40Z`) },
  { id: 'log_2', licenseId: 'lic_demo', severity: 'detection', category: 'NoClip', message: 'vertical-rate 29.8 m/s (sample 2/3)', playerName: 'Alex Example', createdAt: d(`${DAY}T21:30:20Z`) },
  { id: 'log_3', licenseId: 'lic_demo', severity: 'warning', category: 'Connection', message: 'ping spike 480 ms', playerName: 'Alex Example', createdAt: d(`${DAY}T21:25:00Z`) },
  { id: 'log_4', licenseId: 'lic_demo', severity: 'critical', category: 'AntiNoCombatDamages', message: 'proof flags changed', playerName: 'Alex Example', createdAt: d('2026-10-12T20:41:00Z') },
  { id: 'log_5', licenseId: 'lic_demo', severity: 'info', category: 'Join', message: 'connected', playerName: 'Alex Example', createdAt: d(`${DAY}T21:00:00Z`) },
]
const dbSessions = [
  { id: 's1', joinedAt: '2026-10-01T18:02:11Z', leftAt: '2026-10-01T22:30:00Z', durationSeconds: 16_069, dropReason: 'Exiting' },
  { id: 's2', joinedAt: '2026-10-12T19:00:00Z', leftAt: '2026-10-12T20:41:40Z', durationSeconds: 6_100, dropReason: 'Banned by Wails' },
  { id: 's3', joinedAt: '2026-10-12T22:10:00Z', leftAt: '2026-10-13T01:00:00Z', durationSeconds: 10_200, dropReason: 'Exiting' },
  { id: 's4', joinedAt: '2026-10-13T19:31:00Z', leftAt: '2026-10-13T23:50:00Z', durationSeconds: 15_540, dropReason: 'Exiting' },
  { id: 's5', joinedAt: `${DAY}T21:00:00Z`, leftAt: `${DAY}T21:31:12Z`, durationSeconds: 1_872, dropReason: 'Banned by Wails' },
  { id: 's6', joinedAt: `${DAY}T21:40:00Z`, leftAt: null, durationSeconds: null, dropReason: null },
]
const dbAudit = [
  { id: 'a1', action: 'DELETE /api/bans/ban_1', actorName: 'ServerOwner', statusCode: 204, targetType: 'bans', targetId: 'ban_1', createdAt: '2026-10-12T22:05:00Z' },
]
const dbPlayerWithRel = { ...dbPlayer, identifiers: dbIdentifiers, bans: [{ id: 'ban_2' }] }

function build(tier) {
  const adminTier = tier === 'admin'
  return {
    viewer: tier,
    input: {
      player: serialize.serializePlayer(dbPlayerWithRel),
      sessions: dbSessions,
      bans: dbBans.map((ban) => serialize.serializeBan(ban, adminTier)),
      logs: dbLogs.map((log) => serialize.serializeLog(log, adminTier)),
      namesakes: 0,
      audit: adminTier ? dbAudit : [],
      unverifiedDetections: [...types.UNVERIFIED_DETECTIONS],
      liveNow: true,
      now: `${DAY}T21:55:00Z`,
    },
  }
}

for (const tier of ['admin', 'member']) writeFileSync(join(here, `player-${tier}.json`), `${JSON.stringify(build(tier), null, 2)}\n`)
console.log('wrote player-admin.json and player-member.json')
