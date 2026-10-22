// The mapping from schema.prisma to DDL, written down by hand from Prisma's documented behaviour. test/pg.test.mjs then holds
// the same mapping to the 44 migrations Prisma itself wrote.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expected, parser } from './load.mjs'

const { expectedDdl, derivedName, q } = expected
const ddl = (text) => { const s = parser.parseSchema(text); assert.deepEqual(s.errors, [], JSON.stringify(s.errors)); return expectedDdl(s) }
const statements = (text) => ddl(text).statements

test('quoting and derived names', () => {
  assert.equal(q('a"b'), '"a""b"')
  assert.equal(derivedName('t', ['a'], 'key'), 't_a_key')
  assert.equal(derivedName('t', ['a', 'b'], 'idx'), 't_a_b_idx')
  assert.equal(derivedName('t', [], 'pkey'), 't_pkey')
  // the real name of the long unique index of event_routes: table and columns cut so that the suffix stays, 63 characters
  const long = derivedName('event_routes', ['licenseId', 'resource', 'runtime', 'direction', 'eventName', 'sourceFile', 'sourceLine'], 'key')
  assert.equal(long, 'event_routes_licenseId_resource_runtime_direction_eventName_key')
  assert.equal(long.length, 63)
  assert.equal(derivedName('x'.repeat(70), ['a'], 'idx').length, 63)
  assert.equal(derivedName('x'.repeat(70), ['a'], 'idx'), `${'x'.repeat(59)}_idx`)
  assert.equal(derivedName('x'.repeat(70), [], 'pkey'), `${'x'.repeat(58)}_pkey`)
  assert.equal(derivedName('t'.repeat(55), ['a'], 'key'), `${'t'.repeat(55)}_a_key`, 'a name that fits is not cut')
  assert.equal(derivedName('t'.repeat(57), ['a'], 'key'), `${'t'.repeat(57)}_a_key`, 'exactly 63 characters is not cut either')
  assert.equal(derivedName('t'.repeat(56), ['a'], 'fkey'), `${'t'.repeat(56)}_a_fkey`, 'fkey has room for 58 characters before it: 56 + _a is exactly that')
  assert.equal(derivedName('t'.repeat(57), ['a'], 'fkey').length, 63, 'one more is cut back to the limit')
})

test('scalar types, optional, lists and native types', () => {
  assert.deepEqual(statements(`model A {
    id String @id
    a  Int
    b  BigInt
    c  Boolean
    d  DateTime
    e  Json
    f  Float
    g  Decimal
    h  Bytes
    i  String?
    j  String[]
    k  String @db.VarChar(32)
    l  String @db.Text
    m  DateTime @db.Timestamptz(6)
    n  Int[]
  }`), [`CREATE TABLE "A" (
  "id" TEXT NOT NULL,
  "a" INTEGER NOT NULL,
  "b" BIGINT NOT NULL,
  "c" BOOLEAN NOT NULL,
  "d" TIMESTAMP(3) NOT NULL,
  "e" JSONB NOT NULL,
  "f" DOUBLE PRECISION NOT NULL,
  "g" DECIMAL(65,30) NOT NULL,
  "h" BYTEA NOT NULL,
  "i" TEXT,
  "j" TEXT[],
  "k" VARCHAR(32) NOT NULL,
  "l" TEXT NOT NULL,
  "m" TIMESTAMPTZ(6) NOT NULL,
  "n" INTEGER[],
  CONSTRAINT "A_pkey" PRIMARY KEY ("id")
)`])
  const notes = ddl('model A {\n  id String @id @db.Weird\n}').notes
  assert.equal(notes.length, 0, 'an unknown native type is marked in the DDL, which PostgreSQL then refuses')
  assert.match(ddl('model A {\n  id String @id @db.Weird\n}').statements[0], /unmodelled @db\.Weird/)
  assert.match(statements('model A {\n  id String @id @db.VarChar\n}')[0], /"id" VARCHAR NOT NULL/)
  assert.match(statements('model A {\n  id String @id @db.Char\n}')[0], /"id" CHAR\(1\) NOT NULL/)
  assert.match(statements('model A {\n  id String @id @db.Uuid\n  s Int @db.SmallInt\n  t DateTime @db.Timestamp(0)\n  u DateTime @db.Timestamptz\n  v Json @db.Json\n  w Json @db.JsonB\n  x String @db.Char(3)\n}')[0], /"id" UUID NOT NULL,\n  "s" SMALLINT NOT NULL,\n  "t" TIMESTAMP\(0\) NOT NULL,\n  "u" TIMESTAMPTZ\(3\) NOT NULL,\n  "v" JSON NOT NULL,\n  "w" JSONB NOT NULL,\n  "x" CHAR\(3\) NOT NULL/)
})

