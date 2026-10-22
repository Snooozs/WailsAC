// Builds fixtures/story.json: five days of configuration saves on one synthetic server.
// The audit rows come out of the REAL discordAuditMiddleware and the stored state out of the real normalisation
// (test/support.mjs), so the page is fed what the ledger really holds, including its redactions and cuts.
// Usage: node fixtures/build.mjs
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { auditRow, helpers, serverSave, types, URL_FOR } from '../test/support.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const LICENSE = 'lic_demo'
const OWNER = { id: 'u_owner', username: 'olivia', isAdmin: false }
const MEMBER = { id: 'u_member', username: 'mark', isAdmin: false }
const STAFF = { id: 'u_staff', username: 'sam', isAdmin: true }
const clone = (v) => JSON.parse(JSON.stringify(v))
const rows = []
let db = { configuration: null, settings: null }
let n = 0

const view = () => ({ configuration: clone(helpers.withConfigurationDefaults(db.configuration ?? {})), settings: clone(helpers.withSettingsDefaults(db.settings ?? {})) })

async function save(at, actor, route, edit, base = view()) {
  const { configuration, settings } = base
  if (typeof edit === 'function') edit({ configuration, settings, policy: settings.LegacyDetectionPolicy })
  const body = route === 'allowed-countries' ? { countries: edit } : route === 'policy' ? { configuration, settings } : route === 'configuration' ? configuration : settings
  const result = serverSave(db, { route, body, actor, ownerId: OWNER.id })
  const [method, url] = URL_FOR[route]
  rows.push(await auditRow({ id: `evt_${String(++n).padStart(3, '0')}`, method, url: url(LICENSE), actor, body, status: result ? 200 : 400, at }))
  if (result) db = result
}

await save('2026-10-19T09:00:00.000Z', OWNER, 'policy')
await save('2026-10-19T09:20:00.000Z', OWNER, 'policy', ({ settings }) => { settings.BanMessage = 'You were banned. Appeal at discord.example/appeal'; settings.TeleportDetectionThreshold = 3 })
await save('2026-10-19T18:02:00.000Z', MEMBER, 'policy', ({ configuration }) => { configuration.AntiNoCombatDamages = true; configuration.AntiNoRecoil = true })
await save('2026-10-19T18:05:00.000Z', MEMBER, 'policy', ({ settings }) => { settings.IgnoredScripts = ['my_menu_resource']; settings.DevMode = true; settings.CommandPrefix = '/' })
await save('2026-10-20T09:40:00.000Z', OWNER, 'settings', ({ settings }) => {
  settings.BypassGroups = [{ kind: 'group', name: 'Staff', enabled: true, identifiers: ['license:demo1', 'license:demo2', 'license:demo3'], aceObjects: [], detections: ['NoClip', 'Teleport'], allDetections: false }]
})
const stale = view()                                                                   // the owner opens the page at 10:00 ...
await save('2026-10-20T10:10:00.000Z', MEMBER, 'configuration', ({ configuration }) => { configuration.AntiNoCombatDamages = false })
await save('2026-10-20T10:30:00.000Z', OWNER, 'policy', ({ settings }) => { settings.BanHologram = false }, stale)   // ... and saves at 10:30
await save('2026-10-20T14:00:00.000Z', MEMBER, 'policy', ({ policy }) => { policy.FreeCamWhitelist = ['not a valid entry'] })   // the real route rejects this
await save('2026-10-21T08:00:00.000Z', STAFF, 'policy', ({ settings }) => { settings.DevMode = true })
await save('2026-10-21T09:30:00.000Z', OWNER, 'allowed-countries', ['AT', 'CH', 'DE'])
await save('2026-10-21T11:00:00.000Z', OWNER, 'policy', ({ settings }) => { settings.MainWebhook = 'https://discord.com/api/webhooks/123/demo-token' })
await save('2026-10-21T12:00:00.000Z', OWNER, 'policy', ({ policy }) => { policy.BlackListedVehicles = [...policy.BlackListedVehicles, ...Array.from({ length: 12 }, (_, i) => `custom_vehicle_${i}`)] })
await save('2026-10-21T15:00:00.000Z', MEMBER, 'policy', ({ configuration, policy }) => { configuration.Teleport = true; policy.WhiteListedVehicles = ['police', 'ambulance'] })

// A value that changed without any save in the ledger (a direct database edit, say): the page must say so.
const current = clone(db)
current.settings.AntiVPN = !current.settings.AntiVPN

let seed = 1021
const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
const bans = []
const addBans = (detectionType, from, hours, count) => { for (let i = 0; i < count; i++) bans.push({ detectionType, bannedAt: new Date(Date.parse(from) + rand() * hours * 3_600_000).toISOString() }) }
addBans('NoClip', '2026-10-19T00:00:00.000Z', 96, 6)
addBans('Teleport', '2026-10-19T00:00:00.000Z', 96, 4)
addBans('AntiNoCombatDamages', '2026-10-19T18:30:00.000Z', 10, 5)    // the burst after it was switched on
addBans('AntiNoCombatDamages', '2026-10-20T10:40:00.000Z', 8, 2)
addBans('AntiNoRecoil', '2026-10-19T18:30:00.000Z', 20, 1)

writeFileSync(join(here, 'story.json'), `${JSON.stringify({
  now: '2026-10-22T09:00:00.000Z',
  roles: { [OWNER.id]: 'owner', [MEMBER.id]: 'member', [STAFF.id]: 'platform-admin' },
  defaults: { configuration: helpers.withConfigurationDefaults({}), settings: helpers.withSettingsDefaults({}) },
  keys: { ownerOnlySettingKeys: helpers.ownerOnlySettingKeys, ownerOnlyPolicyKeys: helpers.ownerOnlyPolicyKeys, adminOnlySettingKeys: helpers.adminOnlySettingKeys, webhookKeys: helpers.webhookKeys, runtimeDefaults: helpers.runtimeDefaults },
  beta: types.UNVERIFIED_DETECTIONS,
  current,
  bans,
  rows,
}, null, 1)}\n`)
console.log(`wrote story.json: ${rows.length} rows, ${rows.filter((r) => r.statusCode >= 400).length} rejected`)
