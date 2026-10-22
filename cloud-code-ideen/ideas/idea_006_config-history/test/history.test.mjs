import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { auditRow, helpers, real, serverSave, types, URL_FOR } from './support.mjs'

// HISTORY_SRC lets mutations.test.mjs run this very file against a deliberately broken copy.
const H = await import(process.env.HISTORY_SRC ? pathToFileURL(process.env.HISTORY_SRC).href : new URL('../src/history.ts', import.meta.url).href)

const LICENSE = 'lic_1'
const OWNER = { id: 'u_owner', username: 'olivia', isAdmin: false }
const MEMBER = { id: 'u_member', username: 'mark', isAdmin: false }
const STAFF = { id: 'u_staff', username: 'sam', isAdmin: true }
const roleOf = (id) => (id === STAFF.id ? 'platform-admin' : id === OWNER.id ? 'owner' : 'member')
const options = { helpers, roleOf }
const clone = (v) => JSON.parse(JSON.stringify(v))
let clock = Date.parse('2026-10-20T08:00:00.000Z')
let counter = 0
const tick = (minutes = 7) => new Date((clock += minutes * 60_000)).toISOString()

/** A dashboard that loads the stored state, applies edits, and submits it whole. */
function dashboardBody(route, db, edit) {
  const configuration = clone(helpers.withConfigurationDefaults(db.configuration ?? {}))
  const settings = clone(helpers.withSettingsDefaults(db.settings ?? {}))
  edit?.({ configuration, settings, policy: settings.LegacyDetectionPolicy })  // always the same shape, whatever the route
  if (route === 'policy') return { configuration, settings }
  if (route === 'configuration') return configuration
  return settings
}

async function save(world, actor, route, edit, { status = 200, at } = {}) {
  const body = route === 'allowed-countries' ? { countries: edit } : dashboardBody(route, world.db, edit)
  const [method, url] = URL_FOR[route]
  const result = status < 300 ? serverSave(world.db, { route, body, actor, ownerId: OWNER.id }) : null
  const row = await auditRow({ id: `evt_${++counter}`, method, url: url(LICENSE), actor, body, status: status < 300 && result === null ? 400 : status, at: at ?? tick() })
  world.rows.push(row)
  if (result) world.db = result
  return row
}
const newWorld = () => ({ rows: [], db: { configuration: null, settings: null } })
const replay = (world) => H.buildHistory(world.rows, options)
const BLIND = new Set([...types.LICENSE_WEBHOOK_SETTING_KEYS, 'BlackListedVehicles', 'BlackListedObjects'])
/** Differences the ledger cannot carry by construction: every webhook (redacted by key name) and the two default lists longer than 100 entries. */
const expectedBlind = (differences) => differences.every((d) => d.reason !== 'unexplained' && BLIND.has(d.key))
const keysOf = (entry) => entry.changes.map((c) => `${c.scope}:${c.key}`).sort()

test('what the ledger really stores (real middleware): the full state, webhooks as [redacted], arrays cut at 100', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy', ({ settings, policy }) => {
    settings.MainWebhook = 'https://discord.com/api/webhooks/1/secret'
    policy.BlackListedVehicles = Array.from({ length: 130 }, (_, i) => `veh${i}`)
  })
  const body = world.rows[0].metadata.body
  assert.equal(Object.keys(body.configuration).length, Object.keys(types.DEFAULT_LICENSE_CONFIGURATION).length, 'every detection travels on every save')
  assert.equal(body.settings.MainWebhook, '[redacted]')
  assert.equal(body.settings.LegacyDetectionPolicy.BlackListedVehicles.length, 100)
  assert.equal(world.db.settings.LegacyDetectionPolicy.BlackListedVehicles.length, 130, 'while the stored list is whole')
  assert.equal(world.rows[0].ipAddress, '203.0.113.7', 'the ledger row carries an IP; the history output must not')
})

