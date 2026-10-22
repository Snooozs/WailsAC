import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SAMPLE_SCHEMA, migrationsMod, schemaMod } from './load.mjs'

const schema = schemaMod.parseSchema(SAMPLE_SCHEMA)

test('schema: models, tables, client names, enums', () => {
  assert.deepEqual(Object.keys(schema.models), ['Owner', 'Item', 'Tag'])
  assert.deepEqual(schema.enums, ['Kind'])
  assert.deepEqual(['Owner', 'Item', 'Tag'].map((m) => [schema.models[m].table, schema.models[m].client]), [['owners', 'owner'], ['items', 'item'], ['Tag', 'tag']])
})

test('schema: scalar columns, relations, foreign keys and delete behaviour; comments are ignored', () => {
  const item = schema.models.Item
  assert.deepEqual(schemaMod.columnsOfModel(item), ['id', 'ownerId', 'kind', 'name', 'createdAt', 'note'])
  assert.deepEqual([item.fields.owner.relation, item.fields.owner.fkFields, item.fields.owner.onDelete], [true, ['ownerId'], 'Cascade'])
  assert.deepEqual([item.fields.tags.relation, item.fields.tags.list, item.fields.tags.fkFields], [true, true, []])
  assert.equal(item.fields.note.optional, true)
  assert.equal(schema.models.Tag.fields.item.onDelete, 'SetNull')
  assert.ok(!('a' in item.fields) && item.fields.name.type === 'String')
})

test('schema: primary keys, uniques and indexes from field attributes and block attributes, sort options stripped', () => {
  const sig = (m) => schema.models[m].indexes.map((i) => `${i.kind}:${i.columns.join(',')}`).sort()
  assert.deepEqual(sig('Owner'), ['pk:id', 'unique:email'])
  assert.deepEqual(sig('Item'), ['index:kind', 'index:ownerId,createdAt', 'pk:id', 'unique:ownerId,name'])
  assert.deepEqual(sig('Tag'), ['pk:itemId,label'])
  assert.equal(schema.models.Item.indexes.find((i) => i.columns[0] === 'kind').name, 'kind_idx')
})

test('schema: a compound unique selector is the columns joined by an underscore, or its name', () => {
  assert.deepEqual(schemaMod.compoundUniqueColumns(schema.models.Item, 'ownerId_name'), ['ownerId', 'name'])
  assert.deepEqual(schemaMod.compoundUniqueColumns(schema.models.Tag, 'itemId_label'), ['itemId', 'label'])
  assert.equal(schemaMod.compoundUniqueColumns(schema.models.Item, 'ownerId_kind'), null)
  assert.equal(schemaMod.compoundUniqueColumns(schema.models.Item, 'kind'), null, 'a single-column index is not a compound unique')
  assert.equal(schemaMod.compoundUniqueColumns(schema.models.Owner, 'email'), null, 'a single-column unique is not a compound unique')
  assert.equal(schemaMod.compoundUniqueColumns(schema.models.Owner, 'id'), null, 'nor is a single-column primary key')
  const named = schemaMod.parseSchema('model L {\n  a String\n  b String\n  @@unique([a, b], name: "pair")\n}').models.L
  assert.deepEqual(schemaMod.compoundUniqueColumns(named, 'pair'), ['a', 'b'], 'an explicit name replaces the generated one')
  assert.deepEqual(schemaMod.compoundUniqueColumns(named, 'a_b'), ['a', 'b'], 'the generated name is accepted as well (lenient on purpose)')
})

const replay = (migs) => migrationsMod.replayMigrations(migs.map(([name, sql]) => ({ name, sql })))
const sigs = (tables, t) => [...(tables.get(t)?.indexes.values() ?? [])].map((i) => `${i.name}:${migrationsMod.signature(i)}`).sort()

test('migrations: primary key, plain and unique indexes, multi-line statements, comments', () => {
  const t = replay([['001_init', `
-- a comment with CREATE INDEX "ignored" ON "x"("y");
CREATE TABLE "items" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    CONSTRAINT "items_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "items_ownerId_idx" ON "items"("ownerId");
CREATE UNIQUE INDEX "items_ownerId_name_key"
  ON "items"("ownerId", "name");
`]])
  assert.deepEqual(sigs(t, 'items'), ['items_ownerId_idx:plain:ownerId', 'items_ownerId_name_key:unique:ownerId,name', 'items_pkey:unique:id'])
})

