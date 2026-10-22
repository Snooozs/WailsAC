// analyze() on a small invented world where every rule has a case that fires and one that must stay quiet.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzeMod, ts } from './load.mjs'

const model = (name, body, attrs = []) => `model ${name} {\n  id String @id\n${body.map((l) => `  ${l}`).join('\n')}\n${attrs.map((l) => `  ${l}`).join('\n')}\n}\n`
const schemaText = [
  model('Parent', ['a String', 'b String', 'bigs Big[]'], ['@@unique([a, b])']),
  model('Big', ['ownerId String', 'createdAt DateTime', 'name String', 'kind String', 'parentId String', 'parent Parent @relation(fields: [parentId], references: [id], onDelete: Cascade)'], ['@@index([ownerId, createdAt])', '@@index([kind])']),
  model('Small', ['k String', 'multis Multi[]']),
  model('Ghost', ['g String']),
  model('Kid1', ['parentId String', 'parent Parent @relation(fields: [parentId], references: [id], onDelete: SetNull)'], ['@@index([parentId])']),
  model('Kid2', ['x String', 'parentId String', 'parent Parent @relation(fields: [parentId], references: [id], onDelete: Cascade)'], ['@@index([x, parentId])']),
  model('Kid3a', ['aId String', 'bId String', 'y String', 'parent Parent @relation(fields: [aId, bId], references: [a, b])'], ['@@index([aId, y])']),
  model('Kid3b', ['aId String', 'bId String', 'parent Parent @relation(fields: [aId, bId], references: [a, b])'], ['@@index([bId, aId])']),
  model('Kid3c', ['aId String', 'bId String', 'z String', 'parent Parent @relation(fields: [aId, bId], references: [a, b])'], ['@@index([aId, bId, z])']),
  model('Kid4', ['parentId String', 'parent Parent @relation(fields: [parentId], references: [id])'], ['@@index([parentId])']),
  model('Multi', ['parentId String', 'smallId String', 'parent Parent @relation(fields: [parentId], references: [id])', 'small Small @relation(fields: [smallId], references: [id])']),
  model('Dup', ['k String @unique'], ['@@index([k])']),
  model('Pre', ['a String', 'b String'], ['@@index([a, b])']),
  model('Twin', ['t String'], ['@@index([t])']),
  model('Part', ['p String', 'q String'], ['@@index([p])']),
  model('Uniq', ['u String', 'v String'], ['@@unique([u])', '@@index([u, v])']),
].join('\n')

const table = (name, cols) => `CREATE TABLE "${name}" (${['id', ...cols].map((c) => `"${c}" TEXT`).join(', ')}, CONSTRAINT "${name}_pkey" PRIMARY KEY ("id"));`
const migrations = [{
  name: '001_init',
  sql: [
    table('Parent', ['a', 'b']), 'CREATE UNIQUE INDEX "Parent_a_b_key" ON "Parent"("a", "b");',
    table('Big', ['ownerId', 'createdAt', 'name', 'kind', 'parentId']), 'CREATE INDEX "Big_ownerId_createdAt_idx" ON "Big"("ownerId", "createdAt");', 'CREATE INDEX "Big_name_idx" ON "Big"("name");',
    table('Small', ['k']), table('Multi', ['parentId', 'smallId']),
    table('Kid1', ['parentId']), 'CREATE INDEX "Kid1_open" ON "Kid1"("parentId") WHERE "id" IS NOT NULL;',
    table('Kid2', ['x', 'parentId']), 'CREATE INDEX "Kid2_x_parentId_idx" ON "Kid2"("x", "parentId");',
    table('Kid3a', ['aId', 'bId', 'y']), 'CREATE INDEX "Kid3a_idx" ON "Kid3a"("aId", "y");',
    table('Kid3b', ['aId', 'bId']), 'CREATE INDEX "Kid3b_idx" ON "Kid3b"("bId", "aId");',
    table('Kid3c', ['aId', 'bId', 'z']), 'CREATE INDEX "Kid3c_idx" ON "Kid3c"("aId", "bId", "z");',
    table('Kid4', ['parentId']), 'CREATE INDEX "Kid4_parentId_idx" ON "Kid4"("parentId");',
    table('Dup', ['k']), 'CREATE UNIQUE INDEX "Dup_k_key" ON "Dup"("k");', 'CREATE INDEX "Dup_k_idx" ON "Dup"("k");',
    table('Pre', ['a', 'b']), 'CREATE INDEX "Pre_a_idx" ON "Pre"("a");', 'CREATE INDEX "Pre_a_b_idx" ON "Pre"("a", "b");',
    table('Twin', ['t']), 'CREATE INDEX "Twin_t_idx" ON "Twin"("t");', 'CREATE INDEX "Twin_t_idx2" ON "Twin"("t");',
    table('Part', ['p', 'q']), 'CREATE INDEX "Part_p_idx" ON "Part"("p");', 'CREATE INDEX "Part_p_q_open" ON "Part"("p", "q") WHERE "q" IS NOT NULL;',
    table('Uniq', ['u', 'v']), 'CREATE UNIQUE INDEX "Uniq_u_key" ON "Uniq"("u");', 'CREATE INDEX "Uniq_u_v_idx" ON "Uniq"("u", "v");',
  ].join('\n'),
}]

