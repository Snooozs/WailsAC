// Builds the demo data: invented license rows run through the REAL production serializer (serializeLicense), so the shape
// is the one the dashboard receives. The trial licenses end at the real campaign end (AGENTS.md: 2026-10-31T23:59:59+01:00).
// Usage: node fixtures/build.mjs
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importPanelModule } from '../../../tools/load-panel-module.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const serialize = await importPanelModule('Panel/apps/server/src/serialize.ts')
const NOW = Date.parse('2026-10-22T12:00:00.000Z')
const DAY = 86_400_000
const TRIAL_END = Date.parse('2026-10-31T23:59:59+01:00')
const row = (id, serverName, licenseType, expiresAt, extra = {}) => ({
  id, licenseKey: 'secret-key', serverName, serverIp: `203.0.113.${id.length + 10}`, bannerUrl: null, appealDiscordUrl: null, licenseType,
  expiresAt: expiresAt === null ? null : new Date(expiresAt), isBanned: false, banReason: null, gameplayProofEnabled: true, policyRevision: 1,
  createdAt: new Date(NOW - 60 * DAY), ...extra,
})
const licenses = [
  row('lic_trial_a', 'Los Santos Roleplay', 'TRIAL', TRIAL_END),
  row('lic_trial_b', 'Vinewood Streets', 'TRIAL', TRIAL_END),
  row('lic_pro', 'Sandy Shores Racing', 'PRO', NOW + 12 * DAY),
  row('lic_warning', 'Paleto Bay Survival', 'BASIC', NOW + 5 * DAY + 3 * 3_600_000),
  row('lic_urgent', 'Grapeseed Freeroam', 'BASIC', NOW + 20 * 3_600_000),
  row('lic_expired', 'Mirror Park Heists', 'BASIC', NOW - 2 * DAY),
  row('lic_old', 'Chumash Cruisers', 'BASIC', NOW - 30 * DAY),
  row('lic_far', 'Del Perro Pier', 'PRO', NOW + 200 * DAY),
  row('lic_lifetime', 'Mount Chiliad Mods', 'LIFETIME', null),
  row('lic_banned', 'Banned Server', 'BASIC', NOW + 2 * DAY, { isBanned: true, banReason: 'x' }),
  row('lic_hostile', '@everyone <b>bold</b> [x](http://evil.example) ‮evil', 'BASIC', NOW + 6 * DAY),
]
const data = {
  note: 'Invented data. Shape from serializeLicense in Panel/apps/server/src/serialize.ts.',
  now: new Date(NOW).toISOString(),
  trialCampaignEnd: new Date(TRIAL_END).toISOString(),
  licenses: licenses.map((l) => serialize.serializeLicense(l)),
}
writeFileSync(join(here, 'data.json'), `${JSON.stringify(data)}\n`)
console.log(`wrote ${data.licenses.length} licenses`)