test('defaults', () => {
  const col = (type, attrs) => statements(`model A {\n  id String @id\n  x ${type} ${attrs}\n}\nenum E {\n  ONE\n  TWO\n}`).find((s) => s.startsWith('CREATE TABLE')).split('\n')[2].trim().replace(/,$/, '')
  assert.equal(col('DateTime', '@default(now())'), '"x" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP')
  assert.equal(col('DateTime', '@updatedAt'), '"x" TIMESTAMP(3) NOT NULL', 'updatedAt is the client\'s business')
  assert.equal(col('String', '@default(cuid())'), '"x" TEXT NOT NULL')
  assert.equal(col('String', '@default(uuid())'), '"x" TEXT NOT NULL')
  assert.equal(col('Boolean', '@default(false)'), '"x" BOOLEAN NOT NULL DEFAULT false')
  assert.equal(col('Boolean', '@default(true)'), '"x" BOOLEAN NOT NULL DEFAULT true')
  assert.equal(col('Int', '@default(0)'), '"x" INTEGER NOT NULL DEFAULT 0')
  assert.equal(col('Int', '@default(-5)'), '"x" INTEGER NOT NULL DEFAULT -5')
  assert.equal(col('Float', '@default(1.5)'), '"x" DOUBLE PRECISION NOT NULL DEFAULT 1.5')
  assert.equal(col('String', '@default("")'), '"x" TEXT NOT NULL DEFAULT \'\'')
  assert.equal(col('String', '@default("it\'s")'), '"x" TEXT NOT NULL DEFAULT \'it\'\'s\'')
  assert.equal(col('Json', '@default("{}")'), '"x" JSONB NOT NULL DEFAULT \'{}\'')
  assert.equal(col('E', '@default(TWO)'), '"x" "E" NOT NULL DEFAULT \'TWO\'')
  assert.equal(col('String[]', '@default([])'), '"x" TEXT[] DEFAULT ARRAY[]::TEXT[]')
  assert.equal(col('E[]', '@default([])'), '"x" "E"[] DEFAULT ARRAY[]::"E"[]')
  assert.equal(col('String[]', '@default(["a", "b"])'), '"x" TEXT[] DEFAULT ARRAY[\'a\', \'b\']::TEXT[]')
  assert.equal(col('Int[]', '@default([1, 2])'), '"x" INTEGER[] DEFAULT ARRAY[1, 2]::INTEGER[]')
  assert.equal(col('E[]', '@default([ONE])'), '"x" "E"[] DEFAULT ARRAY[\'ONE\']::"E"[]')
  assert.equal(col('String', '@default(dbgenerated("gen_random_uuid()"))'), '"x" TEXT NOT NULL DEFAULT gen_random_uuid()')
  assert.equal(col('Int', '@default(autoincrement())'), '"x" SERIAL NOT NULL')
  assert.equal(col('String?', '@default("a")'), '"x" TEXT DEFAULT \'a\'')
  assert.deepEqual(ddl('model A {\n  id String @id\n  x Int @default(sequence())\n}').notes, ['A.x: default sequence() is not modelled'])
  assert.equal(col('Int', ''), '"x" INTEGER NOT NULL')
})

