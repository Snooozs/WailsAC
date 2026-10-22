import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lintOne, rulesMod } from './load.mjs'
import { FIXTURES } from '../fixtures/migrations.mjs'

const found = (report) => new Set(report.findings.map((f) => `${f.rule}:${f.severity}`))
const ruleIds = (report) => new Set(report.findings.map((f) => f.rule))

for (const fixture of FIXTURES) {
  test(`fixture: ${fixture.id}`, () => {
    const report = lintOne(fixture.sql, { largeTables: ['bans', 'players'] })
    const have = found(report)
    for (const e of fixture.expect ?? []) assert.ok(have.has(e), `${fixture.id}: expected ${e}, got ${[...have].sort()}\n${report.findings.map((f) => f.message).join('\n')}`)
    for (const rule of fixture.absent ?? []) assert.ok(!ruleIds(report).has(rule), `${fixture.id}: ${rule} must not be reported, got ${[...have].sort()}\n${report.findings.filter((f) => f.rule === rule).map((f) => f.message).join('\n')}`)
    if (fixture.quiet) assert.deepEqual(report.findings.filter((f) => f.severity === 'error').map((f) => f.rule), [], fixture.id)
  })
}

test('rule ids in findings are all documented', () => {
  for (const fixture of FIXTURES) for (const f of lintOne(fixture.sql).findings) assert.ok(f.rule in rulesMod.RULES, f.rule)
})

test('findings carry a 1-based line and the statement index', () => {
  const report = lintOne('-- header\nALTER TABLE "a" ADD COLUMN "x" TEXT;\n\nALTER TABLE "a" DROP COLUMN "y";')
  const drop = report.findings.find((f) => f.rule === 'M1')
  assert.equal(drop.line, 4)
  assert.equal(drop.stmt, 1)
})

test('only tables that already exist count: a table created in the same file is empty and unlocked', () => {
  const sql = 'CREATE TABLE "t" ("id" TEXT, "n" INT);\nALTER TABLE "t" ALTER COLUMN "n" SET NOT NULL;\nALTER TABLE "t" ADD COLUMN "z" TEXT NOT NULL;\nCREATE UNIQUE INDEX "t_u" ON "t"("id");\nALTER TABLE "t" DROP COLUMN "n";'
  assert.deepEqual([...found(lintOne(sql, { largeTables: ['t'] }))], [])
})

test('a new table is exempt from every narrowing rule', () => {
  const sql = [
    'CREATE TABLE "t" ("id" TEXT, "n" INT);',
    'ALTER TABLE "t" ALTER COLUMN "n" TYPE BIGINT;',
    'ALTER TABLE "t" ADD COLUMN "g" INT GENERATED ALWAYS AS ("n" * 2) STORED NOT NULL;',
    'ALTER TABLE "t" ADD COLUMN "z" TEXT DEFAULT gen_random_uuid()::text;',
    'ALTER TABLE "t" ADD CONSTRAINT "c1" CHECK ("n" > 0);',
    'ALTER TABLE "t" ADD CONSTRAINT "c2" PRIMARY KEY ("id");',
    'ALTER TABLE "t" DROP CONSTRAINT "c1";',
    'ALTER TABLE "t" ALTER COLUMN "n" DROP DEFAULT;',
    'CREATE UNIQUE INDEX "t_u" ON "t"("n");',
    'CREATE INDEX "t_i" ON "t"("n");',
    'CREATE TABLE "gone" ("id" TEXT);',
    'DROP TABLE "gone";',
  ].join('\n')
  assert.deepEqual([...found(lintOne(sql, { largeTables: ['t'] }))], [])
})

