// The 44 real migrations, applied in order to a throwaway PostgreSQL 16 that holds one coherent row in every table.
// What each migration really did (catalog and rows) is compared with what the linter says about the file.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { realMigrations, rulesMod, classifyMod } from './load.mjs'
import { applyMigration, completenessProblems, seed } from './effects.mjs'
import { postgresAvailable, startTempPostgres } from '../../../tools/tmp-postgres.mjs'

const files = realMigrations()
const skip = (!postgresAvailable() && 'no local PostgreSQL server') || (!files && 'Panel migrations not found')
let pg = null
const effects = new Map()
const seedFailures = []
const emptyRun = []

before(async () => {
  if (skip) return
  pg = await startTempPostgres()
  pg.createDb('seeded')
  pg.createDb('empty')
  for (const file of files) {
    const result = applyMigration(pg, 'seeded', file.sql)
    effects.set(file.name, result)
    if (!result.ok) throw new Error(`${file.name} does not apply even without rows: ${result.error}`)
    const s = seed(pg, 'seeded')
    if (s.failed?.length) seedFailures.push([file.name, s.failed])
    const e = pg.tryRun(file.sql, { db: 'empty', single: true })
    emptyRun.push([file.name, e.ok])
  }
})
after(() => pg?.stop())

const standalone = (file) => rulesMod.lint([file], { policyRevisionIntroduced: true })
const chain = () => rulesMod.lint(files, { since: '20260930000000' })
const rulesIn = (findings) => new Set(findings.map((f) => f.rule))

test('every migration applies in order, and the synthetic rows reach every table', { skip }, () => {
  assert.equal(effects.size, files.length)
  assert.deepEqual(seedFailures, [])
})

test('from an empty database (what the CI deploy does) all 44 apply; with one row per table exactly two fail and are retried on empty tables', { skip }, () => {
  assert.deepEqual(emptyRun.filter(([, ok]) => !ok), [])
  const failing = [...effects].filter(([, r]) => r.failedWithRows).map(([name, r]) => [name, r.failedWithRows.replace(/^psql:<stdin>:\d+: /, '')])
  assert.deepEqual(failing, [
    ['20260711223205_ingress_secret_encrypted', 'ERROR:  column "ingressSecretEncrypted" of relation "licenses" contains null values'],
    ['20260713021806_extend_payments_and_api_keys', 'ERROR:  column "ownerId" of relation "pending_payments" contains null values'],
  ])
})

test('a migration that fails when rows exist is one the linter calls an error (M3: NOT NULL column without default)', { skip }, () => {
  for (const [name, r] of effects) {
    if (!r.failedWithRows) continue
    const report = standalone(files.find((f) => f.name === name))
    assert.ok(report.findings.some((f) => f.rule === 'M3' && f.severity === 'error' && /NOT NULL without DEFAULT/.test(f.message)), name)
  }
})

test('completeness: whatever a migration took away, tightened or wrote is reported by some rule', { skip }, () => {
  for (const file of files) {
    const problems = completenessProblems(effects.get(file.name), rulesIn(standalone(file).findings))
    assert.deepEqual(problems, [], file.name)
  }
})

test('precision: every DROP finding without IF EXISTS names something that PostgreSQL really lost', { skip }, () => {
  const noOps = []
  for (const file of files) {
    const effect = effects.get(file.name)
    const lost = new Set([...effect.catalog.lost, ...effect.catalog.redefined])
    const ops = classifyMod.classifyFile(file.sql).ops
    for (const op of ops) {
      const key = { drop_table: `table:${op.name}`, drop_column: `column:${op.table}.${op.column}`, drop_type: `type:${op.name}`, drop_index: `index:${op.name}`, drop_constraint: `constraint:${op.name}@${op.table}` }[op.kind]
      if (!key) continue
      if (lost.has(key)) continue
      assert.ok(op.detail.ifExists, `${file.name}: ${key} is reported but nothing was lost and there is no IF EXISTS`)
      noOps.push(`${file.name}: ${key}`)
    }
  }
  // IF EXISTS statements that removed nothing: Prisma-style unique indexes are not constraints, a table dropped before is gone.
  assert.deepEqual(noOps, ['20260726090000_server_history_controls: constraint:bans_licenseId_playerId_key@bans'])
})