test('preserveRestricted equals the real preserveAdminOnlySettings for every role on random input', () => {
  let seed = 7
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const randomSettings = () => {
    const s = clone(helpers.withSettingsDefaults({}))
    for (const key of [...helpers.adminOnlySettingKeys]) if (rand() < 0.5) s[key] = !s[key]
    for (const key of helpers.ownerOnlySettingKeys) {
      if (rand() < 0.5) continue
      if (key === 'BypassGroups') s[key] = rand() < 0.5 ? [] : [{ name: `g${Math.floor(rand() * 9)}`, enabled: true, identifiers: [`license:${Math.floor(rand() * 999)}`], aceObjects: [], detections: [], allDetections: false }]
      else if (Array.isArray(s[key])) s[key] = [`e${Math.floor(rand() * 9)}`]
      else if (typeof s[key] === 'boolean') s[key] = !s[key]
      else s[key] = `x${Math.floor(rand() * 9)}`
    }
    for (const key of helpers.ownerOnlyPolicyKeys) if (rand() < 0.5) s.LegacyDetectionPolicy[key] = [`p${Math.floor(rand() * 9)}`]
    if (rand() < 0.2) delete s[pick(helpers.ownerOnlySettingKeys)]
    return s
  }
  let rounds = 0
  for (let i = 0; i < 400; i++) {
    const incoming = randomSettings()
    const stored = randomSettings()
    for (const [role, admin, owner] of [['platform-admin', true, false], ['owner', false, true], ['member', false, false]]) {
      assert.deepEqual(H.preserveRestricted(clone(incoming), clone(stored), role, helpers), real.preserveAdminOnlySettings(clone(incoming), clone(stored), admin, owner), `round ${i} ${role}`)
      rounds++
    }
  }
  assert.equal(rounds, 1200)
})

test('hand-checked scenario: baseline, toggles, values, lists, groups, rejected saves, partial routes', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')                                                    // baseline
  await save(world, MEMBER, 'policy', ({ configuration }) => { configuration.NoClip = !configuration.NoClip })
  await save(world, OWNER, 'policy', ({ settings, policy }) => {
    settings.BanMessage = 'Appeal at discord.example'
    settings.TeleportDetectionThreshold = 4
    policy.BlackListedWeapons = [...policy.BlackListedWeapons, 'WEAPON_RAILGUN'].filter((w) => w !== policy.BlackListedWeapons[0])
  })
  await save(world, OWNER, 'settings', ({ settings }) => {
    settings.BypassGroups = [{ kind: 'group', name: 'Staff', enabled: true, identifiers: ['license:aaa', 'license:bbb'], aceObjects: [], detections: ['NoClip'], allDetections: false }]
  })
  await save(world, OWNER, 'settings', ({ settings }) => {
    settings.BypassGroups = [{ kind: 'group', name: 'Staff', enabled: false, identifiers: ['license:aaa', 'license:bbb', 'license:ccc'], aceObjects: [], detections: ['NoClip', 'Teleport'], allDetections: false }]
  })
  await save(world, MEMBER, 'configuration', ({ configuration }) => { configuration.Teleport = !configuration.Teleport })
  await save(world, OWNER, 'allowed-countries', ['DE', 'AT'])
  await save(world, MEMBER, 'policy', () => {}, { status: 400 })

  const { entries } = replay(world)
  assert.deepEqual(entries.map((e) => e.status), ['baseline', 'applied', 'applied', 'applied', 'applied', 'applied', 'applied', 'rejected'])
  assert.deepEqual(entries[0].changes, [])
  assert.deepEqual(entries[1].changes.map((c) => [c.scope, c.key, c.kind]), [['detection', 'NoClip', types.DEFAULT_LICENSE_CONFIGURATION.NoClip ? 'off' : 'on']])

  const third = Object.fromEntries(entries[2].changes.map((c) => [c.key, c]))
  assert.equal(third.BanMessage.from, 'You have been banned from this server.')
  assert.equal(third.BanMessage.to, 'Appeal at discord.example')
  assert.equal(third.TeleportDetectionThreshold.to, '4')
  assert.deepEqual(third.BlackListedWeapons.added, ['WEAPON_RAILGUN'])
  assert.equal(third.BlackListedWeapons.removed.length, 1)

  assert.deepEqual(entries[3].changes[0].groups, [{ name: 'Staff', kind: 'added', details: ['+2 identifiers', '+1 detection: NoClip'] }])
  assert.deepEqual(entries[4].changes[0].groups, [{ name: 'Staff', kind: 'changed', details: ['enabled: true → false', '+1 identifier', '+1 detection: Teleport'] }])
  assert.ok(!JSON.stringify(entries).includes('license:'), 'identifier values never reach the history')
  const quiet = newWorld()
  await save(quiet, OWNER, 'policy')
  await save(quiet, OWNER, 'policy', ({ settings }) => { settings.BypassGroups = [{ kind: 'player', name: 'Tester', enabled: false, identifiers: ['license:t1'], aceObjects: [], detections: [], allDetections: true }] })
  assert.deepEqual(replay(quiet).entries[1].changes[0].groups, [{ name: 'Tester', kind: 'added', details: ['disabled', 'all detections', '+1 identifier'] }])

  assert.deepEqual(entries[5].changes.map((c) => c.key), ['Teleport'], 'a /configuration save carries only detections')
  assert.deepEqual(entries[6].changes.map((c) => [c.key, [...c.added].sort()]), [['AllowedCountries', ['AT', 'DE']]])
  assert.equal(entries[7].statusCode, 400)
  assert.deepEqual(entries[7].changes, [])
  const differences = H.compareWithCurrent(replay(world).final, world.db, helpers)
  assert.ok(expectedBlind(differences), `the replay ends where the database is, apart from the blind spots: ${JSON.stringify(differences.filter((d) => !BLIND.has(d.key) || d.reason === 'unexplained'))}`)
  assert.equal(differences.filter((d) => d.reason === 'webhook').length, helpers.webhookKeys.length, 'all seven webhooks are blind, not just the one that was set')
  assert.deepEqual(differences.filter((d) => d.reason === 'limited').map((d) => d.key).sort(), ['BlackListedObjects', 'BlackListedVehicles'], 'the two default lists over 100 entries')
})