test('existing tables get each narrowing rule, with the right severity', () => {
  const has = (sql, ...expected) => { const f = found(lintOne(sql, { largeTables: ['big'] })); for (const e of expected) assert.ok(f.has(e), `${sql} -> ${[...f]} lacks ${e}`) }
  has('ALTER TABLE "t" ADD PRIMARY KEY ("id");', 'M3:warn')
  has('ALTER TABLE "t" ADD COLUMN "g" INT GENERATED ALWAYS AS ("n" * 2) STORED;', 'M4:warn')
  assert.ok(!found(lintOne('ALTER TABLE "t" ADD COLUMN "g" INT GENERATED ALWAYS AS (1) STORED NOT NULL;')).has('M3:error'), 'a generated column has a value for every row')
  has('ALTER TABLE "t" ALTER COLUMN "n" TYPE BIGINT;', 'M3:error', 'M4:warn')
  has('ALTER TABLE "big" ALTER COLUMN "n" TYPE BIGINT;', 'M3:error', 'M4:error')
  has('ALTER TABLE "t" DROP CONSTRAINT "c";', 'M1:warn')
  has('ALTER TABLE "t" ADD COLUMN "z" TEXT DEFAULT gen_random_uuid()::text;', 'M4:warn')
  has('ALTER TABLE "big" ADD COLUMN "z" TEXT DEFAULT gen_random_uuid()::text;', 'M4:error')
  has('ALTER TABLE "t" ADD CONSTRAINT "ck" CHECK ("n" > 0);', 'M3:warn', 'M4:info')
  has('ALTER TABLE "big" ADD CONSTRAINT "ck" CHECK ("n" > 0);', 'M4:error')
  has('ALTER TABLE "t" ADD CONSTRAINT "u" UNIQUE ("n");', 'M3:warn', 'M4:info')
  has('ALTER TABLE "t" ADD CONSTRAINT "f" FOREIGN KEY ("n") REFERENCES "p"("id");', 'M3:warn', 'M4:info')
  has('ALTER TABLE "big" ADD CONSTRAINT "f" FOREIGN KEY ("n") REFERENCES "p"("id");', 'M4:error')
  has('ALTER TABLE "big" ALTER COLUMN "n" SET NOT NULL;', 'M3:error', 'M4:error')
  has('ALTER TABLE "t" ALTER COLUMN "n" SET NOT NULL;', 'M3:error', 'M4:info')
  has('CREATE UNIQUE INDEX "i" ON "big"("n");', 'M3:warn', 'M4:error')
  has('CREATE INDEX "i" ON "t"("n");', 'M4:info')
  has('CREATE INDEX CONCURRENTLY "i" ON "big"("n");')
  assert.ok(![...found(lintOne('CREATE INDEX CONCURRENTLY "i" ON "big"("n");', { largeTables: ['big'] }))].some((f) => f.startsWith('M4')), 'a concurrent build blocks nobody')
})

test('messages say what is true', () => {
  const msg = (sql, rule, options = {}) => lintOne(sql, options).findings.filter((f) => f.rule === rule).map((f) => f.message)
  assert.match(msg('DELETE FROM "t";', 'M1')[0], /without WHERE/)
  assert.doesNotMatch(msg('DELETE FROM "t" WHERE a = 1;', 'M1')[0], /without WHERE/)
  assert.match(msg('UPDATE "t" SET a = 1;', 'M5')[0], /No WHERE: every row/)
  assert.doesNotMatch(msg('UPDATE "t" SET a = 1 WHERE b = 2;', 'M5')[0], /No WHERE/)
  assert.match(msg('ALTER TABLE "t" ADD COLUMN "z" TEXT DEFAULT mystery();', 'M4')[0], /may rewrite/)
  assert.match(msg('ALTER TABLE "t" ADD COLUMN "z" TEXT DEFAULT random()::text;', 'M4')[0], /rewrites the table/)
  assert.match(msg('ALTER TABLE "t" ADD COLUMN "z" TEXT DEFAULT random()::text;', 'M4')[0], /volatile default/)
  assert.match(msg('ALTER TABLE "t" ADD COLUMN "z" BIGSERIAL;', 'M4')[0], /a sequence/)
  assert.match(msg('ALTER TABLE "t" ADD COLUMN "z" INT GENERATED ALWAYS AS (1) STORED;', 'M4')[0], /generated value/)
  assert.match(msg('CREATE INDEX "i" ON "t"("a");', 'M4')[0], /CONCURRENTLY/)
  assert.match(msg('ALTER TABLE "t" ADD CONSTRAINT "c" FOREIGN KEY ("a") REFERENCES "p"("id") NOT VALID;', 'M3')[0], /NOT VALID/)
})

