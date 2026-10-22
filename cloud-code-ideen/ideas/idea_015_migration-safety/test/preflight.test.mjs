// Each pre-flight query is held to PostgreSQL: on random small tables it finds something exactly when the statement
// fails, and for the real migration 20261010 it finds the same duplicate groups as the query the Panel's owner wrote by hand.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { classifyMod, reportMod, rulesMod, sqlMod, realMigrations } from './load.mjs'
import { postgresAvailable, startTempPostgres } from '../../../tools/tmp-postgres.mjs'

const { preflightQueries } = await import(new URL('preflight.ts', process.env.LINT_SRC ? `file://${process.env.LINT_SRC}/` : new URL('../src/', import.meta.url)).href)

const queriesFor = (sql) => classifyMod.classifyFile(sql).ops.flatMap((op) => preflightQueries(op))
const one = (sql) => { const q = queriesFor(sql); assert.equal(q.length, 1, sql); return q[0] }

test('unique index: duplicates among rows without NULLs, partial predicate included', () => {
  assert.equal(one('CREATE UNIQUE INDEX i ON "t" ("a", "b")').sql, 'SELECT "a", "b", COUNT(*) AS rows\nFROM "t"\nWHERE "a" IS NOT NULL AND "b" IS NOT NULL\nGROUP BY "a", "b"\nHAVING COUNT(*) > 1\nORDER BY rows DESC')
  assert.match(one('CREATE UNIQUE INDEX i ON t (a) WHERE c > 2').sql, /WHERE "a" IS NOT NULL AND \(c > 2\)/)
  assert.doesNotMatch(one('CREATE UNIQUE INDEX i ON t (a, b) NULLS NOT DISTINCT').sql, /IS NOT NULL/)
  assert.equal(one('CREATE UNIQUE INDEX i ON t (a DESC NULLS LAST, b text_pattern_ops)').sql.split('\n')[0], 'SELECT "a", "b", COUNT(*) AS rows')
  assert.match(one('CREATE UNIQUE INDEX i ON public."Odd Name" ("we""ird")').sql, /FROM "Odd Name"\nWHERE "we""ird" IS NOT NULL/)
})

test('no query where none can be written: plain index, expression index, NOT VALID, USING INDEX, new table', () => {
  assert.deepEqual(queriesFor('CREATE INDEX i ON t (a)'), [])
  assert.deepEqual(queriesFor('CREATE UNIQUE INDEX i ON t (lower(a))'), [])
  assert.deepEqual(queriesFor('ALTER TABLE t ADD CONSTRAINT c CHECK (a > 0) NOT VALID'), [])
  assert.deepEqual(queriesFor('ALTER TABLE t ADD CONSTRAINT c FOREIGN KEY (a) REFERENCES p(id) NOT VALID'), [])
  assert.deepEqual(queriesFor('ALTER TABLE t ADD CONSTRAINT c UNIQUE USING INDEX ix'), [])
  assert.deepEqual(queriesFor('ALTER TABLE t ADD CONSTRAINT c FOREIGN KEY (a) REFERENCES p'), [], 'the referenced columns are unknown')
  assert.deepEqual(queriesFor('ALTER TABLE t ADD CONSTRAINT c FOREIGN KEY (a, b) REFERENCES p (x)'), [], 'PostgreSQL rejects different column counts; no query is built from a pairing that cannot exist')
  assert.deepEqual(queriesFor('ALTER TABLE t ALTER COLUMN a TYPE bigint'), [])
  assert.deepEqual(queriesFor('ALTER TABLE t ADD COLUMN z int NOT NULL DEFAULT 0'), [])
  assert.deepEqual(queriesFor('ALTER TABLE t ADD COLUMN z int NOT NULL GENERATED ALWAYS AS (a + 1) STORED'), [], 'a generated column has a value for every row')
  assert.deepEqual(queriesFor('CREATE UNIQUE INDEX i ON t ((a + 1))'), [], 'an expression in parentheses')
  assert.deepEqual(queriesFor('CREATE UNIQUE INDEX i ON t (a COLLATE "C")'), [], 'a collation is not covered: the tool says nothing rather than something it cannot check')
  assert.deepEqual(queriesFor('CREATE UNIQUE INDEX i ON t USING btree'), [], 'no column list')
  assert.deepEqual(queriesFor('ALTER TABLE t ADD PRIMARY KEY USING INDEX ix'), [])
})

