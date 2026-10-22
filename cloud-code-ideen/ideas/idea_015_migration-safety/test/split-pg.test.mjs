// PostgreSQL decides what a migration file means, so PostgreSQL is the oracle for the splitter: random files made of
// hostile statements are run whole (psql splits them itself) and statement by statement (split here). The statements
// must be the same ones, in the same order, with the same results.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { sqlMod } from './load.mjs'
import { postgresAvailable, startTempPostgres } from '../../../tools/tmp-postgres.mjs'

const skip = !postgresAvailable() && 'no local PostgreSQL server'
let pg = null
before(async () => { if (!skip) { pg = await startTempPostgres(); pg.createDb('split') } })
after(() => pg?.stop())

const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }

// Each fragment is one statement (or two, when it needs a marker): [text, expected output of the statement or null].
const fragments = (k) => [
  [`SELECT 'm${k}'`, `m${k}`],
  [`SELECT 'm${k}' /* ; */`, `m${k}`],
  [`SELECT $$;$$ || 'm${k}'`, `;m${k}`],
  [`SELECT 'it''s; ' || 'm${k}'`, `it's; m${k}`],
  [`SELECT E'a\\';b' || 'm${k}'`, `a';bm${k}`],
  [`SELECT E'\\\\' || 'm${k}'`, `\\m${k}`],
  [`SELECT 'a\\' || 'm${k}'`, `a\\m${k}`],
  [`SELECT $tag$ $$ ; $tag$ || 'm${k}'`, ` $$ ; m${k}`],
  [`-- ; comment ; ' $$\nSELECT 'm${k}'`, `m${k}`],
  [`/* a /* nested ; ' */ still ; $$ comment */ SELECT 'm${k}'`, `m${k}`],
  [`SELECT 1 AS "we;ird", 'm${k}'`, `1|m${k}`],
  [`SELECT 1 AS "a"";b", 'm${k}'`, `1|m${k}`],
  [`SELECT 7 AS a$$b$$c, 'm${k}'`, `7|m${k}`],
  [`SELECT 8 AS x$$y, 'm${k}'`, `8|m${k}`],
  [`SELECT 'm${k}' -- trailing; comment '\n`, `m${k}`],
  [`DO $$ BEGIN PERFORM 1; PERFORM 2; END $$`, null],
  [`DO $body$ BEGIN PERFORM '$$;'; END $body$`, null],
  [`CREATE FUNCTION f${k}() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; SELECT 2 + CASE WHEN true THEN 1 ELSE 0 END; END`, null],
  [`SELECT 'm${k}'::text`, `m${k}`],
]

function buildFile(seed) {
  const r = rng(seed)
  const count = 3 + Math.floor(r() * 9)
  const parts = []
  const expected = []
  for (let k = 0; k < count; k++) {
    const options = fragments(k)
    const [text, out] = options[Math.floor(r() * options.length)]
    parts.push(text)
    expected.push(out)
  }
  const separators = [';\n', ';\n\n', ' ;\n', ';;\n', ';\r\n', ';  -- end ; of line\n']
  let sql = parts.map((p, i) => p + (i === parts.length - 1 && r() < 0.5 ? '' : separators[Math.floor(r() * separators.length)])).join('')
  if (r() < 0.3) sql = `-- header ; with 'quote\n${sql}`
  return { sql, parts, expected }
}

test('the splitter finds exactly the statements PostgreSQL runs, on 150 random hostile files', { skip }, () => {
  for (let seed = 1; seed <= 150; seed++) {
    const { sql, parts, expected } = buildFile(seed)
    const split = sqlMod.splitStatements(sql)
    assert.deepEqual(split.errors, [], `seed ${seed}`)
    assert.equal(split.statements.length, parts.length, `seed ${seed}: ${split.statements.length} statements, expected ${parts.length}\n${sql}`)

    // the whole file through psql, which splits it itself: the markers come out in order
    const whole = pg.run(sql, { db: 'split', quiet: true }).split('\n').filter((l) => l !== '')
    const wantWhole = expected.filter((e) => e !== null)
    assert.deepEqual(whole, wantWhole, `seed ${seed}: whole-file output\n${sql}`)

    pg.run('DROP SCHEMA public CASCADE; CREATE SCHEMA public;', { db: 'split', quiet: true })
    // each statement alone, as split here: one result each (a merged pair or a cut string would fail or print two)
    const alone = split.statements.map((s) => pg.run(s.text, { db: 'split', quiet: true }).replace(/\n$/, ''))
    assert.deepEqual(alone, expected.map((e) => e ?? ''), `seed ${seed}: statement by statement\n${sql}`)
    pg.run('DROP SCHEMA public CASCADE; CREATE SCHEMA public;', { db: 'split', quiet: true })
  }
})

test('CREATE INDEX CONCURRENTLY next to another statement fails when the file arrives as one string, alone it works', { skip }, () => {
  pg.run('DROP TABLE IF EXISTS ct; CREATE TABLE ct (a int);', { db: 'split', quiet: true })
  const together = 'SELECT 1;\nCREATE INDEX CONCURRENTLY ct_a ON ct (a);'
  assert.equal(sqlMod.splitStatements(together).statements.length, 2)
  const bad = pg.simple(together, { db: 'split' })
  assert.equal(bad.ok, false)
  assert.match(bad.stderr, /cannot run inside a (transaction block|multi-command string)/)
  const alone = pg.simple('CREATE INDEX CONCURRENTLY ct_a ON ct (a);', { db: 'split' })
  assert.equal(alone.ok, true, alone.stderr)
})