test('IF EXISTS does not hide the finding, the message says what it means', () => {
  const report = lintOne('ALTER TABLE "a" DROP COLUMN IF EXISTS "x";\nDROP TABLE IF EXISTS "b";')
  assert.equal(report.findings.length, 2)
  assert.ok(report.findings.every((f) => /IF EXISTS/.test(f.message)))
})

test('every column of a multi-action ALTER TABLE is judged', () => {
  const report = lintOne('ALTER TABLE "a" DROP COLUMN "x", DROP COLUMN "y", ADD COLUMN "z" TEXT NOT NULL;')
  assert.equal(report.findings.filter((f) => f.rule === 'M1').length, 2)
  assert.equal(report.findings.filter((f) => f.rule === 'M3').length, 1)
})

test('a keyword inside a string, a comment or a quoted name is not a keyword', () => {
  const sql = `-- DROP TABLE "x";\nALTER TABLE "notes" ADD COLUMN "drop" TEXT DEFAULT 'DROP COLUMN a; TRUNCATE b';\n/* DELETE FROM "x" */\nCREATE INDEX "truncate" ON "notes"("drop");`
  const report = lintOne(sql)
  assert.deepEqual([...ruleIds(report)].filter((r) => r !== 'M4'), [])
})

test('schema-qualified and unquoted names are folded like PostgreSQL does', () => {
  const report = lintOne('ALTER TABLE public.Bans ADD CONSTRAINT x UNIQUE (a);', { largeTables: ['bans'] })
  assert.ok(found(report).has('M4:error'), 'Bans folds to bans, which is large')
  const quoted = lintOne('ALTER TABLE public."Bans" ADD CONSTRAINT x UNIQUE (a);', { largeTables: ['bans'] })
  assert.ok(!found(quoted).has('M4:error'), '"Bans" is another table than bans')
})