test('the other forms', () => {
  assert.match(one('ALTER TABLE t ALTER COLUMN b SET NOT NULL').sql, /^SELECT COUNT\(\*\) AS rows_with_null FROM "t" WHERE "b" IS NULL$/)
  assert.match(one('ALTER TABLE t ADD COLUMN z int NOT NULL').sql, /^SELECT COUNT\(\*\) AS existing_rows FROM "t"$/)
  assert.match(one('ALTER TABLE t ADD CONSTRAINT u UNIQUE (a, b)').sql, /GROUP BY "a", "b"/)
  const pk = queriesFor('ALTER TABLE t ADD PRIMARY KEY (a, b)')
  assert.equal(pk.length, 2)
  assert.match(pk[1].sql, /WHERE "a" IS NULL OR "b" IS NULL/)
  const fk = one('ALTER TABLE t ADD CONSTRAINT f FOREIGN KEY (a, c) REFERENCES public.p (x, y) ON DELETE CASCADE')
  assert.equal(fk.sql, 'SELECT COUNT(*) AS orphans\nFROM "t" c\nWHERE c."a" IS NOT NULL AND c."c" IS NOT NULL\n  AND NOT EXISTS (SELECT 1 FROM "p" p WHERE p."x" = c."a" AND p."y" = c."c")')
  assert.match(one('ALTER TABLE t ADD CONSTRAINT k CHECK (a > 2 OR b = \'x\')').sql, /WHERE NOT \(a > 2 OR b = 'x'\)$/)
})

test('every query is one read-only SELECT', () => {
  const sql = `ALTER TABLE t ALTER COLUMN b SET NOT NULL, ADD COLUMN z int NOT NULL, ADD CONSTRAINT u UNIQUE (a), ADD PRIMARY KEY (a), ADD CONSTRAINT f FOREIGN KEY (a) REFERENCES p (x), ADD CONSTRAINT k CHECK (a > 1);\nCREATE UNIQUE INDEX i ON t (a) WHERE a > 1;`
  const queries = queriesFor(sql)
  assert.ok(queries.length >= 7)
  for (const query of queries) {
    assert.match(query.sql, /^SELECT /)
    assert.equal(sqlMod.splitStatements(query.sql).statements.length, 1)
    assert.ok(query.what.length > 10 && query.failsWhen.length > 5)
  }
})

test('the script prints the queries of current findings only, historic ones on request', () => {
  const files = [{ name: '20260801000000_old', sql: 'CREATE UNIQUE INDEX "i" ON "t"("a");' }, { name: '20261101000000_new', sql: 'CREATE UNIQUE INDEX "j" ON "t"("b");' }]
  const report = rulesMod.lint(files, { since: '20260930000000' })
  const current = reportMod.formatPreflight(report)
  assert.match(current, /20261101000000_new:1/)
  assert.doesNotMatch(current, /20260801000000_old/)
  const all = reportMod.formatPreflight(report, { showHistoric: true })
  assert.match(all, /20260801000000_old:1[\s\S]*20261101000000_new:1/)
})

test('findings of the linter carry the queries', () => {
  const report = rulesMod.lint([{ name: '20270101000000_x', sql: 'CREATE UNIQUE INDEX "i" ON "t"("a");\nALTER TABLE "t" ALTER COLUMN "b" SET NOT NULL;\nCREATE TABLE "n" ("a" TEXT);\nCREATE UNIQUE INDEX "n_i" ON "n"("a");' }])
  const withQueries = report.findings.filter((f) => f.preflight?.length)
  assert.deepEqual(withQueries.map((f) => f.rule + ':' + f.line), ['M3:1', 'M3:2'])
})

test('a query that is not exactly one SELECT is dropped, whatever the migration text contains', () => {
  assert.deepEqual(queriesFor('ALTER TABLE t ADD CONSTRAINT c CHECK (a > 1 OR (SELECT 1); DROP TABLE x)'), [], 'a semicolon inside the expression')
  assert.deepEqual(queriesFor("ALTER TABLE t ADD CONSTRAINT c CHECK (a > 1 OR b = 'unterminated)"), [], 'an unterminated string')
  assert.equal(queriesFor("ALTER TABLE t ADD CONSTRAINT c CHECK (b = 'a;b')").length, 1, 'a semicolon inside a string is fine')
  assert.equal(queriesFor('CREATE UNIQUE INDEX i ON t (a) WHERE b = $$x;y$$').length, 1, 'and inside a dollar quote')
  assert.deepEqual(queriesFor("CREATE UNIQUE INDEX i ON t (a) WHERE b = 'x"), [], 'a predicate with an unterminated string')
  assert.deepEqual(queriesFor('CREATE UNIQUE INDEX i ON t (a) WHERE b = $$x'), [], 'and with an unterminated dollar quote')
})