test('webhook changes are not visible, and a member\'s attempt on owner-only keys is reported as ignored', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  await save(world, OWNER, 'policy', ({ settings }) => { settings.MainWebhook = 'https://discord.com/api/webhooks/9/zzz' })
  await save(world, MEMBER, 'policy', ({ settings, policy }) => {
    settings.ShowIpAddress = !settings.ShowIpAddress
    settings.IgnoredScripts = ['evil_script']
    settings.DevMode = true
    policy.IgnoredEvents = ['some:event']
    settings.BanMessage = 'changed by the member'
  })
  const { entries, final } = replay(world)
  assert.deepEqual(entries[1].changes, [], 'webhook values are redacted by key name in the ledger: nothing to show')
  assert.deepEqual(keysOf(entries[2]), ['setting:BanMessage'], 'only what the server really kept')
  assert.deepEqual(entries[2].ignored.map((i) => i.key).sort(), ['DevMode', 'IgnoredEvents', 'IgnoredScripts', 'ShowIpAddress'])
  assert.deepEqual(entries[2].ignored.filter((i) => i.restrictedTo === 'staff').map((i) => i.key), ['DevMode'], 'DevMode is for staff, the others for the owner')
  assert.deepEqual(final.settings.IgnoredScripts, [])
  const differences = H.compareWithCurrent(final, world.db, helpers)
  assert.ok(expectedBlind(differences), JSON.stringify(differences))
  assert.ok(differences.some((d) => d.key === 'MainWebhook' && d.reason === 'webhook'))
})

test('platform staff are not restricted: DevMode and owner-only keys change for them', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  await save(world, STAFF, 'policy', ({ settings }) => { settings.DevMode = true; settings.IgnoredScripts = ['x'] })
  const entries = replay(world).entries
  assert.deepEqual(keysOf(entries[1]), ['setting:DevMode', 'setting:IgnoredScripts'])
  assert.deepEqual(entries[1].ignored, [])
})