test('acknowledgements', async (t) => {
  const drop = 'ALTER TABLE "a" DROP COLUMN "x";'
  await t.test('a file-wide marker with a reason waives the rule everywhere in the file', () => {
    const report = lintOne(`-- wails-migration-ok: M1 column unused since release 0.4.30, checked with the owner\n${drop}\nALTER TABLE "a" DROP COLUMN "y";`)
    assert.deepEqual(report.failing, [])
    assert.ok(report.findings.filter((f) => f.rule === 'M1').every((f) => f.acked && /unused since/.test(f.ackReason)))
  })
  await t.test('a marker directly above a statement waives that statement only', () => {
    const report = lintOne(`ALTER TABLE "a" ADD COLUMN "z" TEXT;\n-- wails-migration-ok: M1 owner approved this drop on 2026-10-22\n${drop}\n\nALTER TABLE "a" DROP COLUMN "y";`)
    assert.equal(report.failing.length, 1)
    assert.equal(report.failing[0].line, 5)
    assert.equal(report.findings.filter((f) => f.acked).length, 1)
  })
  await t.test('a marker separated by a blank line belongs to nothing and is reported', () => {
    const report = lintOne(`ALTER TABLE "a" ADD COLUMN "z" TEXT;\n-- wails-migration-ok: M1 owner approved this drop on 2026-10-22\n\n${drop}`)
    assert.equal(report.failing.filter((f) => f.rule === 'M1').length, 1)
    assert.ok(report.findings.some((f) => f.rule === 'ACK'))
  })
  await t.test('a marker without a reason does not count and is an error itself', () => {
    const report = lintOne(`-- wails-migration-ok: M1\n${drop}`)
    assert.equal(report.failing.filter((f) => f.rule === 'M1').length, 1)
    assert.ok(report.failing.some((f) => f.rule === 'ACK'))
  })
  await t.test('a marker that matches nothing, or names an unknown rule, is a warning', () => {
    const unused = lintOne(`-- wails-migration-ok: M2 nothing is renamed here at all\n${drop}`)
    assert.ok(unused.findings.some((f) => f.rule === 'ACK' && /matches no finding/.test(f.message)))
    const unknown = lintOne(`-- wails-migration-ok: M99 this rule does not exist\n${drop}`)
    assert.ok(unknown.findings.some((f) => f.rule === 'ACK' && /unknown rule/.test(f.message)))
  })
  await t.test('acknowledging M5 does not acknowledge M12', () => {
    const sql = `-- wails-migration-ok: M5 backfill approved by the owner for this step\nUPDATE "licenses" SET "configuration" = "configuration" || '{"A": true}', "policyRevision" = "policyRevision" + 1;`
    const report = lintOne(sql)
    assert.deepEqual(report.failing.map((f) => f.rule), ['M12'])
  })
  await t.test('a block comment marker works too', () => {
    const report = lintOne(`/* wails-migration-ok: M1 old table, rows exported on 2026-10-20 */\nDROP TABLE "a";`)
    assert.deepEqual(report.failing, [])
  })
  await t.test('a rule is matched case-insensitively and a trailing colon is tolerated', () => {
    const report = lintOne(`-- wails-migration-ok: m1: owner approved the drop in the ticket\n${drop}`)
    assert.deepEqual(report.failing, [])
  })
})

test('history: findings older than the cut are kept but never fail', () => {
  const files = [
    { name: '20260801000000_old', sql: 'DROP TABLE "a";' },
    { name: '20261001000000_new', sql: 'DROP TABLE "b";' },
  ]
  const report = rulesMod.lint(files, { since: '20260930000000' })
  assert.equal(report.findings.length, 2)
  assert.deepEqual(report.findings.map((f) => f.historic), [true, false])
  assert.deepEqual(report.failing.map((f) => f.migration), ['20261001000000_new'])
  assert.equal(rulesMod.lint(files).failing.length, 2)
})

test('files are linted in name order whatever order they arrive in', () => {
  const files = [{ name: '20260902_b', sql: 'UPDATE "licenses" SET "configuration" = \'{}\';' }, { name: '20260901_a', sql: 'ALTER TABLE "licenses" ADD COLUMN "policyRevision" INT NOT NULL DEFAULT 1;' }]
  const report = rulesMod.lint(files)
  assert.deepEqual(report.migrations.map((m) => m.name), ['20260901_a', '20260902_b'])
  assert.ok(report.findings.some((f) => f.rule === 'M7'), 'the column exists by then, so the missing bump is flagged')
  const early = rulesMod.lint([{ name: '20260902_b', sql: files[0].sql }, { name: '20260903_c', sql: 'SELECT 1;' }])
  assert.ok(!early.findings.some((f) => f.rule === 'M7'), 'before policyRevision exists the rule does not apply')
})

test('the large-table list is an option and defaults to the tables that grow with players and logs', () => {
  const sql = 'CREATE INDEX "x" ON "bans"("a");'
  assert.equal(lintOne(sql).findings.find((f) => f.rule === 'M4').severity, 'error')
  assert.equal(lintOne(sql, { largeTables: [] }).findings.find((f) => f.rule === 'M4').severity, 'info')
})

test('policy table and columns are options', () => {
  const sql = 'UPDATE "tenants" SET "rules" = \'{"A": true}\';'
  const report = lintOne(sql, { policyTable: 'tenants', policyColumns: ['rules'], policyRevisionColumn: 'rev' })
  assert.deepEqual([...ruleIds(report)].sort(), ['M12', 'M5', 'M7'])
})