const q = (body) => `export async function f(db) {\n  ${body}\n}\n`
const files = {
  'dbonly.ts': q('await db.big.findMany({ where: { name } });'),
  'schemaonly.ts': q('await db.big.findMany({ where: { kind } });'),
  'smallscan.ts': q('await db.small.findMany({ where: { k } });'),
  'unfiltered.ts': q('await db.big.findMany();'),
  'limited.ts': q('await db.big.findMany({ take: 5 });'),
  'wipe.ts': q('await db.big.deleteMany();'),
  'counted.ts': q('await db.big.count();'),
  'point.ts': q('await db.big.findUnique({ where: { id } });'),
  'text.ts': q('await db.big.findMany({ where: { name: { contains: s } } });'),
  'sortneeded.ts': q('await db.big.findMany({ where: { ownerId }, orderBy: { name: "asc" } });'),
  'sortcovered.ts': q('await db.big.findMany({ where: { ownerId }, orderBy: { createdAt: "desc" } });'),
  'spread.ts': q('await db.big.findMany({ where: { ownerId, ...extra } });'),
  'opaque.ts': q('await db.big.findMany(args);'),
  'load.ts': q('await db.parent.findMany({ include: { bigs: true } });'),
  'load3.ts': q('await db.small.findMany({ include: { multis: true } });'),
  'load2.ts': q('await db.kid4.findMany({ include: { parent: { include: { bigs: { select: { id: true } } } } } });'),
}

const result = analyzeMod.analyze({ ts, schemaText, migrations, files, largeModels: ['Big', 'Kid2', 'Pre'] })
const at = (file, rule) => result.findings.filter((f) => f.rule === rule && f.where.startsWith(`${file}:2 `))
const rules = (file) => result.findings.filter((f) => f.where.startsWith(`${file}:2 `)).map((f) => f.rule).sort()

test('I1: a scan of a large table is reported, a scan of a small table is not', () => {
  assert.deepEqual(rules('schemaonly.ts'), ['D2', 'I1'])
  assert.deepEqual(rules('smallscan.ts'), [])
  assert.equal(at('schemaonly.ts', 'I1')[0].severity, 'warn')
})

test('D2: the database verdict decides; an index only in the database or only in the schema changes the verdict and says so', () => {
  assert.deepEqual(rules('dbonly.ts'), ['D2'], 'served by an index the schema does not know: no scan, but the difference is shown')
  assert.deepEqual(rules('schemaonly.ts'), ['D2', 'I1'], 'declared in the schema, never created: the database scans')
  const located = result.located.find((l) => l.query.file === 'schemaonly.ts')
  assert.deepEqual([located.result.verdict, located.resultSchema.verdict], ['scan', 'indexed'])
  const other = result.located.find((l) => l.query.file === 'dbonly.ts')
  assert.deepEqual([other.result.verdict, other.resultSchema.verdict], ['indexed', 'scan'])
})

test('I2: an unfiltered read of a large table without take; not with take, not a write, not a count, not a point lookup', () => {
  assert.deepEqual(rules('unfiltered.ts'), ['I2'])
  for (const f of ['limited.ts', 'wipe.ts', 'counted.ts', 'point.ts']) assert.deepEqual(rules(f), [], f)
})

test('I3: a text match on a large table; I4: a sort after the index, not when the index gives the order', () => {
  assert.deepEqual(rules('text.ts'), ['I1', 'I3'])
  assert.deepEqual(at('text.ts', 'I3')[0].severity, 'info')
  assert.deepEqual(rules('sortneeded.ts'), ['I4'])
  assert.deepEqual(rules('sortcovered.ts'), [])
})

test('I5: a filter that could not be read is said so, with a spread or a variable argument', () => {
  assert.deepEqual(rules('spread.ts'), ['I5'])
  assert.deepEqual(rules('opaque.ts'), ['I5'])
})

test('D1: the index differences between schema.prisma and the migrations, and a model without a table', () => {
  assert.deepEqual(result.drift.map((d) => [d.model, d.schemaOnly, d.dbOnly]), [
    ['Big', ['plain:kind'], ['plain:name']],
    ['Ghost', ['unique:id'], []],
    ['Kid1', ['plain:parentId'], ['plain:parentId:partial']],
    ['Pre', [], ['plain:a']],
    ['Part', [], ['plain:p,q:partial']],
  ])
  const messages = result.findings.filter((f) => f.rule === 'D1').map((f) => `${f.where}: ${f.message}`)
  assert.equal(messages.length, 7)
  assert.ok(messages.some((m) => m.includes('Ghost') && m.includes('declares unique:id') && m.includes('never create it')))
  assert.ok(messages.some((m) => m.includes('Big') && m.includes('has plain:name') && m.includes('does not declare it')))
})