test('DevMode and AutoUpdate are staff-only: neither the owner nor a member is told they changed or were attempted', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  await save(world, STAFF, 'policy', ({ settings }) => { settings.DevMode = true; settings.AutoUpdate = false; settings.BanMessage = 'shared message' })
  await save(world, MEMBER, 'policy', ({ settings }) => { settings.DevMode = false; settings.AutoUpdate = true; settings.IgnoredScripts = ['member_try'] })
  const { entries } = replay(world)
  assert.deepEqual(entries[1].changes.filter((c) => c.staffOnly).map((c) => c.key).sort(), ['AutoUpdate', 'DevMode'])
  assert.deepEqual(entries[2].ignored.map((i) => `${i.key}:${i.restrictedTo}`).sort(), ['AutoUpdate:staff', 'DevMode:staff', 'IgnoredScripts:owner'])

  const staff = H.forViewer(entries, { canSeeOwnerOnly: false, canSeeStaffOnly: true })
  const owner = H.forViewer(entries, { canSeeOwnerOnly: true })
  const member = H.forViewer(entries, { canSeeOwnerOnly: false })
  assert.deepEqual(staff.entries[1].changes.map((c) => c.key).sort(), ['AutoUpdate', 'BanMessage', 'DevMode'])
  assert.equal(staff.hiddenChanges, 0)
  assert.deepEqual(staff.entries[2].ignored.map((i) => i.key).sort(), ['AutoUpdate', 'DevMode', 'IgnoredScripts'])

  assert.deepEqual(owner.entries[1].changes.map((c) => c.key), ['BanMessage'])
  assert.equal(owner.entries[1].hidden, 2)
  assert.equal(owner.hiddenChanges, 2)
  assert.deepEqual(owner.entries[2].ignored.map((i) => i.key), ['IgnoredScripts'], 'the owner learns about the owner-level attempt only')
  assert.deepEqual(member.entries[1].changes.map((c) => c.key), ['BanMessage'])
  assert.equal(member.hiddenChanges, 2)
  assert.deepEqual(member.entries[2].ignored, [])
  for (const viewer of [owner, member]) {
    const text = JSON.stringify(viewer.entries)
    assert.ok(!text.includes('DevMode') && !text.includes('AutoUpdate'), 'a staff-only key name reached a customer role')
  }
})

test('the completeness comparison does not name a hidden key to a role that may not see it', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  // changed outside the ledger: one staff-only value, one owner-only value, one webhook, one ordinary value
  world.db.settings = { ...world.db.settings, DevMode: true, IgnoredScripts: ['sneaked'], MainWebhook: 'https://discord.com/api/webhooks/1/x', BanMessage: 'outside the ledger' }
  const { final } = replay(world)
  const all = H.compareWithCurrent(final, world.db, helpers)
  const seeded = new Set(['BanMessage', 'DevMode', 'IgnoredScripts', 'MainWebhook'])
  const names = (viewer) => H.differencesForViewer(all, viewer, helpers).map((d) => d.key).filter((k) => seeded.has(k)).sort()
  assert.deepEqual(names({ canSeeOwnerOnly: true, canSeeStaffOnly: true }), ['BanMessage', 'DevMode', 'IgnoredScripts', 'MainWebhook'])
  assert.deepEqual(names({ canSeeOwnerOnly: true }), ['BanMessage', 'IgnoredScripts', 'MainWebhook'], 'the owner is not told about DevMode')
  assert.deepEqual(names({ canSeeOwnerOnly: false }), ['BanMessage'], 'a member sees neither owner-only keys nor webhooks')
  // no other webhook key reaches a member either (the six default webhooks differ because the ledger redacts them)
  const memberAll = H.differencesForViewer(all, { canSeeOwnerOnly: false }, helpers).map((d) => d.key)
  assert.deepEqual(memberAll.filter((k) => helpers.webhookKeys.includes(k)), [])
  // a webhook is hidden because it is a webhook, not only because the owner-only list happens to name it
  const withoutOwnerList = H.differencesForViewer(all, { canSeeOwnerOnly: false }, { ...helpers, ownerOnlySettingKeys: [] }).map((d) => d.key)
  assert.deepEqual(withoutOwnerList.filter((k) => helpers.webhookKeys.includes(k)), [])
})

