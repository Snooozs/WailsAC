// The hand-written fixtures applied to PostgreSQL 16 on a small schema with one row per table: what the database did must
// be what the linter said, and the two statements PostgreSQL itself refuses (M9, M10) must be the ones it flags.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { rulesMod } from './load.mjs'
import { applyMigration, completenessProblems, seed } from './effects.mjs'
import { FIXTURES, BASE_SCHEMA } from '../fixtures/migrations.mjs'
import { postgresAvailable, startTempPostgres } from '../../../tools/tmp-postgres.mjs'

const skip = !postgresAvailable() && 'no local PostgreSQL server'
let pg = null
before(async () => { if (!skip) { pg = await startTempPostgres(); pg.createDb('fx') } })
after(() => pg?.stop())

function freshDatabase() {
  pg.run(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;\n${BASE_SCHEMA}`, { db: 'fx', quiet: true })
  const s = seed(pg, 'fx')
  assert.deepEqual(s.failed ?? [], [])
}

for (const fixture of FIXTURES.filter((f) => !f.skipPg)) {
  test(`oracle: ${fixture.id}`, { skip }, () => {
    freshDatabase()
    const report = rulesMod.lint([{ name: '20270101000000_fixture', sql: fixture.sql }], { largeTables: ['bans', 'players'] })
    const rules = new Set(report.findings.map((f) => f.rule))
    if (fixture.pgFails) {
      const r = applyMigration(pg, 'fx', fixture.sql)
      assert.equal(r.ok, false, 'PostgreSQL accepts the file although the linter says it fails')
      assert.match(r.error, fixture.pgFails)
      assert.ok(rules.has('M9') || rules.has('M10'), 'and the linter flags it')
      return
    }
    if (fixture.pgFailsAsOneString) {
      const r = pg.simple(fixture.sql, { db: 'fx' })
      assert.equal(r.ok, false)
      assert.match(r.stderr, fixture.pgFailsAsOneString)
      assert.ok(rules.has('M10'))
      return
    }
    const effect = applyMigration(pg, 'fx', fixture.sql)
    assert.equal(effect.ok, true, `${fixture.id}: ${effect.error}`)
    assert.equal(Boolean(effect.failedWithRows), Boolean(fixture.failsWithRows), `${fixture.id}: fails with rows = ${effect.failedWithRows}`)
    if (fixture.failsWithRows) {
      // the failure is what the M3 error predicts; the effect itself is read from the emptied retry
      assert.ok(report.findings.some((f) => f.rule === 'M3' && f.severity === 'error'))
      return
    }
    assert.deepEqual(completenessProblems(effect, rules), [], fixture.id)
    // precision for the clear cases: an error that is not conditional on row contents did something
    const errorRules = (fixture.expect ?? []).filter((e) => /^M[1235]:error$/.test(e))
    if (errorRules.length && !fixture.noop && !fixture.conditional) {
      const did = effect.catalog.lost.length + effect.catalog.narrowed.length + effect.catalog.redefined.length + effect.rows.changed.length + effect.rows.lost.length + effect.rows.added.length
      assert.ok(did > 0, `${fixture.id}: the linter reports ${errorRules} but the database changed nothing`)
    }
    if (fixture.noop) {
      assert.equal(effect.catalog.lost.length + effect.rows.lost.length, 0, 'an IF EXISTS drop of something that is not there removes nothing')
    }
  })
}

test('the fixtures cover every rule the linter has', () => {
  const covered = new Set(FIXTURES.flatMap((f) => (f.expect ?? []).map((e) => e.split(':')[0])))
  const missing = Object.keys(rulesMod.RULES).filter((r) => r !== 'ACK' && !covered.has(r))
  assert.deepEqual(missing, [])
})