test('precision: M3 findings on types, NOT NULL and unique indexes match what the catalog shows', { skip }, () => {
  for (const file of files) {
    const effect = effects.get(file.name)
    const narrowed = effect.catalog.narrowed
    const createdHere = new Set()
    for (const op of classifyMod.classifyFile(file.sql).ops) {
      if (op.kind === 'create_table') createdHere.add(op.table)
      if (createdHere.has(op.table)) continue
      if (op.kind === 'alter_column_type') assert.ok(narrowed.some((n) => n.startsWith(`type:${op.table}.${op.column}:`)), `${file.name}: type change of ${op.table}.${op.column}`)
      if (op.kind === 'set_not_null') assert.ok(narrowed.includes(`not-null:${op.table}.${op.column}`), `${file.name}: SET NOT NULL ${op.table}.${op.column}`)
      if (op.kind === 'create_index' && op.detail.unique) assert.ok(narrowed.includes(`unique-index:${op.name}`), `${file.name}: unique index ${op.name}`)
      if (op.kind === 'add_constraint' && ['unique', 'primary_key', 'foreign_key', 'check'].includes(op.detail.constraintKind)) assert.ok(narrowed.some((n) => n.includes(`:${op.detail.constraintName}@${op.table}`)) || effect.catalog.redefined.includes(`constraint:${op.detail.constraintName}@${op.table}`), `${file.name}: ${op.detail.constraintKind} ${op.detail.constraintName}`)
    }
  }
})

test('M12 matches the database: a migration that changes the licenses default gets M12 exactly when the default afterwards switches something on', { skip }, () => {
  const hasTrue = (json) => { try { return JSON.stringify(JSON.parse(json.replace(/^'|'::jsonb$/g, '').replace(/''/g, "'"))).includes(':true') } catch { return null } }
  let compared = 0
  for (const file of files) {
    const before = effects.get(file.name).before.columns['licenses.configuration']?.default
    const after = effects.get(file.name).after.columns['licenses.configuration']?.default
    if (before === after) continue
    const defaultOn = hasTrue(after)
    assert.notEqual(defaultOn, null, `${file.name}: default not readable: ${after}`)
    const flagged = standalone(file).findings.some((f) => f.rule === 'M12' && /database default/.test(f.message))
    assert.equal(flagged, defaultOn, `${file.name}: default on=${defaultOn}, flagged=${flagged}`)
    compared++
  }
  assert.ok(compared >= 5, `${compared} default changes compared`)
})

test('M7 matches the rows: configuration or settings changed without policyRevision changing is flagged, and only that', { skip }, () => {
  const report = chain()
  const flagged = new Set(report.findings.filter((f) => f.rule === 'M7').map((f) => f.migration))
  const observed = new Set()
  let introduced = false
  for (const file of files) {
    const effect = effects.get(file.name)
    if (effect.after.columns['licenses.policyRevision']) introduced = true
    const changed = effect.rows.columns.licenses ?? []
    if (introduced && effect.before.columns['licenses.policyRevision'] && changed.some((c) => ['configuration', 'settings', 'gameplayProofEnabled'].includes(c)) && !changed.includes('policyRevision')) observed.add(file.name)
  }
  assert.deepEqual([...flagged].sort(), [...observed].sort())
  assert.deepEqual([...flagged], ['20260813160000_disable_unverified_detection_rollout'])
})

test('with the history cut at the release (rule 4, 2026-09-30) nothing fails; only the unique indexes of 20261010 remain as warnings', { skip }, () => {
  const report = chain()
  assert.deepEqual(report.failing, [])
  const recent = report.findings.filter((f) => !f.historic && f.severity !== 'info')
  assert.deepEqual(recent.map((f) => `${f.migration.slice(0, 14)} ${f.rule} ${f.severity}`), ['20261010120000 M3 warn', '20261010120000 M3 warn'])
})

test('the same files without the cut fail: the pre-release history contains real violations of rule 4', { skip }, () => {
  const report = rulesMod.lint(files)
  const rules = new Set(report.failing.map((f) => f.rule))
  for (const r of ['M1', 'M3', 'M5', 'M7', 'M12']) assert.ok(rules.has(r), r)
})