test('property: the replay equals the database after every save and the changes equal the true difference', async () => {
  let seed = 20261022
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const defaultsSettings = helpers.withSettingsDefaults({})
  const settingBools = Object.keys(defaultsSettings).filter((k) => typeof defaultsSettings[k] === 'boolean')
  const policyDefaults = defaultsSettings.LegacyDetectionPolicy
  const policyBools = Object.keys(policyDefaults).filter((k) => typeof policyDefaults[k] === 'boolean')
  const policyLists = Object.keys(policyDefaults).filter((k) => Array.isArray(policyDefaults[k]) && !['BlackListedVehicles', 'BlackListedObjects', 'BlackListedExplosions', 'WhiteListedProjectiles'].includes(k))
  const detections = Object.keys(types.DEFAULT_LICENSE_CONFIGURATION)
  const word = () => `w${Math.floor(rand() * 40)}`

  const edit = ({ configuration, settings, policy }) => {
    for (let i = Math.floor(rand() * 4); i > 0; i--) { const k = pick(detections); configuration[k] = !configuration[k] }
    for (let i = Math.floor(rand() * 5); i > 0; i--) {
      switch (Math.floor(rand() * 9)) {
        case 0: { const k = pick(settingBools); settings[k] = !settings[k]; break }
        case 1: settings.BanMessage = `msg ${word()}`; break
        case 2: settings.TeleportDetectionThreshold = 1 + Math.floor(rand() * 5); break
        case 3: settings.IgnoredScripts = rand() < 0.3 ? [] : [...new Set([...settings.IgnoredScripts, word()])]; break
        case 4: { const k = pick(policyBools); policy[k] = !policy[k]; break }
        case 5: { const k = pick(policyLists); policy[k] = rand() < 0.3 ? [] : [...new Set([...policy[k], word()])]; break }
        case 6: settings.AllowedCountries = rand() < 0.3 ? [] : [...new Set([...settings.AllowedCountries, pick(['DE', 'US', 'FR', 'GB', 'AT'])])]; break
        case 7: {
          const groups = settings.BypassGroups
          if (groups.length && rand() < 0.3) groups.splice(Math.floor(rand() * groups.length), 1)
          else if (groups.length && rand() < 0.5) { const g = pick(groups); g.enabled = !g.enabled; g.identifiers = [...new Set([...g.identifiers, `license:${Math.floor(rand() * 9999)}`])] }
          else groups.push({ kind: 'player', name: `group ${word()}`, enabled: true, identifiers: [`license:${Math.floor(rand() * 9999)}`], aceObjects: [], detections: [pick(detections)], allDetections: false })
          settings.BypassGroups = groups.filter((g, i) => groups.findIndex((o) => o.name === g.name) === i)
          break
        }
        case 8: settings.CommandPrefix = pick(['!', '/', '.', '#']); break
      }
    }
  }

  let applied = 0
  let compared = 0
  for (let round = 0; round < 25; round++) {
    const world = newWorld()
    await save(world, OWNER, 'policy')
    const truth = [clone(world.db)]
    for (let step = 0; step < 12; step++) {
      const actor = pick([OWNER, OWNER, MEMBER, STAFF])
      const route = pick(['policy', 'policy', 'policy', 'configuration', 'settings'])
      await save(world, actor, route, edit)
      truth.push(clone(world.db))
    }
    const { entries, final } = replay(world)
    for (let i = 1; i < entries.length; i++) {
      const before = truth[i - 1]
      const after = truth[i]
      const expected = new Set()
      for (const [key, value] of Object.entries(after.configuration)) if (!H.deepEqual(value, before.configuration[key])) expected.add(`detection:${key}`)
      for (const [key, value] of Object.entries(after.settings)) {
        if (helpers.webhookKeys.includes(key)) continue
        if (key === 'LegacyDetectionPolicy') {
          for (const [pk, pv] of Object.entries(value)) {
            const prior = before.settings.LegacyDetectionPolicy[pk]
            const sameAsSet = Array.isArray(pv) && Array.isArray(prior) && pv.length === prior.length && [...pv].sort().join('\u0000') === [...prior].sort().join('\u0000')
            if (!H.deepEqual(pv, prior) && !sameAsSet) expected.add(`policy:${pk}`)
          }
        } else if (!H.deepEqual(value, before.settings[key])) {
          const sameAsSet = Array.isArray(value) && Array.isArray(before.settings[key]) && key !== 'BypassGroups' && [...value].sort().join('\u0000') === [...before.settings[key]].sort().join('\u0000')
          if (!sameAsSet) expected.add(`setting:${key}`)
        }
      }
      assert.deepEqual(keysOf(entries[i]), [...expected].sort(), `round ${round} step ${i}: ${entries[i].actor} via ${entries[i].route} (${entries[i].status})`)
      applied++
    }
    assert.ok(expectedBlind(H.compareWithCurrent(final, world.db, helpers)), `round ${round}: replay differs from the database in more than the blind spots`)
    compared++
  }
  assert.ok(applied >= 250 && compared === 25, `${applied} saves, ${compared} end states`)
})