test('names: @@map, @map, unique, index, composite, explicit map:, pkey', () => {
  const s = statements(`model Thing {
    id    String @id
    code  String @unique @map("the_code")
    other String @unique(map: "other_uq")
    a     Int
    b     Int

    @@unique([a, b])
    @@unique([b, a], map: "ba_unique")
    @@index([a])
    @@index([a, b], map: "ab_index")
    @@map("things")
  }`)
  assert.deepEqual(s, [
    `CREATE TABLE "things" (\n  "id" TEXT NOT NULL,\n  "the_code" TEXT NOT NULL,\n  "other" TEXT NOT NULL,\n  "a" INTEGER NOT NULL,\n  "b" INTEGER NOT NULL,\n  CONSTRAINT "things_pkey" PRIMARY KEY ("id")\n)`,
    'CREATE UNIQUE INDEX "things_the_code_key" ON "things"("the_code")',
    'CREATE UNIQUE INDEX "other_uq" ON "things"("other")',
    'CREATE UNIQUE INDEX "things_a_b_key" ON "things"("a", "b")',
    'CREATE UNIQUE INDEX "ba_unique" ON "things"("b", "a")',
    'CREATE INDEX "things_a_idx" ON "things"("a")',
    'CREATE INDEX "ab_index" ON "things"("a", "b")',
  ])
  assert.equal(statements('model T {\n  a String\n  b String\n  @@id([a, b])\n}')[0], 'CREATE TABLE "T" (\n  "a" TEXT NOT NULL,\n  "b" TEXT NOT NULL,\n  CONSTRAINT "T_pkey" PRIMARY KEY ("a", "b")\n)')
  assert.equal(statements('model T {\n  a String @id(map: "custom_pk")\n}')[0], 'CREATE TABLE "T" (\n  "a" TEXT NOT NULL,\n  CONSTRAINT "custom_pk" PRIMARY KEY ("a")\n)')
  assert.deepEqual(ddl('model T {\n  a String\n}').notes, ['T: no primary key'])
  // index columns follow @map of the field; block attributes come in schema order
  assert.deepEqual(statements('model T {\n  id String @id\n  a Int @map("aa")\n  @@index([a])\n  @@unique([a])\n}').slice(1), ['CREATE INDEX "T_aa_idx" ON "T"("aa")', 'CREATE UNIQUE INDEX "T_aa_key" ON "T"("aa")'])
})