test('migrations: replayed in folder-name order whatever the argument order; drop index, drop table, rename, constraints', () => {
  const t = replay([
    ['003_later', `DROP INDEX "a_x_idx";\nALTER TABLE "b" RENAME TO "b2";\nALTER TABLE "c"\n  ADD CONSTRAINT "c_u" UNIQUE ("u");`],
    ['001_first', `CREATE TABLE "a" ("id" TEXT, CONSTRAINT "a_pkey" PRIMARY KEY ("id"));\nCREATE INDEX "a_x_idx" ON "a"("x");\nCREATE TABLE "b" ("id" TEXT);\nCREATE INDEX "b_y_idx" ON "b"("y");\nCREATE TABLE "c" ("id" TEXT);\nCREATE TABLE "d" ("id" TEXT);`],
    ['002_middle', `ALTER TABLE "c" ADD CONSTRAINT "c_old" UNIQUE ("o");\nDROP TABLE "d";`],
  ])
  assert.deepEqual(sigs(t, 'a'), ['a_pkey:unique:id'], 'the index created in 001 is gone after 003')
  assert.equal(t.has('b'), false)
  assert.deepEqual(sigs(t, 'b2'), ['b_y_idx:plain:y'], 'renamed table keeps its indexes')
  assert.deepEqual(sigs(t, 'c'), ['c_old:unique:o', 'c_u:unique:u'])
  assert.equal(t.has('d'), false)
})

test('migrations: a partial unique index is recorded as partial; DROP CONSTRAINT removes a unique constraint', () => {
  const t = replay([['001', `CREATE TABLE "s" ("id" TEXT, "playerId" TEXT, "leftAt" TIMESTAMP);\nCREATE UNIQUE INDEX "s_one_open" ON "s"("playerId") WHERE "leftAt" IS NULL;\nALTER TABLE "s" ADD CONSTRAINT "s_k" UNIQUE ("id");\nALTER TABLE "s" DROP CONSTRAINT "s_k";`]])
  assert.deepEqual(sigs(t, 's'), ['s_one_open:unique:playerId:partial'])
})

test('migrations: IF NOT EXISTS, USING btree and quoted names are accepted; a unique constraint is not a primary key', () => {
  const t = replay([['001', `CREATE TABLE "k" ("id" TEXT);\nCREATE INDEX IF NOT EXISTS "k_a_idx" ON "k" USING btree ("a");\nALTER TABLE "k" ADD CONSTRAINT "k_u" UNIQUE ("u");\nALTER TABLE "k" ADD CONSTRAINT "k_pk" PRIMARY KEY ("id");`]])
  assert.deepEqual(sigs(t, 'k'), ['k_a_idx:plain:a', 'k_pk:unique:id', 'k_u:unique:u'])
  const flags = (n) => { const i = t.get('k').indexes.get(n); return [i.unique, i.primary, i.partial] }
  assert.deepEqual(flags('k_u'), [true, false, false], 'a unique constraint is unique and not primary')
  assert.deepEqual(flags('k_pk'), [true, true, false])
  assert.deepEqual(flags('k_a_idx'), [false, false, false])
})

test('migrations: a statement ends at the semicolon; two statements on one line are both read', () => {
  const t = replay([['001', `CREATE TABLE "m" ("id" TEXT);\nCREATE INDEX "m_a" ON "m"("a");\nCREATE INDEX "m_b" ON "m"("b");`]])
  assert.deepEqual(sigs(t, 'm'), ['m_a:plain:a', 'm_b:plain:b'])
})

test('migrations: a partial index and a full one are different indexes', () => {
  const t = replay([['001', `CREATE TABLE "p" ("id" TEXT);\nCREATE INDEX "p_full" ON "p"("a");\nCREATE INDEX "p_part" ON "p"("a") WHERE "b" IS NULL;`]])
  assert.deepEqual(sigs(t, 'p'), ['p_full:plain:a', 'p_part:plain:a:partial'])
  assert.notEqual(migrationsMod.signature({ columns: ['a'], unique: false }), migrationsMod.signature({ columns: ['a'], unique: false, partial: true }))
})