test('lists cut by the ledger are flagged and the comparison explains the difference instead of calling it unexplained', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  await save(world, OWNER, 'policy', ({ policy }) => { policy.BlackListedVehicles = Array.from({ length: 140 }, (_, i) => `veh${i}`) })
  await save(world, OWNER, 'policy', ({ policy }) => { policy.BlackListedVehicles = policy.BlackListedVehicles.slice(0, 120) })
  const { entries, final } = replay(world)
  assert.ok(entries[2].limitedLists.includes('BlackListedVehicles'))
  assert.deepEqual(keysOf(entries[2]), [], 'the cut hides the edit: 140 → 120 entries looks like no change')
  const differences = H.compareWithCurrent(final, world.db, helpers)
  assert.ok(differences.some((d) => d.key === 'BlackListedVehicles' && d.reason === 'limited'), JSON.stringify(differences))
  assert.ok(differences.every((d) => d.reason !== 'unexplained'))
})

test('a change nobody recorded is reported as unexplained', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  await save(world, OWNER, 'policy', ({ configuration }) => { configuration.NoClip = !configuration.NoClip })
  const tampered = clone(world.db)
  tampered.configuration.Teleport = !tampered.configuration.Teleport
  tampered.settings.BanMessage = 'changed behind the ledger'
  const differences = H.compareWithCurrent(replay(world).final, tampered, helpers)
  assert.deepEqual(differences.filter((d) => d.reason === 'unexplained').map((d) => `${d.scope}:${d.key}`).sort(), ['detection:Teleport', 'setting:BanMessage'])
  assert.ok(differences.filter((d) => d.reason !== 'unexplained').every((d) => BLIND.has(d.key)), 'everything else is a known blind spot')
})

test('a change that restores what someone else changed is marked, and only then', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  await save(world, MEMBER, 'policy', ({ configuration }) => { configuration.NoClip = !configuration.NoClip; configuration.Teleport = !configuration.Teleport })
  await save(world, OWNER, 'policy', ({ configuration }) => { configuration.Teleport = !configuration.Teleport })    // owner restores one deliberately
  await save(world, OWNER, 'policy', ({ settings }) => { settings.BanMessage = 'unrelated' }, { at: tick(60 * 60) })
  const restored = replay(world).entries
  const byKey = Object.fromEntries(restored[2].changes.map((c) => [c.key, c]))
  assert.equal(byKey.Teleport.restores.actor, 'mark')
  assert.equal(restored[2].changes.length, 1)
  assert.equal(restored[3].changes[0].restores, undefined, 'an unrelated change is not a restore')

  const same = newWorld()
  await save(same, OWNER, 'policy')
  await save(same, OWNER, 'policy', ({ configuration }) => { configuration.NoClip = !configuration.NoClip })
  await save(same, OWNER, 'policy', ({ configuration }) => { configuration.NoClip = !configuration.NoClip })
  assert.equal(replay(same).entries[2].changes[0].restores, undefined, 'undoing your own change is not interesting')

  const late = newWorld()
  await save(late, MEMBER, 'policy')
  await save(late, MEMBER, 'policy', ({ configuration }) => { configuration.NoClip = !configuration.NoClip })
  await save(late, OWNER, 'policy', ({ configuration }) => { configuration.NoClip = !configuration.NoClip }, { at: tick(60 * 49) })
  assert.equal(replay(late).entries[2].changes[0].restores, undefined, 'more than 48 h later is outside the window')
})