test('F1: a foreign key needs an index that starts with its columns, in any order; a partial index does not count', () => {
  const state = Object.fromEntries(result.foreignKeys.map((fk) => [`${fk.model}.${fk.columns.join(',')}`, fk.indexed]))
  assert.deepEqual(state, {
    'Big.parentId': false,
    'Kid1.parentId': false, // only a partial index
    'Kid2.parentId': false, // index (x, parentId): parentId is not leading
    'Kid3a.aId,bId': false, // (aId, y): only the first column leads
    'Kid3b.aId,bId': true, // (bId, aId)
    'Kid3c.aId,bId': true, // (aId, bId, z)
    'Kid4.parentId': true,
    'Multi.parentId': false,
    'Multi.smallId': false,
  })
  assert.equal(result.foreignKeys.length, 9, 'a list relation (Parent.bigs) is not a foreign key')
  assert.deepEqual(result.foreignKeys.find((fk) => fk.model === 'Big'), { model: 'Big', field: 'parent', columns: ['parentId'], references: 'Parent', onDelete: 'Cascade', indexed: false, loadedBy: ['load.ts:2', 'load2.ts:2'] })
  assert.deepEqual(result.foreignKeys.map((fk) => [`${fk.model}.${fk.columns.join(',')}`, fk.loadedBy]).filter(([, sites]) => sites.length), [['Big.parentId', ['load.ts:2', 'load2.ts:2']], ['Multi.smallId', ['load3.ts:2']]], 'only the key an include really loads (not the other key of the same child), with each site once')
  assert.match(result.findings.find((f) => f.rule === 'F1' && f.where === 'Big.parentId').message, /; loaded by include at load\.ts:2, load2\.ts:2$/)
  assert.ok(!result.findings.find((f) => f.rule === 'F1' && f.where === 'Kid2.parentId').message.includes('loaded by'))
  const f1 = result.findings.filter((f) => f.rule === 'F1').map((f) => [f.where, f.severity]).sort()
  assert.deepEqual(f1, [['Big.parentId', 'warn'], ['Kid1.parentId', 'info'], ['Kid2.parentId', 'warn'], ['Kid3a.aId,bId', 'info'], ['Multi.parentId', 'info'], ['Multi.smallId', 'info']])
})

test('X1: a plain index that is a leading prefix of another is reported; unique, primary, partial and the longer index never are', () => {
  const x1 = result.findings.filter((f) => f.rule === 'X1')
  assert.deepEqual(x1.map((f) => [f.where, f.severity]).sort(), [['Dup.Dup_k_idx', 'info'], ['Pre.Pre_a_idx', 'warn'], ['Twin.Twin_t_idx2', 'info']])
  const text = (where) => x1.find((f) => f.where === where).message
  assert.match(text('Dup.Dup_k_idx'), /\(k\) is a leading prefix of Dup_k_key \(k, unique\).*schema\.prisma declares it/)
  assert.match(text('Pre.Pre_a_idx'), /\(a\) is a leading prefix of Pre_a_b_idx \(a, b\).*only the database has it/)
  assert.match(text('Twin.Twin_t_idx2'), /prefix of Twin_t_idx \(t\)/, 'of two identical indexes the later one is reported')
  assert.ok(!x1.some((f) => f.where.startsWith('Part.')), 'a partial index covers nothing')
  assert.ok(!x1.some((f) => f.where.startsWith('Uniq.')), 'a unique index is never reported, and (u, v) is not a prefix of it')
  assert.ok(!x1.some((f) => /_key|_pkey/.test(f.where)))
})

test('the located queries carry file, line, model and operation; indexes per model are exposed for the oracle', () => {
  assert.equal(result.located.length, Object.keys(files).length)
  assert.deepEqual(result.dbIndexes.Big.map((i) => [i.name, i.columns.join(',')]).sort(), [['Big_name_idx', 'name'], ['Big_ownerId_createdAt_idx', 'ownerId,createdAt'], ['Big_pkey', 'id']])
  assert.deepEqual(result.schemaIndexes.Big.map((i) => [i.unique, i.primary, i.columns.join(',')]).sort(), [[false, false, 'kind'], [false, false, 'ownerId,createdAt'], [true, true, 'id']])
  assert.equal(result.dbIndexes.Kid1[1].partial, true)
})

test('the default large-model list covers the models that grow with customer data', () => {
  for (const m of ['Ban', 'Player', 'PlayerIdentifier', 'PlayerSession', 'ServerLog', 'AuditEvent', 'ServerMetrics']) assert.ok(analyzeMod.LARGE_MODELS.includes(m), m)
  const defaulted = analyzeMod.analyze({ ts, schemaText, migrations, files: { 'x.ts': q('await db.ban.findMany({ where: { reason } });') } })
  assert.equal(defaulted.located.length, 0, 'a model that is not in this schema is not a query')
})