test('the failing list is exactly the unacknowledged, non-historic errors', () => {
  const report = lintOne('DROP TABLE "a";\nCREATE INDEX "i" ON "notes"("x");\nCREATE UNIQUE INDEX "u" ON "notes"("y");')
  assert.deepEqual(report.failing.map((f) => f.rule), ['M1'])
})

test('policy data: the rules look at the right table, the right column and the right value', () => {
  const rules = (sql, options) => [...new Set(lintOne(sql, options).findings.map((f) => f.rule))].sort()
  assert.deepEqual(rules(`UPDATE "other" SET "configuration" = '{"A": true}';`), ['M5'], 'another table')
  assert.deepEqual(rules(`UPDATE "licenses" SET "name" = '{"A": true}';`), ['M5'], 'another column of licenses')
  assert.deepEqual(rules(`UPDATE "licenses" SET "name" = '{"A": true}', "configuration" = '{}', "policyRevision" = 2;`), ['M5'], 'an assignment is read for its own column')
  assert.deepEqual(rules(`UPDATE "licenses" SET "configuration" = '{}', "name" = '{"A": true}';`), ['M5', 'M7'], 'and not for its neighbour')
  assert.deepEqual(rules(`ALTER TABLE "other" ALTER COLUMN "configuration" SET DEFAULT '{"A": true}';`), [], 'a default on another table')
  assert.deepEqual(rules(`ALTER TABLE "licenses" ALTER COLUMN "name" SET DEFAULT '{"A": true}';`), [], 'a default on another column')
  assert.deepEqual(rules(`ALTER TABLE "licenses" ALTER COLUMN "settings" SET DEFAULT '{"A": true}';`), ['M12'])
  assert.deepEqual(rules(`UPDATE "licenses" SET "gameplayProofEnabled" = 'true'::boolean, "policyRevision" = 2;`), ['M12', 'M5'])
  assert.deepEqual(rules(`UPDATE "licenses" SET "gameplayProofEnabled" = true, "policyRevision" = 2;`), ['M12', 'M5'])
  assert.deepEqual(rules(`UPDATE "licenses" SET "gameplayProofEnabled" = false, "policyRevision" = 2;`), ['M5'])
  assert.deepEqual(rules(`UPDATE "licenses" SET "settings" = 'true'::text, "policyRevision" = 2;`), ['M5'], 'a text literal is no switch')
  assert.deepEqual(rules(`WITH u AS (UPDATE "licenses" SET "policyRevision" = 1, "configuration" = '{}') SELECT '{"a": true}'`), ['M5'], 'a literal after the CTE is not part of the assignment')
  assert.deepEqual(rules(`UPDATE "tenants" SET "rules" = '{"A": true}', "rev" = "rev" + 1;`, { policyTable: 'tenants', policyColumns: ['rules'], policyRevisionColumn: 'rev' }), ['M12', 'M5'], 'the revision column is an option')
})