test('foreign keys: default actions, optional relations, explicit actions, composite, mapped names, back-relations', () => {
  const s = statements(`model User {
    id    String @id
    posts Post[]
    @@map("user")
  }
  model Org {
    a String
    b String
    @@id([a, b])
  }
  model Post {
    id       String  @id
    userId   String
    user     User    @relation(fields: [userId], references: [id])
    editorId String?
    editor   User?   @relation("Editor", fields: [editorId], references: [id])
    oa       String
    ob       String
    org      Org     @relation(fields: [oa, ob], references: [a, b], onDelete: Cascade, onUpdate: NoAction)
    delId    String
    del      User    @relation("Del", fields: [delId], references: [id], onDelete: SetNull, map: "custom_fk")
    sdId     String
    sd       User    @relation("Sd", fields: [sdId], references: [id], onDelete: SetDefault)
  }`)
  const fks = s.filter((x) => x.startsWith('ALTER'))
  assert.deepEqual(fks, [
    'ALTER TABLE "Post" ADD CONSTRAINT "Post_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE',
    'ALTER TABLE "Post" ADD CONSTRAINT "Post_editorId_fkey" FOREIGN KEY ("editorId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE',
    'ALTER TABLE "Post" ADD CONSTRAINT "Post_oa_ob_fkey" FOREIGN KEY ("oa", "ob") REFERENCES "Org"("a", "b") ON DELETE CASCADE ON UPDATE NO ACTION',
    'ALTER TABLE "Post" ADD CONSTRAINT "custom_fk" FOREIGN KEY ("delId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE',
    'ALTER TABLE "Post" ADD CONSTRAINT "Post_sdId_fkey" FOREIGN KEY ("sdId") REFERENCES "user"("id") ON DELETE SET DEFAULT ON UPDATE CASCADE',
  ])
  assert.equal(s.filter((x) => x.startsWith('CREATE TABLE')).length, 3, 'the back-relation `posts Post[]` is no column')
  assert.ok(!s.find((x) => x.startsWith('CREATE TABLE "user"')).includes('posts'))
  // a mapped referenced column and a mapped referencing column
  assert.equal(statements('model P {\n  id String @id @map("pid")\n}\nmodel C {\n  id String @id\n  p P @relation(fields: [pId], references: [id])\n  pId String @map("p_ref")\n}').find((x) => x.startsWith('ALTER')), 'ALTER TABLE "C" ADD CONSTRAINT "C_p_ref_fkey" FOREIGN KEY ("p_ref") REFERENCES "P"("pid") ON DELETE RESTRICT ON UPDATE CASCADE')
  // an optional relation is decided by its referencing fields, not by the relation field
  assert.match(statements('model P {\n  id String @id\n}\nmodel C {\n  id String @id\n  pId String?\n  p P? @relation(fields: [pId], references: [id])\n}').find((x) => x.startsWith('ALTER')), /ON DELETE SET NULL/)
  assert.match(statements('model P {\n  id String @id\n}\nmodel C {\n  id String @id\n  pId String\n  p P @relation(fields: [pId], references: [id], onDelete: Bogus)\n}').find((x) => x.startsWith('ALTER')), /ON DELETE RESTRICT/, 'an unknown action falls back to the default instead of inventing SQL')
})

test('enums: values, @map of a value, @@map of the type; statement order', () => {
  const s = statements(`enum Kind {
    A
    B @map("b_value")
    @@map("kinds")
  }
  model T {
    id String @id
    k Kind @default(B)
    @@index([k])
  }`)
  assert.deepEqual(s, [
    `CREATE TYPE "kinds" AS ENUM ('A', 'b_value')`,
    'CREATE TABLE "T" (\n  "id" TEXT NOT NULL,\n  "k" "kinds" NOT NULL DEFAULT \'B\',\n  CONSTRAINT "T_pkey" PRIMARY KEY ("id")\n)',
    'CREATE INDEX "T_k_idx" ON "T"("k")',
  ])
  const order = statements('model T {\n  id String @id\n  u Int @unique\n  @@index([u])\n}\nenum E {\n  X\n}').map((x) => x.split(' ').slice(0, 2).join(' '))
  assert.deepEqual(order, ['CREATE TYPE', 'CREATE TABLE', 'CREATE UNIQUE', 'CREATE INDEX'], 'types first, then tables, then indexes, then foreign keys')
})

test('what is not modelled is said, never silently dropped', () => {
  assert.deepEqual(ddl('model A {\n  id String @id\n  @@fulltext([id])\n}').notes, ['A: @@fulltext is not modelled'])
  assert.deepEqual(ddl('model A {\n  id String @id\n  @@index(id)\n}').notes, ['A: @@index not readable'])
  assert.deepEqual(ddl('model A {\n  a String\n  @@id(a)\n}').notes, ['A: @@id not readable', 'A: no primary key'])
  assert.deepEqual(ddl('model A {\n  id String @id\n}').notes, [])
})

test('defaults the client makes up are no database default, and they are not a note either', () => {
  for (const call of ['cuid()', 'uuid()', 'nanoid()', 'ulid()']) {
    const r = ddl(`model A {\n  id String @id @default(${call})\n}`)
    assert.deepEqual(r.notes, [], call)
    assert.doesNotMatch(r.statements[0], /DEFAULT/, call)
  }
  const bare = ddl('model A {\n  id String @id @default\n}')
  assert.doesNotMatch(bare.statements[0], /DEFAULT/, 'a default without arguments is no default')
  assert.deepEqual(bare.notes, [])
})