test('the module itself refuses to return a query that is not one complete statement (an operation built by hand)', () => {
  const tokens = (text) => sqlMod.tokenize(text).tokens.filter((t) => t.kind !== 'space' && t.kind !== 'comment')
  const op = (predicate) => ({ kind: 'create_index', stmt: 0, line: 1, table: 't', detail: { unique: true, columns: ['a'], predicate: tokens(predicate), nullsNotDistinct: false } })
  assert.equal(preflightQueries(op('b = 1')).length, 1)
  assert.deepEqual(preflightQueries(op('b = 1; DROP TABLE x')), [], 'a second statement')
  assert.deepEqual(preflightQueries(op("b = 'x")), [], 'an unterminated string')
  assert.deepEqual(preflightQueries({ ...op('b = 1'), table: undefined }), [], 'no table')
})

test('the script: comments cannot carry SQL, the wrapper is read-only, an empty selection says so', () => {
  const report = rulesMod.lint([{ name: '20270101000000_odd\nname', sql: 'CREATE UNIQUE INDEX "i" ON "we\nird"("a");' }])
  const script = reportMod.formatPreflight(report)
  assert.match(script, /^-- Pre-flight queries/)
  assert.match(script, /\nBEGIN READ ONLY;\n/)
  assert.match(script, /\nROLLBACK;$/)
  const parsed = sqlMod.splitStatements(script)
  assert.deepEqual(parsed.statements.map((s) => s.tokens[0].text.toUpperCase()), ['BEGIN', 'SELECT', 'ROLLBACK'], 'a newline in a name stays inside the comment line')
  assert.equal(parsed.errors.length, 0)
  const none = reportMod.formatPreflight(rulesMod.lint([{ name: '20270101000000_a', sql: 'ALTER TABLE "t" ADD COLUMN "x" TEXT;' }]))
  assert.match(none, /-- No pre-flight query applies/)
  assert.deepEqual(sqlMod.splitStatements(none).statements.map((s) => s.tokens[0].text.toUpperCase()), ['BEGIN', 'ROLLBACK'])
})

const skip = process.env.LINT_SRC ? 'mutation run: the PostgreSQL tests are not part of it' : (!postgresAvailable() && 'no local PostgreSQL server')
let pg = null
before(async () => { if (!skip) { pg = await startTempPostgres(); pg.createDb('pre') } })
after(() => pg?.stop())

const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }

test('oracle: on 300 random tables a query finds something exactly when the statement fails', { skip }, () => {
  const r = rng(77)
  const pick = (list) => list[Math.floor(r() * list.length)]
  const value = (domain) => (r() < 0.25 ? 'NULL' : String(pick(domain)))
  const text = (domain) => (r() < 0.25 ? 'NULL' : `'${pick(domain)}'`)
  const kinds = {
    'unique index (a, b)': (n) => `CREATE UNIQUE INDEX ix${n} ON t${n} (a, b)`,
    'partial unique index': (n) => `CREATE UNIQUE INDEX ix${n} ON t${n} (a) WHERE c > 1`,
    'unique index nulls not distinct': (n) => `CREATE UNIQUE INDEX ix${n} ON t${n} (a, b) NULLS NOT DISTINCT`,
    'unique constraint': (n) => `ALTER TABLE t${n} ADD CONSTRAINT u${n} UNIQUE (a, b)`,
    'primary key': (n) => `ALTER TABLE t${n} ADD PRIMARY KEY (a)`,
    'composite primary key': (n) => `ALTER TABLE t${n} ADD PRIMARY KEY (a, c)`,
    'set not null': (n) => `ALTER TABLE t${n} ALTER COLUMN b SET NOT NULL`,
    'not null column': (n) => `ALTER TABLE t${n} ADD COLUMN z int NOT NULL`,
    'foreign key': (n) => `ALTER TABLE t${n} ADD CONSTRAINT f${n} FOREIGN KEY (a) REFERENCES p${n} (x)`,
    'composite foreign key': (n) => `ALTER TABLE t${n} ADD CONSTRAINT f${n} FOREIGN KEY (a, c) REFERENCES p${n} (x, y)`,
    'check': (n) => `ALTER TABLE t${n} ADD CONSTRAINT k${n} CHECK (a > 2 OR b = 'x')`,
  }
  const names = Object.keys(kinds)
  const counts = Object.fromEntries(names.map((k) => [k, { fails: 0, passes: 0 }]))
  for (let n = 0; n < 300; n++) {
    const kind = names[n % names.length]
    const rows = Array.from({ length: r() < 0.25 ? 0 : Math.floor(r() * 10) }, () => `(${value([1, 2, 3])}, ${text(['x', 'y'])}, ${value([1, 2, 3])})`)
    const parents = Array.from({ length: Math.floor(r() * 4) }, () => `(${pick([1, 2, 3])}, ${pick([1, 2, 3])})`)
    pg.run(`CREATE TABLE t${n} (a int, b text, c int); ${rows.length ? `INSERT INTO t${n} VALUES ${rows.join(', ')};` : ''}
      CREATE TABLE p${n} (x int, y int, UNIQUE (x, y), UNIQUE (x)); ${parents.length ? `INSERT INTO p${n} VALUES ${[...new Map(parents.map((p) => [p.slice(1).split(',')[0], p])).values()].join(', ')};` : ''}`, { db: 'pre', quiet: true })
    const sql = kinds[kind](n)
    const queries = queriesFor(sql)
    assert.ok(queries.length >= 1, `${kind}: no query for ${sql}`)
    const found = queries.some((query) => {
      const out = pg.run(query.sql, { db: 'pre' }).trim()
      return /COUNT\(\*\) AS/i.test(query.sql) && !/GROUP BY/.test(query.sql) ? Number(out) > 0 : out !== ''
    })
    const fails = !pg.tryRun(`${sql};`, { db: 'pre', single: true }).ok
    assert.equal(found, fails, `${kind} on t${n}: preflight found=${found}, statement fails=${fails}\n${sql}\nrows ${rows.join(' ')} parents ${parents.join(' ')}`)
    counts[kind][fails ? 'fails' : 'passes']++
  }
  // both outcomes must occur for every kind, otherwise the comparison proves little
  for (const [kind, c] of Object.entries(counts)) assert.ok(c.fails >= 3 && c.passes >= 3, `${kind}: ${JSON.stringify(c)}`)
})