test('policy data: a column list assigns every column it names, SET (a, b) = (...)', () => {
  const rules = (sql, options) => [...new Set(lintOne(sql, options).findings.map((f) => f.rule))].sort()
  // the first version read only `SET a = ...`; an UPDATE with a column list produced no policy finding at all (found by a surviving mutation)
  assert.deepEqual(rules(`UPDATE "licenses" SET ("configuration", "name") = ('{}', 'x');`), ['M5', 'M7'], 'a policy column inside the list, no bump')
  assert.deepEqual(rules(`UPDATE "licenses" SET ("configuration", "policyRevision") = ('{}', 2);`), ['M5'], 'the bump is inside the list too')
  assert.deepEqual(rules(`UPDATE "licenses" SET ("gameplayProofEnabled", "policyRevision") = (true, 2);`), ['M12', 'M5'])
  assert.deepEqual(rules(`UPDATE "licenses" SET ("name", "policyRevision") = ('{"A": true}', 2);`), ['M5'], 'no policy column in the list')
  const m12 = (sql) => lintOne(sql).findings.filter((f) => f.rule === 'M12').map((f) => /`licenses`\.`(\w+)`/.exec(f.message)[1])
  assert.deepEqual(m12(`UPDATE "licenses" SET ("configuration", "settings") = ('{"A": true}', '{}'), "policyRevision" = 2;`), ['configuration'], 'each column is read against its own value')
  assert.deepEqual(m12(`UPDATE "licenses" SET ("configuration", "settings") = ('{}', '{"A": true}'), "policyRevision" = 2;`), ['settings'])
  assert.deepEqual(m12(`UPDATE "licenses" SET ("configuration", "settings") = (SELECT '{"A": true}', '{}'), "policyRevision" = 2;`), ['configuration', 'settings'], 'a sub-select is read as a whole, which errs towards the owner')
  assert.deepEqual(rules(`UPDATE "licenses" SET "name" = 'x', ("settings", "configuration") = ('{}', '{}');`), ['M5', 'M7'], 'a list next to a plain assignment')
  assert.deepEqual(rules(`UPDATE "licenses" SET ("configuration", "policyRevision") = (SELECT '{}', 2 FROM "x");`), ['M5'], 'a sub-select on the right')
  assert.deepEqual(rules(`WITH u AS (UPDATE "licenses" SET ("name", "x") = ('a', 'b') RETURNING 1) SELECT 1;`), ['M5'], 'the same inside a WITH')
  const list = lintOne(`UPDATE "licenses" SET ("configuration", "policyRevision") = ('{}', 2) WHERE "id" = 1;`)
  assert.ok(!list.findings[0].message.includes('No WHERE'), 'the WHERE after a column list is the UPDATE\'s')
})

test('enum values: only a literal that can be the new value is flagged, and an explicit cast to another type is not an error', () => {
  const f = (sql) => lintOne(sql).findings.filter((x) => x.rule === 'M9').map((x) => x.severity)
  assert.deepEqual(f(`ALTER TYPE "Kind" ADD VALUE 'C';\nUPDATE "t" SET k = 'C'::"Kind";`), ['error'])
  assert.deepEqual(f(`ALTER TYPE "Kind" ADD VALUE 'C';\nUPDATE "t" SET k = 'C'::text;`), ['warn'])
  assert.deepEqual(f(`ALTER TYPE "Kind" ADD VALUE 'C';\nUPDATE "t" SET k = 'C'::kind;`), ['error'], 'the type name folds like PostgreSQL folds it')
  assert.deepEqual(f(`ALTER TYPE "Kind" ADD VALUE 'C';\nUPDATE "t" SET k = 'D';`), [])
  assert.deepEqual(f(`UPDATE "t" SET k = 'C';\nALTER TYPE "Kind" ADD VALUE 'C';`), [], 'used before it is added')
  assert.deepEqual(f(`ALTER TYPE "Kind" ADD VALUE 'C';\nSELECT 1;\nUPDATE "t" SET k = 'C'::"Kind";`), ['error'], 'any later statement')
})