test('lost update: a save from a stale page silently reverts someone else\'s change, and the history shows it', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  const staleDb = clone(world.db)                                        // the owner opens the page here
  await save(world, MEMBER, 'policy', ({ configuration }) => { configuration.NoClip = !configuration.NoClip })
  // The owner's page still holds the old NoClip value and submits the whole state; the route replaces, it does not merge,
  // and checks no revision (licenses.ts, updateLicenseWithPolicyRevision: where { id } only).
  const body = dashboardBody('policy', staleDb, ({ settings }) => { settings.BanMessage = 'owner edit' })
  const [method, url] = URL_FOR.policy
  const row = await auditRow({ id: 'evt_stale', method, url: url(LICENSE), actor: OWNER, body, at: tick() })
  world.rows.push(row)
  world.db = serverSave(world.db, { route: 'policy', body, actor: OWNER, ownerId: OWNER.id })
  assert.equal(world.db.configuration.NoClip, staleDb.configuration.NoClip, 'the member\'s change is gone from the stored state')
  const last = replay(world).entries[2]
  assert.deepEqual(keysOf(last), ['detection:NoClip', 'setting:BanMessage'])
  const revert = last.changes.find((c) => c.key === 'NoClip')
  assert.equal(revert.restores.actor, 'mark', 'the entry says whose change this put back')
})

test('changesNear returns the changes to the given keys before a moment, newest window only', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy', undefined, { at: '2026-10-20T08:00:00.000Z' })
  await save(world, MEMBER, 'policy', ({ configuration }) => { configuration.NoClip = !configuration.NoClip }, { at: '2026-10-20T09:00:00.000Z' })
  await save(world, OWNER, 'policy', ({ configuration }) => { configuration.Teleport = !configuration.Teleport }, { at: '2026-10-20T20:00:00.000Z' })
  const { entries } = replay(world)
  assert.deepEqual(H.changesNear(entries, ['NoClip'], '2026-10-20T10:00:00.000Z', 3).map((x) => x.entry.actor), ['mark'])
  assert.deepEqual(H.changesNear(entries, ['NoClip'], '2026-10-20T14:00:00.000Z', 3), [], 'outside the window')
  assert.deepEqual(H.changesNear(entries, ['NoClip', 'Teleport'], '2026-10-20T21:00:00.000Z', 24).length, 2)
  assert.deepEqual(H.changesNear(entries, ['NoClip'], '2026-10-20T08:30:00.000Z', 3), [], 'a change after the moment is not "before"')
})

test('property: a member\'s view contains no owner-only key name or value, only a count', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  await save(world, OWNER, 'policy', ({ settings, policy, configuration }) => {
    settings.IgnoredScripts = ['secret_resource_name']
    settings.ClientLoaderBlacklist = ['other_resource_name']
    settings.ShowIpAddress = !settings.ShowIpAddress
    settings.EnableDiscordLogs = true
    settings.AllowedCountries = ['DE']
    settings.BypassGroups = [{ kind: 'group', name: 'Secret Staff Group', enabled: true, identifiers: ['license:zzz'], aceObjects: [], detections: [], allDetections: true }]
    policy.IgnoredEvents = ['hidden:event']
    policy.IgnoredExecutionPatterns = ['hidden_pattern']
    settings.BanMessage = 'visible message'
    configuration.NoClip = !configuration.NoClip
  })
  await save(world, MEMBER, 'policy', ({ settings }) => { settings.IgnoredScripts = ['member_try'] })
  const { entries } = replay(world)
  const owner = H.forViewer(entries, { canSeeOwnerOnly: true })
  const member = H.forViewer(entries, { canSeeOwnerOnly: false })
  assert.equal(owner.hiddenChanges, 0)
  assert.ok(JSON.stringify(owner.entries).includes('secret_resource_name'))
  const text = JSON.stringify(member.entries)
  for (const secret of ['secret_resource_name', 'other_resource_name', 'Secret Staff Group', 'hidden:event', 'hidden_pattern', 'member_try', ...helpers.ownerOnlySettingKeys, ...helpers.ownerOnlyPolicyKeys]) {
    assert.ok(!text.includes(secret), `${secret} leaked to a delegated member`)
  }
  assert.ok(text.includes('visible message') && text.includes('NoClip'))
  assert.equal(member.hiddenChanges, 8)
  assert.deepEqual(member.entries[2].ignored, [])
})

test('the route name of an owner-only save does not reveal the hidden setting to a member', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  await save(world, OWNER, 'allowed-countries', ['AT', 'DE'])
  const { entries } = replay(world)
  assert.equal(entries[1].route, 'allowed-countries')
  assert.equal(H.forViewer(entries, { canSeeOwnerOnly: true }).entries[1].route, 'allowed-countries')
  assert.equal(H.forViewer(entries, { canSeeOwnerOnly: false }).entries[1].route, 'settings')
  assert.equal(H.forViewer(entries, { canSeeOwnerOnly: false, canSeeStaffOnly: true }).entries[1].route, 'allowed-countries')
})

