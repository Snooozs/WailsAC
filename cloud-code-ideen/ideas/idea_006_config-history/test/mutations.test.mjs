// Mutation check: every rule in history.ts is broken on purpose in a temporary copy, and the main
// test file must fail against that copy. A mutation that survives means a rule nothing pins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const source = readFileSync(new URL('../src/history.ts', import.meta.url), 'utf8')
const main = new URL('./history.test.mjs', import.meta.url).pathname

const MUTATIONS = [
  ['members keep owner-only keys', "if (role !== 'owner') {", 'if (false) {'],
  ['admin-only keys are not restored for non-staff', "for (const key of helpers.adminOnlySettingKeys) preserved[key] = stored[key] ?? helpers.runtimeDefaults[key]", ''],
  ['staff are restricted too', "if (role === 'platform-admin') return incoming", ''],
  ['rejected saves are applied', 'if (failed || !body) {', 'if (!body) {'],
  ['status 4xx counts as success', 'row.statusCode >= 300', 'row.statusCode >= 500'],
  ['the first save is diffed', "const isBaseline = (route === 'policy' && state.configuration === null && state.settings === null)", "const isBaseline = (false && state.settings === null)"],
  ['identifier values leak into group changes', "['identifiers', 'identifier', false]", "['identifiers', 'identifier', true]"],
  ['added and removed list items swap', 'return { added: [...is].filter((x) => !was.has(x)), removed: [...was].filter((x) => !is.has(x)) }', 'return { removed: [...is].filter((x) => !was.has(x)), added: [...was].filter((x) => !is.has(x)) }'],
  ['rows are replayed in arrival order', '.sort((a, b) => Date.parse(a.row.createdAt) - Date.parse(b.row.createdAt) || a.row.id.localeCompare(b.row.id))', ''],
  ['the allowed-countries route is ignored', "  [/^PUT \\/api\\/licenses\\/[^/]+\\/globe\\/allowed-countries$/, 'allowed-countries'],\n", ''],
  ['the /configuration route is ignored', "  [/^PATCH \\/api\\/licenses\\/[^/]+\\/configuration$/, 'configuration'],\n", ''],
  ['a restore by the same person is marked', 's.entry.actor !== entry.actor', 'true'],
  ['the restore window is ignored', '<= windowHours * 3_600_000', '<= Infinity'],
  ['a cut list is not flagged', "value.length >= limit) keys.push(label)", "value.length > limit) keys.push(label)"],
  ['the comparison misses limited lists', "reason: Array.isArray(replayed) && replayed.length >= limit ? 'limited' : 'unexplained'", "reason: 'unexplained'"],
  ['the comparison misses webhooks', "helpers.webhookKeys.includes(key) ? 'webhook' : listsLimited(replayed, limit) ? 'limited' : 'unexplained'", "listsLimited(replayed, limit) ? 'limited' : 'unexplained'"],
  ['changesNear ignores the end of the window', 't < start || t > end', 't < start'],
  ['bansAround drops the lower boundary', 'if (b >= t - span && b < t) before++', 'if (b > t - span && b < t) before++'],
  ['bansAround counts the moment itself as before', 'else if (b >= t && b <= t + span) after++', 'else if (b > t && b <= t + span) after++'],
  ['owner-only changes reach a delegated member', "(!change.staffOnly || staff) && (!change.ownerOnly || owner)", "(!change.staffOnly || staff)"],
  ['staff-only changes reach the owner', "(!change.staffOnly || staff) && (!change.ownerOnly || owner)", "(!change.ownerOnly || owner)"],
  ['staff-only keys are not marked as staff-only', "helpers.ownerOnlySettingKeys.includes(key), helpers.adminOnlySettingKeys.includes(key))", "helpers.ownerOnlySettingKeys.includes(key), false)"],
  ['hidden changes are not counted', "const hidden = entry.changes.length - visible.length", "const hidden = 0"],
  ['every ignored attempt reaches every role', "ignored: entry.ignored.filter((item) => (item.restrictedTo === 'staff' ? staff : owner)),", "ignored: entry.ignored,"],
  ['the owner is told about staff-level attempts', "(item.restrictedTo === 'staff' ? staff : owner)", "owner"],
  ['staff attempts are not recorded as staff-level', "...helpers.adminOnlySettingKeys.map((key): [string, 'staff'] => [key, 'staff']),\n", ""],
  ['owner-level attempts by members are not recorded', "...(role === 'member' ? helpers.ownerOnlySettingKeys.map(", "...(false ? helpers.ownerOnlySettingKeys.map("],
  ['the allowed-countries route name reaches a member', "route: !owner && entry.route === 'allowed-countries' ? 'settings' : entry.route,", "route: entry.route,"],
  ['the names of cut lists reach a member', "limitedLists: owner ? entry.limitedLists : [],", "limitedLists: entry.limitedLists,"],
  ['staff do not see owner-level content', "const staff = viewer.canSeeStaffOnly === true\n  const owner = viewer.canSeeOwnerOnly || staff\n  let hiddenTotal", "const staff = viewer.canSeeStaffOnly === true\n  const owner = viewer.canSeeOwnerOnly\n  let hiddenTotal"],
  ['the comparison names staff-only keys to everyone', "if (!staff && helpers.adminOnlySettingKeys.includes(d.key)) return false", ""],
  ['the comparison names webhooks to a member', " || d.reason === 'webhook'", ""],
  ['the comparison names owner-only settings to a member', "helpers.ownerOnlySettingKeys.includes(d.key) ||", ""],
]

function run(file) {
  return new Promise((resolve) => {
    // NODE_TEST_CONTEXT marks a process as a worker of the running test runner; inherited, the child would not run as its own run.
    const env = { ...process.env, HISTORY_SRC: file }
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--no-warnings', '--test', main], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
}

test(`every one of ${MUTATIONS.length} deliberate breaks of history.ts is caught by the main tests`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfg-history-mutation-'))
  try {
    const prepared = MUTATIONS.map(([name, find, replace], i) => {
      const occurrences = source.split(find).length - 1
      assert.equal(occurrences, 1, `mutation "${name}": pattern must occur exactly once, found ${occurrences} (history.ts changed? update the pattern)`)
      const file = join(dir, `history-${i}.ts`)
      writeFileSync(file, source.replace(find, replace))
      return { name, file }
    })
    const control = await run(new URL('../src/history.ts', import.meta.url).pathname)
    assert.equal(control.code, 0, `the unmutated source must pass before mutations mean anything:\n${control.out.slice(-1500)}`)
    const results = await Promise.all(prepared.map(async ({ name, file }) => ({ name, ...(await run(file)) })))
    const survivors = results.filter((r) => r.code === 0).map((r) => r.name)
    assert.deepEqual(survivors, [], `mutations that no test noticed: ${survivors.join('; ')}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
