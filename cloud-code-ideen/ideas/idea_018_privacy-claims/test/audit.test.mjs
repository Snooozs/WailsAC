// The audit against the real repository with one thing changed at a time: the problems it reports are what a person has
// to look at again. Skipped when the repository around this workspace is not there.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CHECKS, COLUMNS, EXPECTED, GAP_FINDING, LEDGER, PATHS, REPO_ROOT, audit, fsRepo, itemsOf, realItems, realRepoAvailable } from './load.mjs'
import { fingerprint } from './load.mjs'

const skip = !realRepoAvailable && 'the Panel sources are not next to this workspace'
const base = fsRepo(REPO_ROOT)
const overlay = (changes) => ({ read: (path) => (path in changes ? (changes[path] ?? null) : base.read(path)), list: (dir, ext) => base.list(dir, ext) })
const kinds = (problems) => problems.map((p) => `${p.kind}:${p.id}`)
const patched = (object, key, value, fn) => {
  const had = Object.prototype.hasOwnProperty.call(object, key)
  const old = object[key]
  if (value === undefined) delete object[key]; else object[key] = value
  try { return fn() } finally { if (had) object[key] = old; else delete object[key] }
}

test('against the repository as it is, the ledger describes the policy and the code', { skip }, async () => {
  const result = audit({ repo: base, items: await realItems() })
  assert.deepEqual(result.problems, [])
  assert.equal(result.coverage.sentences, 42)
  assert.equal(result.coverage.code + result.coverage.organizational + result.coverage.legal + result.coverage.external + result.coverage.unchecked, 42)
  assert.equal(result.coverage.withCheck, result.coverage.code)
  assert.equal(result.gaps.length, Object.values(EXPECTED).filter((v) => v === 'gap').length)
  assert.ok(result.gaps.every((g) => g.finding !== '-' && g.facts.length > 0))
  assert.equal(result.columns.length, Object.keys((await import('./load.mjs')).COLUMNS).length)
})

test('an edited sentence, a new one and a removed one are each reported with their id', { skip }, async () => {
  const items = await realItems()
  const edited = items.map((i) => (i.id === '3.4' ? { ...i, text: `${i.text} (changed)`, fp: fingerprint(`${i.text} (changed)`) } : i))
  assert.deepEqual(kinds(audit({ repo: base, items: edited }).problems), ['sentence_changed:3.4'])
  const added = [...items, ...itemsOf([{ title: '3. Account and login', items: [] }]), { id: '3.8', section: 3, index: 8, text: 'A new sentence.', fp: fingerprint('A new sentence.') }]
  assert.deepEqual(kinds(audit({ repo: base, items: added }).problems), ['sentence_new:3.8'])
  assert.deepEqual(kinds(audit({ repo: base, items: items.filter((i) => i.id !== '10.1') }).problems), ['sentence_removed:10.1'])
  const spacing = items.map((i) => (i.id === '3.4' ? { ...i, text: `  ${i.text}\n`, fp: fingerprint(`  ${i.text}\n`) } : i))
  assert.deepEqual(audit({ repo: base, items: spacing }).problems, [], 'whitespace is not an edit')
})