test('native timestamps without a precision have the precision Prisma gives them', () => {
  const x = (attr) => statements(`model A {\n  id String @id\n  x DateTime ${attr}\n}`)[0].split('\n')[2].trim()
  assert.equal(x('@db.Timestamp'), '"x" TIMESTAMP(3) NOT NULL,')
  assert.equal(x('@db.Timestamp(6)'), '"x" TIMESTAMP(6) NOT NULL,')
  assert.equal(x('@db.Timestamptz'), '"x" TIMESTAMPTZ(3) NOT NULL,')
})

test('a block id uses the column names and its own constraint name', () => {
  assert.equal(
    statements('model T {\n  a String @map("col_a")\n  b String\n  @@id([a, b], map: "t_custom_pk")\n}')[0],
    'CREATE TABLE "T" (\n  "col_a" TEXT NOT NULL,\n  "b" TEXT NOT NULL,\n  CONSTRAINT "t_custom_pk" PRIMARY KEY ("col_a", "b")\n)',
  )
})

test('relations: a back-relation with a name or a target that is no model makes no foreign key', () => {
  const s = statements('model P {\n  id String @id\n  cs C[] @relation("x")\n}\nmodel C {\n  id String @id\n  pId String\n  p P @relation("x", fields: [pId], references: [id])\n}')
  assert.equal(s.filter((x) => x.startsWith('ALTER')).length, 1)
  assert.equal(s.filter((x) => x.startsWith('CREATE TABLE')).length, 2)
  const ghost = statements('model C {\n  id String @id\n  pId String\n  p Ghost @relation(fields: [pId], references: [id])\n}')
  assert.deepEqual(ghost.map((x) => x.split(' ')[0]), ['CREATE'], 'a type that is not a model is no relation')
})

test('referential actions: every action by name, and one optional column makes the whole relation optional', () => {
  const parent = 'model P {\n  a String\n  b String\n  @@id([a, b])\n}\n'
  for (const [action, sql] of [['Cascade', 'CASCADE'], ['SetNull', 'SET NULL'], ['Restrict', 'RESTRICT'], ['NoAction', 'NO ACTION'], ['SetDefault', 'SET DEFAULT']]) {
    const fk = statements(`${parent}model C {\n  id String @id\n  pa String\n  pb String\n  p P @relation(fields: [pa, pb], references: [a, b], onDelete: ${action}, onUpdate: ${action})\n}`).find((x) => x.startsWith('ALTER'))
    assert.ok(fk.endsWith(`ON DELETE ${sql} ON UPDATE ${sql}`), fk)
  }
  const fkOf = (optionalA, optionalB) => statements(`${parent}model C {\n  id String @id\n  pa String${optionalA ? '?' : ''}\n  pb String${optionalB ? '?' : ''}\n  p P${optionalA || optionalB ? '?' : ''} @relation(fields: [pa, pb], references: [a, b])\n}`).find((x) => x.startsWith('ALTER'))
  assert.match(fkOf(false, false), /ON DELETE RESTRICT/)
  assert.match(fkOf(true, true), /ON DELETE SET NULL/)
  assert.match(fkOf(true, false), /ON DELETE SET NULL/, 'the tool reads one optional column as an optional relation')
  assert.match(fkOf(false, true), /ON DELETE SET NULL/)
})

test('statement order: types, tables, indexes, then foreign keys (a key may point at a unique index)', () => {
  const order = statements('model P {\n  id String @id\n  u Int @unique\n}\nmodel C {\n  id String @id\n  pu Int\n  p P @relation(fields: [pu], references: [u])\n}\nenum E {\n  X\n}').map((x) => x.split(' ').slice(0, 2).join(' '))
  assert.deepEqual(order, ['CREATE TYPE', 'CREATE TABLE', 'CREATE TABLE', 'CREATE UNIQUE', 'ALTER TABLE'])
})

