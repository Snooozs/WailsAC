// Everything the tests need from the REAL Panel code, loaded read-only:
//  - normalisation helpers and key lists (imported modules),
//  - preserveAdminOnlySettings / withoutWebhookValues / ADMIN_ONLY_SETTING_KEYS, which are private to
//    routes/licenses.ts: their source text is cut out of the file and executed, so a change to the real
//    function changes what these tests compare against,
//  - discordAuditMiddleware, run with a recording database stub: this is what the audit ledger really stores.
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { importPanelModule, repoPath } from '../../../tools/load-panel-module.mjs'

const types = await importPanelModule('Panel/packages/types/src/index.ts')
const lc = await importPanelModule('Panel/apps/server/src/lib/license-configuration.ts')
globalThis.__auditRows = []
const webhooks = await importPanelModule('Panel/apps/server/src/lib/discord-webhooks.ts', {
  stubs: {
    '@wails/crypto': 'export const getInternalEvidenceToken = () => null',
    '@wails/database': 'export const db = { auditEvent: { create: async (args) => { globalThis.__auditRows.push(args.data); return {} } } }',
  },
})

function cutFunction(source, signature) {
  const start = source.indexOf(signature)
  if (start < 0) throw new Error(`cannot find ${signature} in routes/licenses.ts (the file changed; update support.mjs)`)
  let depth = 0
  let seenBrace = false
  for (let i = source.indexOf('{', source.indexOf(')', start)); i < source.length; i++) {
    if (source[i] === '{') { depth++; seenBrace = true }
    if (source[i] === '}') depth--
    if (seenBrace && depth === 0) return source.slice(start, i + 1)
  }
  throw new Error(`unbalanced braces after ${signature}`)
}

const licensesSource = readFileSync(repoPath('Panel/apps/server/src/routes/licenses.ts'), 'utf8')
const adminOnlyLiteral = /const ADMIN_ONLY_SETTING_KEYS = (\[[^\]]*\]) as const;/.exec(licensesSource)
if (!adminOnlyLiteral) throw new Error('ADMIN_ONLY_SETTING_KEYS not found')
const ADMIN_ONLY = JSON.parse(adminOnlyLiteral[1].replace(/'/g, '"'))
const preserveText = cutFunction(licensesSource, 'function preserveAdminOnlySettings(')
const withoutWebhookText = cutFunction(licensesSource, 'function withoutWebhookValues(')
const factory = new Function(
  'OWNER_ONLY_LICENSE_SETTING_KEYS', 'OWNER_ONLY_LEGACY_POLICY_KEYS', 'RUNTIME_LICENSE_SETTINGS_DEFAULTS', 'LICENSE_WEBHOOK_SETTING_KEYS', 'ADMIN_ONLY_SETTING_KEYS',
  `${stripTypeScriptTypes(`${preserveText}\n${withoutWebhookText}`)}\nreturn { preserveAdminOnlySettings, withoutWebhookValues }`,
)
export const real = factory(
  types.OWNER_ONLY_LICENSE_SETTING_KEYS, types.OWNER_ONLY_LEGACY_POLICY_KEYS, types.RUNTIME_LICENSE_SETTINGS_DEFAULTS, types.LICENSE_WEBHOOK_SETTING_KEYS, ADMIN_ONLY,
)

export const helpers = {
  withConfigurationDefaults: lc.withLicenseConfigurationDefaults,
  withSettingsDefaults: lc.withLicenseSettingsDefaults,
  ownerOnlySettingKeys: types.OWNER_ONLY_LICENSE_SETTING_KEYS,
  ownerOnlyPolicyKeys: types.OWNER_ONLY_LEGACY_POLICY_KEYS,
  adminOnlySettingKeys: ADMIN_ONLY,
  webhookKeys: types.LICENSE_WEBHOOK_SETTING_KEYS,
  runtimeDefaults: types.RUNTIME_LICENSE_SETTINGS_DEFAULTS,
}
export { types, lc }

/** Runs one request through the real audit middleware and returns the row it would store. */
export async function auditRow({ id, method, url, actor, body, status = 200, at }) {
  const before = globalThis.__auditRows.length
  const listeners = {}
  const req = { method, originalUrl: url, user: actor, body, query: {}, ip: '203.0.113.7', get: () => 'test-agent' }
  const res = { statusCode: status, on: (event, fn) => { listeners[event] = fn } }
  webhooks.discordAuditMiddleware(req, res, () => {})
  listeners.finish()
  for (let i = 0; i < 100 && globalThis.__auditRows.length === before; i++) await new Promise((r) => setTimeout(r, 2))
  const stored = globalThis.__auditRows[before]
  return { id, createdAt: at, ...stored, actorId: stored.actorId, actorName: stored.actorName }
}

/** The save routes' effect on the stored state, using the real helpers. Returns null when the real route would answer 400 for an
 * invalid LegacyDetectionPolicy (the route's own schema check, isLegacyDetectionPolicy). Not modelled: the rest of the zod schema and
 * legacyDetectionPolicyCompatibilityErrors. */
export function serverSave(db, { route, body, actor, ownerId }) {
  const submittedPolicy = route === 'policy' ? body.settings?.LegacyDetectionPolicy : route === 'settings' ? body.LegacyDetectionPolicy : undefined
  if (submittedPolicy !== undefined && !types.isLegacyDetectionPolicy(submittedPolicy, { wireBytes: false })) return null
  const canManage = actor.isAdmin === true || actor.id === ownerId
  const settingsIn = (raw) => helpers.withSettingsDefaults(real.withoutWebhookValues(raw, canManage))
  if (route === 'policy') {
    return {
      configuration: helpers.withConfigurationDefaults(body.configuration),
      settings: real.preserveAdminOnlySettings(settingsIn(body.settings), helpers.withSettingsDefaults(db.settings ?? {}), actor.isAdmin === true, actor.id === ownerId),
    }
  }
  if (route === 'configuration') return { configuration: helpers.withConfigurationDefaults(body), settings: db.settings }
  if (route === 'settings') {
    return { configuration: db.configuration, settings: real.preserveAdminOnlySettings(settingsIn(body), helpers.withSettingsDefaults(db.settings ?? {}), actor.isAdmin === true, actor.id === ownerId) }
  }
  if (route === 'allowed-countries') {
    const stored = helpers.withSettingsDefaults(db.settings ?? {})
    return { configuration: db.configuration, settings: { ...stored, AllowedCountries: helpers.withSettingsDefaults({ AllowedCountries: body.countries }).AllowedCountries } }
  }
  throw new Error(`unknown route ${route}`)
}

export const URL_FOR = {
  policy: ['PATCH', (id) => `/api/licenses/${id}/policy`],
  configuration: ['PATCH', (id) => `/api/licenses/${id}/configuration`],
  settings: ['PATCH', (id) => `/api/licenses/${id}/settings`],
  'allowed-countries': ['PUT', (id) => `/api/licenses/${id}/globe/allowed-countries`],
}