test('a new column that can hold personal data, and a decision for a column that is gone, are reported', { skip }, async () => {
  const items = await realItems()
  const schema = base.read(PATHS.schema)
  assert.deepEqual(kinds(audit({ repo: overlay({ [PATHS.schema]: `${schema}\nmodel Extra {\n  id String @id\n  phone String?\n}\n` }), items }).problems), ['column_new:Extra.phone'])
  const without = schema.replace(/^\s*userAgent\s+String\?\n(?=\s*userId\s+String\n\s*user\s+User\s+@relation\(fields: \[userId\][^\n]*\n\s*createdAt)/m, '')
  assert.notEqual(without, schema)
  assert.ok(kinds(audit({ repo: overlay({ [PATHS.schema]: without }), items }).problems).includes('column_stale:Session.userAgent'))
  assert.deepEqual(kinds(audit({ repo: overlay({ [PATHS.schema]: undefined }), items }).problems).filter((k) => k.startsWith('schema_unreadable')), [`schema_unreadable:${PATHS.schema}`])
})

test('a check that answers differently than it was reviewed is reported, whether the code or the text moved', { skip }, async () => {
  const items = await realItems()
  const auth = base.read(PATHS.auth)
  const noHook = auth.replace('ipAddress: null, userAgent: null', 'ipAddress: undefined')
  assert.notEqual(noHook, auth)
  const regressed = audit({ repo: overlay({ [PATHS.auth]: noHook }), items })
  assert.deepEqual(kinds(regressed.problems).sort(), ['gap_without_finding:session-no-ip-ua', 'verdict_changed:session-no-ip-ua'], 'a new gap has no finding yet')
  assert.equal(regressed.gaps.find((g) => g.check === 'session-no-ip-ua').finding, '-', 'and is listed under a dash')
  const said = items.map((i) => (i.id === '3.2' ? { ...i, text: `${i.text} We also keep the Discord tokens.`, fp: fingerprint(`${i.text} We also keep the Discord tokens.`) } : i))
  assert.deepEqual(kinds(audit({ repo: base, items: said }).problems).sort(), ['sentence_changed:3.2', 'verdict_changed:oauth-tokens-stored'], 'a gap that the text closes asks for the ledger to be updated')
  const missing = audit({ repo: overlay({ [PATHS.csp]: undefined }), items })
  assert.ok(kinds(missing.problems).includes('verdict_changed:no-third-party-scripts-fonts'))
  assert.match(missing.problems.find((p) => p.id === 'no-third-party-scripts-fonts').message, /answered unreadable, was reviewed as holds/)
  assert.equal(missing.gaps.some((g) => g.check === 'no-third-party-scripts-fonts' || g.check === 'browser-third-party-contacts'), false, 'unreadable is not a gap')
  assert.equal(missing.results.get('no-third-party-scripts-fonts').verdict, 'unreadable')
})

test('a ledger that contradicts itself is reported', { skip }, async () => {
  const items = await realItems()
  const run = () => kinds(audit({ repo: base, items }).problems)
  const entry = LEDGER.find((e) => e.id === '8.1')
  assert.deepEqual(patched(entry, 'checks', ['retention-jobs', 'nonsense'], run), ['check_unknown:8.1'])
  assert.deepEqual(patched(entry, 'kind', 'legal', run), ['kind_mismatch:8.1'])
  const legal = LEDGER.find((e) => e.id === '9.1')
  assert.deepEqual(patched(legal, 'checks', ['retention-jobs'], run), ['kind_mismatch:9.1'])
  const code = LEDGER.find((e) => e.id === '2.1')
  assert.deepEqual(patched(code, 'checks', [], () => run().sort()), ['check_unused:no-third-party-scripts-fonts', 'kind_mismatch:2.1'], 'a code sentence without a check, and a check no sentence names')
  assert.deepEqual(patched(EXPECTED, 'ai-support-gated', undefined, run), ['expected_missing:ai-support-gated'])
  assert.deepEqual(patched(GAP_FINDING, 'geo-retention', undefined, run), ['gap_without_finding:geo-retention'])
})

test('a check that speaks to a sentence that is gone, and a column that names one, are reported', { skip }, async () => {
  const items = await realItems()
  const run = () => kinds(audit({ repo: base, items }).problems)
  const check = CHECKS.find((c) => c.id === 'guild-join-scope')
  assert.deepEqual(patched(check, 'items', ['3.3', '99.9'], run), ['check_item_missing:guild-join-scope'])
  const column = COLUMNS['Session.token']
  assert.deepEqual(patched(column, 'covered', ['3.4', '99.9'], run), ['column_cover_missing:Session.token'])
})

test('the coverage counts every kind of sentence once, the gaps carry their facts, and the columns carry their decision', { skip }, async () => {
  const result = audit({ repo: base, items: await realItems() })
  assert.deepEqual(result.coverage, { sentences: 42, code: 24, organizational: 6, legal: 8, external: 3, unchecked: 1, withCheck: 24 })
  const geo = result.gaps.find((g) => g.check === 'geo-retention')
  assert.deepEqual([geo.finding, geo.items], ['F-035', ['5.4']])
  assert.match(geo.facts.join(' '), /24 hours/)
  const token = result.columns.find((c) => c.id === 'Session.token')
  assert.deepEqual(token, { id: 'Session.token', type: 'String', cls: 'credential', covered: ['3.4'], note: 'the session cookie' })
  assert.deepEqual(result.columns.map((c) => c.id), [...result.columns.map((c) => c.id)].sort((a, b) => a.localeCompare(b)), 'columns come in the order of the inventory')
  assert.equal(result.results.size, CHECKS.length)
})