test('the header: what counts as a claim, and where the header is', () => {
  const m6 = (sql) => lintOne(sql).findings.some((f) => f.rule === 'M6')
  assert.equal(m6('-- Additive.\nDROP TABLE "a";'), true)
  assert.equal(m6('-- The additives table.\nDROP TABLE "a";'), false, 'a word that merely contains additive')
  assert.equal(m6('-- Nothing dropped here.\nDROP TABLE "a";'), true)
  assert.equal(m6('-- nothing is renamed\nDROP TABLE "a";'), true)
  assert.equal(m6('-- Something unrelated.\nDROP TABLE "a";'), false)
  assert.equal(m6('DROP TABLE "a";\n-- this is additive\nSELECT 1;'), false, 'a comment after the first statement is not the header')
  assert.equal(m6('-- additive\nALTER TABLE "t" ALTER COLUMN "n" TYPE BIGINT;'), true, 'narrowing contradicts the claim')
  assert.equal(m6('-- additive\nALTER TABLE "licenses" ALTER COLUMN "configuration" SET DEFAULT \'{"A": true}\';'), true, 'turning something on contradicts the claim')
  assert.equal(m6('-- additive\nCREATE UNIQUE INDEX "i" ON "t"("a");'), false, 'a warning does not')
  assert.equal(m6('-- additive\nCREATE INDEX "i" ON "t"("a");'), false)
  assert.equal(m6('/* first block */\n\n-- second block, additive\nDROP TABLE "a";'), true, 'the comments directly before the first statement are the header')
})

test('acknowledgements: where a marker may stand and how it is read', () => {
  const drop = 'DROP TABLE "a";\nDROP TABLE "b";'
  const ok = '-- wails-migration-ok: M1 owner approved both drops in the ticket'
  assert.deepEqual(lintOne(`-- title of the file\n${ok}\n${drop}`).failing, [], 'a marker above the first statement covers the file even when it is not on line 1')
  assert.deepEqual(lintOne(`/* long header\n  wails-migration-ok: M1 owner approved both drops in the ticket\n  more text */\n${drop}`).failing, [], 'the marker may sit on any line of a block comment')
  assert.equal(lintOne(`-- ${ok.slice(3)}\nDROP TABLE "a";\n\nDROP TABLE "b";`).failing.length, 0, 'the first statement is covered by the file-wide marker, the second too')
  const two = lintOne(`DROP TABLE "x";\n${ok}\nDROP TABLE "a";\n\nDROP TABLE "b";`)
  assert.deepEqual(two.failing.map((f) => f.line), [1, 5], 'a marker after the first statement covers only the statement under it')
  assert.deepEqual(lintOne(`-- wails-migration-ok: M99 this rule does not exist at all\nSELECT 1;`).findings.filter((f) => f.rule === 'ACK').map((f) => f.message.includes('unknown rule')), [true])
  assert.deepEqual(lintOne(`-- wails-migration-ok: ACK we tried to silence the checker itself\nSELECT 1;`).findings.filter((f) => f.rule === 'ACK').map((f) => f.message.includes('unknown rule')), [true], 'ACK cannot be acknowledged')
})

test('history: the cut is exclusive and per file name', () => {
  const report = rulesMod.lint([{ name: '20261001000000_x', sql: 'DROP TABLE "a";' }], { since: '20261001000000' })
  assert.equal(report.findings[0].historic, false, 'a file named exactly like the cut is current')
  assert.equal(report.failing.length, 1)
})

test('history: a file named exactly like the cut is current, the one just before it is historic', () => {
  const sql = 'DROP TABLE "a";'
  assert.equal(rulesMod.lint([{ name: '20261001000000', sql }], { since: '20261001000000' }).findings[0].historic, false)
  assert.equal(rulesMod.lint([{ name: '20260930235959', sql }], { since: '20261001000000' }).findings[0].historic, true)
})

test('SELECT is information only', () => {
  assert.deepEqual([...found(lintOne('SELECT 1;'))], ['M8:info'])
  assert.deepEqual(lintOne('SELECT 1;').failing, [])
})

test('M12: a table or column named like the policy ones is not enough', () => {
  assert.deepEqual([...found(lintOne(`UPDATE "licenses" SET "settings" = 'true'::jsonb, "policyRevision" = 2;`))].sort(), ['M12:error', 'M5:error'])
})

test('a lexing error is an error and stops nothing else from being reported', () => {
  const r = lintOne(`DROP TABLE "a";\nSELECT 'oops;`)
  assert.deepEqual([...found(r)].sort(), ['M0:error', 'M1:error', 'M8:info'])
})