test('a member is not told which owner-only or bypass lists were cut at 100 entries', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  await save(world, OWNER, 'policy', ({ settings, policy }) => {
    policy.IgnoredEvents = Array.from({ length: 100 }, (_, i) => `event:${i}`)
    settings.BypassGroups = [{ kind: 'group', name: 'Secret Crew', enabled: true, identifiers: Array.from({ length: 100 }, (_, i) => `license:${i}`), aceObjects: [], detections: [], allDetections: false }]
  })
  const { entries } = replay(world)
  const owner = H.forViewer(entries, { canSeeOwnerOnly: true }).entries[1]
  assert.ok(owner.limitedLists.includes('IgnoredEvents') && owner.limitedLists.includes('BypassGroups › Secret Crew › identifiers'), 'the owner is told')
  const member = H.forViewer(entries, { canSeeOwnerOnly: false }).entries[1]
  assert.deepEqual(member.limitedLists, [])
  const text = JSON.stringify(member)
  assert.ok(!text.includes('Secret Crew') && !text.includes('IgnoredEvents'))
})

test('the output carries no IP address, user agent or actor id', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  await save(world, MEMBER, 'policy', ({ configuration }) => { configuration.NoClip = !configuration.NoClip })
  const text = JSON.stringify(replay(world).entries)
  for (const forbidden of ['203.0.113.7', 'test-agent', MEMBER.id, OWNER.id]) assert.ok(!text.includes(forbidden), forbidden)
})

test('rows that are not configuration saves, and an empty ledger, give an empty history', () => {
  const stranger = { id: 'x', action: 'DELETE /api/bans/abc', actorId: 'u', actorName: 'a', statusCode: 204, createdAt: '2026-10-20T10:00:00.000Z', metadata: { body: {} } }
  const result = H.buildHistory([stranger], options)
  assert.deepEqual(result.entries, [])
  assert.deepEqual(result.final, { configuration: null, settings: null })
  assert.deepEqual(H.buildHistory([], options).entries, [])
})

test('rows arrive in any order and are replayed by time', async () => {
  const world = newWorld()
  await save(world, OWNER, 'policy')
  await save(world, MEMBER, 'policy', ({ configuration }) => { configuration.NoClip = !configuration.NoClip })
  await save(world, OWNER, 'policy', ({ configuration }) => { configuration.Teleport = !configuration.Teleport })
  const forward = H.buildHistory(world.rows, options).entries.map((e) => [e.id, keysOf(e)])
  const shuffled = H.buildHistory([world.rows[2], world.rows[0], world.rows[1]], options).entries.map((e) => [e.id, keysOf(e)])
  assert.deepEqual(shuffled, forward)
})

test('bansAround counts the bans of one detection on each side of a moment, boundaries included on the later side only', () => {
  const at = '2026-10-20T12:00:00.000Z'
  const bans = [
    { detectionType: 'NoClip', bannedAt: '2026-10-19T12:00:00.000Z' },      // exactly 24 h before: counted before
    { detectionType: 'NoClip', bannedAt: '2026-10-19T11:59:59.000Z' },      // just outside
    { detectionType: 'NoClip', bannedAt: '2026-10-20T11:59:59.000Z' },
    { detectionType: 'NoClip', bannedAt: at },                              // exactly at the moment: after
    { detectionType: 'NoClip', bannedAt: '2026-10-21T12:00:00.000Z' },      // exactly 24 h after: counted after
    { detectionType: 'NoClip', bannedAt: '2026-10-21T12:00:01.000Z' },
    { detectionType: 'Teleport', bannedAt: '2026-10-20T12:30:00.000Z' },
  ]
  assert.deepEqual(H.bansAround(bans, 'NoClip', at, 24), { before: 2, after: 2 })
  assert.deepEqual(H.bansAround(bans, 'Teleport', at, 24), { before: 0, after: 1 })
  assert.deepEqual(H.bansAround([], 'NoClip', at, 24), { before: 0, after: 0 })
})