test('every generated query runs inside a read-only transaction', { skip }, () => {
  pg.run('CREATE TABLE ro_t (a int, b text, c int); CREATE TABLE ro_p (x int, y int, UNIQUE (x, y));', { db: 'pre', quiet: true })
  const sql = `ALTER TABLE ro_t ALTER COLUMN b SET NOT NULL, ADD COLUMN z int NOT NULL, ADD CONSTRAINT u UNIQUE (a, b), ADD CONSTRAINT f FOREIGN KEY (a, c) REFERENCES ro_p (x, y), ADD CONSTRAINT k CHECK (a > 1);\nCREATE UNIQUE INDEX i ON ro_t (a) WHERE a > 1;`
  const queries = queriesFor(sql)
  assert.ok(queries.length >= 6)
  pg.run(`BEGIN READ ONLY;\n${queries.map((x) => `${x.sql};`).join('\n')}\nCOMMIT;`, { db: 'pre', quiet: true })
})

test('for the real migration 20261010 the queries find the same duplicate groups as the hand-written check', { skip: skip || !realMigrations() }, () => {
  const file = realMigrations().find((m) => m.name.startsWith('20261010'))
  const generated = queriesFor(file.sql)
  assert.equal(generated.length, 2)
  const handWritten = readFileSync(new URL('../../../../Panel/packages/database/scripts/check-unique-duplicates.sql', import.meta.url), 'utf8')
  const hand = sqlMod.splitStatements(handWritten).statements.map((s) => s.text)
  assert.equal(hand.length, 2)
  const r = rng(5)
  for (let round = 0; round < 25; round++) {
    const accounts = Array.from({ length: 15 }, (_, i) => `('a${i}', '${['discord', 'github'][Math.floor(r() * 2)]}', '${Math.floor(r() * 4)}')`)
    const members = Array.from({ length: 15 }, (_, i) => `('m${i}', '${['L1', 'L2'][Math.floor(r() * 2)]}', ${r() < 0.3 ? 'NULL' : `'d${Math.floor(r() * 3)}'`})`)
    pg.run(`DROP TABLE IF EXISTS account, members; CREATE TABLE account (id text, "providerId" text NOT NULL, "accountId" text NOT NULL); CREATE TABLE members (id text, "licenseId" text NOT NULL, "discordId" text);
      INSERT INTO account VALUES ${accounts.join(', ')}; INSERT INTO members VALUES ${members.join(', ')};`, { db: 'pre', quiet: true })
    const keys = (sql, cols) => pg.run(`SELECT ${cols.map((c) => `"${c}"`).join(' || \'|\' || ')} || ':' || rows FROM (${sql.replace(/ORDER BY.*$/s, '')}) q ORDER BY 1`, { db: 'pre' }).trim()
    assert.equal(keys(generated[0].sql, ['providerId', 'accountId']), keys(hand[0], ['providerId', 'accountId']))
    assert.equal(keys(generated[1].sql, ['licenseId', 'discordId']), keys(hand[1], ['licenseId', 'discordId']))
  }
})
