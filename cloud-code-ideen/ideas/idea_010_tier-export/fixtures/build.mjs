// Builds the demo data: invented ban and log rows run through the REAL production serializers for both viewer tiers.
// Names include spreadsheet formulas on purpose: player names are chosen by the player.
// Usage: node fixtures/build.mjs
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeBans, makeLogs, serialize } from '../test/support.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const bans = makeBans(400, 4242, 'lic_demo')
const logs = makeLogs(600, 4243, 'lic_demo')
const data = {
  note: 'Invented data. Shapes and per-tier redaction come from Panel/apps/server/src/serialize.ts.',
  now: '2026-10-22T12:00:00.000Z',
  server: { id: 'lic_demo', name: 'Demo Server: Los Santos / Roleplay' },
  bans: { admin: bans.map((b) => serialize.serializeBan(b, true)), member: bans.map((b) => serialize.serializeBan(b, false)) },
  logs: { admin: logs.map((l) => serialize.serializeLog(l, true)), member: logs.map((l) => serialize.serializeLog(l, false)) },
}
writeFileSync(join(here, 'data.json'), `${JSON.stringify(data)}\n`)
console.log(`wrote ${data.bans.admin.length} bans and ${data.logs.admin.length} logs for two tiers`)
