// Against a real PostgreSQL 16 (a throwaway cluster, synthetic content only): the mapping is held to the catalog it produces and
// to the 44 migrations Prisma wrote, and the comparison is held to schema edits whose consequence is known in advance.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { catalogMod, diffMod, expected, parser, replay, rng, PANEL_DIR, readSchemaFile } from './load.mjs'
import { postgresAvailable, startTempPostgres } from '../../../tools/tmp-postgres.mjs'

const runMod = await import(new URL('run.ts', process.env.SCHEMA_SRC ? `file://${process.env.SCHEMA_SRC}/` : new URL('../src/', import.meta.url)).href)

const skipNoPg = !postgresAvailable() && 'no local PostgreSQL server'
const skipReal = skipNoPg || (readSchemaFile() === null && 'schema.prisma not found')
let pg = null
let files = null
let migrationsCat = null
before(async () => {
  if (skipNoPg) return
  pg = await startTempPostgres()
  if (!skipReal) { files = replay.readMigrations(`${PANEL_DIR}migrations`); migrationsCat = runMod.migrationsCatalog(pg, files) }
})
after(() => pg?.stop())

const catalogOf = (text) => runMod.schemaCatalog(pg, text)
const key = (d) => `${d.kind}:${d.table ?? ''}:${d.object ?? ''}`

test('the DDL of a schema with every kind of column is accepted, and PostgreSQL reads back what was meant', { skip: skipNoPg }, () => {
  const { catalog, notes } = catalogOf(`
    enum E {
      ONE
      TWO
    }
    model Thing {
      id    String   @id @default(cuid())
      a     Int      @default(5)
      b     BigInt
      c     Boolean  @default(false)
      d     DateTime @default(now())
      e     Json     @default("{}")
      f     Float
      g     Decimal
      h     Bytes
      i     String?
      j     String[] @default([])
      k     String   @db.VarChar(32) @default("x")
      l     E        @default(TWO)
      m     E[]      @default([])
      n     Int?     @default(3)
      o     String   @default("it's")
      u     DateTime @updatedAt
    }`)
  assert.deepEqual(notes, [])
  const c = Object.fromEntries(catalog.columns.map((x) => [x.column, x]))
  const fact = (name) => `${c[name].type} ${c[name].notNull ? 'NOT NULL' : 'NULL'} ${c[name].default ?? '-'}`
  assert.deepEqual({
    id: fact('id'), a: fact('a'), b: fact('b'), c: fact('c'), d: fact('d'), e: fact('e'), f: fact('f'), g: fact('g'), h: fact('h'), i: fact('i'), j: fact('j'), k: fact('k'), l: fact('l'), m: fact('m'), n: fact('n'), o: fact('o'), u: fact('u'),
  }, {
    id: 'text NOT NULL -', a: 'integer NOT NULL 5', b: 'bigint NOT NULL -', c: 'boolean NOT NULL false', d: 'timestamp(3) without time zone NOT NULL CURRENT_TIMESTAMP', e: "jsonb NOT NULL '{}'::jsonb",
    f: 'double precision NOT NULL -', g: 'numeric(65,30) NOT NULL -', h: 'bytea NOT NULL -', i: 'text NULL -', j: 'text[] NULL ARRAY[]::text[]', k: "character varying(32) NOT NULL 'x'::character varying",
    l: `"E" NOT NULL 'TWO'::"E"`, m: '"E"[] NULL ARRAY[]::"E"[]', n: 'integer NULL 3', o: `text NOT NULL 'it''s'::text`, u: 'timestamp(3) without time zone NOT NULL -',
  })
  assert.deepEqual(catalog.enums, [{ name: 'E', values: ['ONE', 'TWO'] }])
  assert.deepEqual(catalog.constraints.map((x) => [x.name, x.type]), [['Thing_pkey', 'p']])
})

test('a schema with relations, keys and indexes: PostgreSQL shows the names, actions and definitions the mapping promised', { skip: skipNoPg }, () => {
  const { catalog } = catalogOf(`
    model P {
      id String @id
      @@map("p")
    }
    model C {
      id   String  @id
      pId  String
      p    P       @relation(fields: [pId], references: [id], onDelete: Cascade)
      qId  String?
      q    P?      @relation("Q", fields: [qId], references: [id])
      code String  @unique
      a    Int
      b    Int
      @@unique([a, b])
      @@index([b])
    }`)
  assert.deepEqual(catalog.constraints.map((x) => `${x.table}.${x.name}:${x.type}`), ['C.C_pId_fkey:f', 'C.C_pkey:p', 'C.C_qId_fkey:f', 'p.p_pkey:p'])
  assert.equal(catalog.constraints.find((x) => x.name === 'C_pId_fkey').def, 'FOREIGN KEY ("pId") REFERENCES p(id) ON UPDATE CASCADE ON DELETE CASCADE')
  assert.equal(catalog.constraints.find((x) => x.name === 'C_qId_fkey').def, 'FOREIGN KEY ("qId") REFERENCES p(id) ON UPDATE CASCADE ON DELETE SET NULL')
  assert.deepEqual(catalog.indexes.filter((i) => !i.primary).map((i) => i.name), ['C_a_b_key', 'C_b_idx', 'C_code_key'])
  assert.equal(catalog.indexes.find((i) => i.name === 'C_a_b_key').def, 'CREATE UNIQUE INDEX "C_a_b_key" ON public."C" USING btree (a, b)')
})

test('the 44 migrations Prisma wrote and the DDL this mapping derives from schema.prisma describe (nearly) the same database', { skip: skipReal }, () => {
  const { catalog, notes } = catalogOf(readSchemaFile())
  assert.deepEqual(notes, [])
  const drift = diffMod.diffCatalogs(migrationsCat, catalog)
  assert.ok(migrationsCat.columns.length > 250 && migrationsCat.indexes.length > 90, 'the comparison covered the whole schema')
  assert.deepEqual(drift.map(key).sort(), [
    'column_nullability:coupons:validLatestVersions',
    'enum_order::IdentifierType',
    'index_extra:bans:bans_licenseId_idx',
    'index_not_expressible:player_sessions:player_sessions_one_open_per_player',
  ].sort())
})

// ---- sensitivity: edits of the real schema whose consequence is known in advance

const MUTATIONS = [
  // [name, text to find (once), replacement, expected new differences as kind:table:object]
  ['an optional column becomes required', 'serverIp             String?     @unique', 'serverIp             String      @unique', ['column_nullability:licenses:serverIp']],
  ['a required column becomes optional', 'bannerUrl            String?\n', 'bannerUrl            String\n', ['column_nullability:licenses:bannerUrl']],
  ['an Int becomes a String', 'policyRevision       Int         @default(1)', 'policyRevision       String      @default("1")', ['column_type:licenses:policyRevision', 'column_default:licenses:policyRevision']],
  ['a varchar gets longer', 'username            String    @unique @db.VarChar(32)', 'username            String    @unique @db.VarChar(64)', ['column_type:user:username']],
  ['a varchar becomes text', 'email               String    @unique @db.VarChar(255)', 'email               String    @unique @db.Text', ['column_type:user:email']],
  ['a default changes', 'maxSlots         Int       @default(32)', 'maxSlots         Int       @default(64)', ['column_default:server_infos:maxSlots']],
  ['a default disappears', 'playerCount      Int       @default(0)', 'playerCount      Int', ['column_default:server_infos:playerCount']],
  ['a default appears', 'chatMutedUntil      DateTime?\n', 'chatMutedUntil      DateTime? @default(now())\n', ['column_default:user:chatMutedUntil']],
  ['a column is added', 'isBanned            Boolean   @default(false)\n  // Temporary', 'isBanned            Boolean   @default(false)\n  isHidden            Boolean   @default(false)\n  // Temporary', ['column_missing:user:isHidden']],
  ['a column is removed', '  image               String?\n', '', ['column_extra:user:image']],
  ['an index is added', '  @@index([userId])\n  @@map("session")', '  @@index([userId])\n  @@index([expiresAt])\n  @@map("session")', ['index_missing:session:session_expiresAt_idx']],
  ['an index is removed', '  @@index([userId])\n  @@map("session")', '  @@map("session")', ['index_extra:session:session_userId_idx']],
  ['a unique is removed', 'token     String   @unique\n', 'token     String\n', ['index_extra:session:session_token_key']],
  ['a unique is added', '  ipAddress String?\n  userAgent String?\n  userId    String\n  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)\n  createdAt DateTime @default(now())\n  updatedAt DateTime @updatedAt\n\n  @@index([userId])\n  @@map("session")', '  ipAddress String? @unique\n  userAgent String?\n  userId    String\n  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)\n  createdAt DateTime @default(now())\n  updatedAt DateTime @updatedAt\n\n  @@index([userId])\n  @@map("session")', ['index_missing:session:session_ipAddress_key']],
  ['a foreign key action changes', 'user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)\n  createdAt DateTime @default(now())\n  updatedAt DateTime @updatedAt\n\n  @@index([userId])\n  @@map("session")', 'user      User     @relation(fields: [userId], references: [id], onDelete: SetNull)\n  createdAt DateTime @default(now())\n  updatedAt DateTime @updatedAt\n\n  @@index([userId])\n  @@map("session")', ['foreign_key_differs:session:session_userId_fkey']],
  ['an enum gets a value', 'enum DevLogScope {\n  SERVER\n  PLAYER\n}', 'enum DevLogScope {\n  SERVER\n  PLAYER\n  EXTRA\n}', ['enum_value_missing::DevLogScope']],
  ['an enum loses a value', 'enum DevLogScope {\n  SERVER\n  PLAYER\n}', 'enum DevLogScope {\n  SERVER\n}', ['enum_value_extra::DevLogScope']],
  ['a model is mapped to another table', '  @@map("session")', '  @@map("sessions")', ['table_extra:session:', 'table_missing:sessions:', 'index_extra:session:session_token_key', 'index_extra:session:session_userId_idx', 'index_missing:sessions:sessions_token_key', 'index_missing:sessions:sessions_userId_idx']],
  ['a column is mapped to another name', '  token     String   @unique\n', '  token     String   @unique @map("tok")\n', ['column_extra:session:token', 'column_missing:session:tok', 'index_extra:session:session_token_key', 'index_missing:session:session_tok_key']],
  ['an enum default changes', 'status    TicketStatus    @default(OPEN)', 'status    TicketStatus    @default(CLOSED)', ['column_default:tickets:status']],
  ['a json default changes', 'metadata   Json     @default("{}")', 'metadata   Json     @default("[]")', ['column_default:audit_events:metadata']],
  ['a list default gets a member', 'validLatestVersions String[]         @default([])', 'validLatestVersions String[]         @default(["1.0"])', ['column_default:coupons:validLatestVersions']],
]

for (const [name, find, replace, want] of MUTATIONS) {
  test(`schema edit: ${name} produces exactly its own differences`, { skip: skipReal }, () => {
    const text = readSchemaFile()
    const occurrences = text.split(find).length - 1
    assert.equal(occurrences, 1, `the edit "${name}" must match once in schema.prisma, matched ${occurrences} times (the real schema changed?)`)
    const { catalog } = catalogOf(text.replace(find, () => replace))
    const base = new Set(diffMod.diffCatalogs(migrationsCat, catalogOf(text).catalog).map(key))
    const now = diffMod.diffCatalogs(migrationsCat, catalog).map(key).filter((k) => !base.has(k)).sort()
    const gone = [...base].filter((k) => !diffMod.diffCatalogs(migrationsCat, catalog).map(key).includes(k))
    assert.deepEqual(now, [...want].sort(), `new differences for "${name}"`)
    assert.deepEqual(gone, [], 'no earlier difference disappeared')
  })
}

// ---- random schemas: the mapping against a specification written in terms of what PostgreSQL prints

function randomSchema(r, n) {
  const pick = (list) => list[Math.floor(r() * list.length)]
  const enums = Array.from({ length: 1 + Math.floor(r() * 2) }, (_, i) => ({ name: `En${n}x${i}`, values: Array.from({ length: 2 + Math.floor(r() * 3) }, (_, k) => `V${k}`) }))
  const kinds = [
    ['String', 'text', (opt, d) => `'${d.replace(/'/g, "''")}'::text`, () => pick(['a', 'b c', 'it\'s'])],
    ['Int', 'integer', (opt, d) => (d < 0 ? `'${d}'::integer` : String(d)), () => pick([0, 1, -5, 42])],
    ['BigInt', 'bigint', (opt, d) => String(d), () => pick([0, 7])],
    ['Boolean', 'boolean', (opt, d) => String(d), () => pick([true, false])],
    ['Float', 'double precision', (opt, d) => String(d), () => pick([1.5, 0.25])],
    ['DateTime', 'timestamp(3) without time zone', () => 'CURRENT_TIMESTAMP', () => 'now'],
    ['Json', 'jsonb', (opt, d) => `'${d}'::jsonb`, () => pick(['{}', '[]'])],
  ]
  const models = Array.from({ length: 2 + Math.floor(r() * 3) }, (_, mi) => {
    const fields = [{ name: 'id', schemaType: 'String', pg: 'text', notNull: true, def: null, line: 'id String @id' }]
    for (let fi = 0; fi < 2 + Math.floor(r() * 6); fi++) {
      const name = `f${mi}_${fi}`
      const roll = r()
      const optional = r() < 0.3
      const withDefault = r() < 0.5
      if (roll < 0.15) {
        const e = pick(enums)
        const d = withDefault ? pick(e.values) : null
        fields.push({ name, pg: `"${e.name}"`, notNull: !optional, def: d && `'${d}'::"${e.name}"`, line: `${name} ${e.name}${optional ? '?' : ''}${d ? ` @default(${d})` : ''}` })
      } else if (roll < 0.25) {
        const [type, pg] = pick(kinds.slice(0, 2))
        fields.push({ name, pg: `${pg}[]`, notNull: false, def: withDefault ? `ARRAY[]::${pg}[]` : null, line: `${name} ${type}[]${withDefault ? ' @default([])' : ''}` })
      } else if (roll < 0.32) {
        const len = pick([8, 32, 255])
        fields.push({ name, pg: `character varying(${len})`, notNull: !optional, def: null, line: `${name} String${optional ? '?' : ''} @db.VarChar(${len})` })
      } else {
        const [type, pg, printDefault, makeDefault] = pick(kinds)
        const d = withDefault ? makeDefault() : null
        const attr = d === null ? '' : d === 'now' ? ' @default(now())' : typeof d === 'string' ? ` @default(${JSON.stringify(d)})` : ` @default(${d})`
        fields.push({ name, pg, notNull: !optional, def: d === null ? null : printDefault(optional, d), line: `${name} ${type}${optional ? '?' : ''}${attr}` })
      }
    }
    const uniqueCol = r() < 0.5 ? pick(fields.filter((f) => f.pg === 'text' && f.name !== 'id')) : null
    return { name: `M${n}x${mi}`, fields, uniqueCol }
  })
  const lines = []
  for (const e of enums) lines.push(`enum ${e.name} {\n${e.values.map((v) => `  ${v}`).join('\n')}\n}`)
  const fks = []
  models.forEach((m, mi) => {
    const body = m.fields.map((f) => `  ${f.line}${m.uniqueCol === f ? ' @unique' : ''}`)
    if (mi > 0 && r() < 0.8) {
      const parent = models[Math.floor(r() * mi)]
      const optional = r() < 0.5
      const action = pick([null, 'Cascade', 'SetNull', 'Restrict'])
      body.push(`  parentId String${optional ? '?' : ''}`, `  parent ${parent.name}${optional ? '?' : ''} @relation(fields: [parentId], references: [id]${action ? `, onDelete: ${action}` : ''})`)
      const deleteAction = action === 'Cascade' ? 'CASCADE' : action === 'SetNull' ? 'SET NULL' : action === 'Restrict' ? 'RESTRICT' : optional ? 'SET NULL' : 'RESTRICT'
      fks.push({ table: m.name, name: `${m.name}_parentId_fkey`, def: `FOREIGN KEY ("parentId") REFERENCES "${parent.name}"(id) ON UPDATE CASCADE ON DELETE ${deleteAction}` })
      m.fields.push({ name: 'parentId', pg: 'text', notNull: !optional, def: null })
    }
    const indexed = m.fields.filter((f) => f.name !== 'id' && f.name !== 'parentId' && !f.pg.endsWith('[]') && r() < 0.3)
    for (const f of indexed) body.push(`  @@index([${f.name}])`)
    m.indexed = indexed
    lines.push(`model ${m.name} {\n${body.join('\n')}\n}`)
  })
  return { text: lines.join('\n\n'), enums, models, fks }
}

test('150 random schemas: accepted by PostgreSQL, read back exactly as specified, and compared with themselves they differ nowhere', { skip: skipNoPg, timeout: 600000 }, () => {
  const r = rng(2026)
  let columns = 0
  let fks = 0
  for (let n = 0; n < 150; n++) {
    const spec = randomSchema(r, n)
    const { catalog, notes } = catalogOf(spec.text)
    assert.deepEqual(notes, [], spec.text)
    const got = new Map(catalog.columns.map((c) => [`${c.table}.${c.column}`, c]))
    for (const m of spec.models) {
      for (const f of m.fields) {
        const c = got.get(`${m.name}.${f.name}`)
        assert.ok(c, `${m.name}.${f.name} missing\n${spec.text}`)
        assert.equal(c.type, f.pg, `type of ${m.name}.${f.name}`)
        assert.equal(c.notNull, f.notNull, `nullability of ${m.name}.${f.name}`)
        assert.equal(c.default, f.def ?? null, `default of ${m.name}.${f.name}\n${spec.text}`)
        columns++
      }
      assert.equal(catalog.columns.filter((c) => c.table === m.name).length, m.fields.length)
      const names = catalog.indexes.filter((i) => i.table === m.name && !i.primary).map((i) => i.name).sort()
      const want = [...(m.uniqueCol ? [`${m.name}_${m.uniqueCol.name}_key`] : []), ...m.indexed.map((f) => `${m.name}_${f.name}_idx`)].sort()
      assert.deepEqual(names, want, `indexes of ${m.name}`)
    }
    for (const fk of spec.fks) {
      const c = catalog.constraints.find((x) => x.name === fk.name && x.table === fk.table)
      assert.ok(c, `${fk.name} missing`)
      assert.equal(c.def, fk.def)
      fks++
    }
    assert.deepEqual(catalog.enums.map((e) => e.name).sort(), spec.enums.map((e) => e.name).sort())
    assert.deepEqual(diffMod.diffCatalogs(catalog, catalogOf(spec.text).catalog), [], 'a schema compared with itself')
  }
  assert.ok(columns > 700 && fks > 60, `${columns} columns and ${fks} foreign keys checked`)
})

test('random schemas against a random single edit of themselves: the edit is found, and only the edit', { skip: skipNoPg, timeout: 600000 }, () => {
  const r = rng(77)
  let found = 0
  for (let n = 0; n < 120; n++) {
    const spec = randomSchema(r, n)
    const m = spec.models[Math.floor(r() * spec.models.length)]
    const candidates = m.fields.filter((f) => f.name !== 'id' && f.name !== 'parentId' && !m.indexed.includes(f) && m.uniqueCol !== f)
    if (!candidates.length) continue
    const f = candidates[Math.floor(r() * candidates.length)]
    const line = `  ${f.line}`
    assert.ok(spec.text.includes(`${line}\n`), 'the field line is in the text')
    const edits = [
      ['column removed', '', [`column_extra:${m.name}:${f.name}`]],
      ['nullability flipped', f.pg.endsWith('[]') ? null : f.notNull ? line.replace(/^(\s+\S+ \S+?)(\[\])?( |$)/, (all, a, b, c) => `${a}?${c}`) : line.replace(/^(\s+\S+ \S+?)\?( |$)/, '$1$2'), [`column_nullability:${m.name}:${f.name}`]],
    ].filter(([, replacement]) => replacement !== null)
    const [label, replacement, want] = edits[Math.floor(r() * edits.length)]
    // a flipped column that carries a default of its own kind keeps the default, so only nullability moves
    const edited = spec.text.replace(`${line}\n`, replacement === '' ? '' : `${replacement}\n`)
    const a = catalogOf(spec.text).catalog
    const b = catalogOf(edited).catalog
    const out = diffMod.diffCatalogs(a, b).map(key).sort()
    assert.deepEqual(out, want, `${label} of ${m.name}.${f.name}\n${line}`)
    found++
  }
  assert.ok(found > 80, `${found} edits checked`)
})

test('replaying migrations stops at the first failing file and names it; files run in name order', { skip: skipNoPg }, () => {
  const bad = [{ name: '20260101000000_a', sql: 'CREATE TABLE a (x int);' }, { name: '20260102000000_b', sql: 'CREATE TABLE b (y int REFERENCES nothing(id));' }, { name: '20260103000000_c', sql: 'CREATE TABLE c (z int);' }]
  assert.throws(() => runMod.migrationsCatalog(pg, bad), /migration 20260102000000_b failed/)
  const reversed = [{ name: '20260102000000_b', sql: 'CREATE TABLE b (y int REFERENCES a(x));' }, { name: '20260101000000_a', sql: 'CREATE TABLE a (x int PRIMARY KEY);' }]
  assert.throws(() => replay.applyMigrations((sql, o) => pg.run(sql, o), pg.createDb('replay_order'), reversed), /migration 20260102000000_b failed/, 'the list is applied as given; sorting is the reader\'s job')
  const dir = catalogMod
  assert.ok(dir.CATALOG_SQL.includes("nspname = 'public'"))
})

test('the catalog is that of schema public only: another schema\'s enums, tables, constraints and indexes are not read', { skip: skipNoPg }, () => {
  const cat = runMod.migrationsCatalog(pg, [{ name: '0', sql: `CREATE SCHEMA other;
    CREATE TYPE other.e AS ENUM ('X');
    CREATE TABLE other.t (id int PRIMARY KEY, a int UNIQUE);
    CREATE TABLE public.p (id int PRIMARY KEY);` }])
  assert.deepEqual(cat.enums, [])
  assert.deepEqual([...new Set(cat.columns.map((c) => c.table))], ['p'])
  assert.deepEqual(cat.constraints.map((c) => `${c.table}.${c.name}`), ['p.p_pkey'])
  assert.deepEqual(cat.indexes.map((i) => `${i.table}.${i.name}`), ['p.p_pkey'])
})

test('migrations are read in name order whatever order the file system lists them in, and only directories count', () => {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'))
  try {
    const names = ['20260102_b', '20260101_a', '20260103_c']
    for (const name of names) { mkdirSync(join(dir, name)); writeFileSync(join(dir, name, 'migration.sql'), `-- ${name}`) }
    writeFileSync(join(dir, 'migration_lock.toml'), 'provider = "postgresql"')
    const listed = ['20260103_c', 'migration_lock.toml', '20260101_a', '20260102_b'].map((name) => ({ name, isDirectory: () => name !== 'migration_lock.toml' }))
    const list = (path, options) => { assert.equal(path, dir); assert.equal(options.withFileTypes, true); return listed }
    const expectedOrder = [['20260101_a', '-- 20260101_a'], ['20260102_b', '-- 20260102_b'], ['20260103_c', '-- 20260103_c']]
    assert.deepEqual(replay.readMigrations(dir, list).map((m) => [m.name, m.sql]), expectedOrder)
    assert.deepEqual(replay.readMigrations(dir).map((m) => [m.name, m.sql]), expectedOrder, 'and the real listing')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the migrations database is dropped after it was read, also when a migration fails', { skip: skipNoPg }, () => {
  const count = () => pg.run("SELECT count(*) FROM pg_database WHERE datname LIKE 'mig\\_%'").trim()
  runMod.migrationsCatalog(pg, [{ name: '0', sql: 'CREATE TABLE t (id int PRIMARY KEY)' }])
  assert.equal(count(), '0')
  assert.throws(() => runMod.migrationsCatalog(pg, [{ name: '1', sql: 'CREATE TABLE nonsense (' }]), /migration 1 failed/)
  assert.equal(count(), '0', 'a failed replay leaves nothing behind either')
})

test('a schema that cannot be read is refused with its first error, and what the mapping could not model comes back as notes', { skip: skipNoPg }, () => {
  assert.throws(() => runMod.schemaCatalog(pg, 'model A {\n  a\n}'), /schema\.prisma could not be read: line 2: field A\.a has no type/)
  assert.deepEqual(runMod.schemaCatalog(pg, 'model A {\n  a String\n}').notes, ['A: no primary key'])
})

test('the comparison is between the migrations and the schema, so a column only the schema has is a difference', { skip: skipNoPg }, () => {
  const out = runMod.drift(pg, 'model A {\n  id String @id\n  b Int\n}', [{ name: '0', sql: 'CREATE TABLE "A" ("id" TEXT NOT NULL, CONSTRAINT "A_pkey" PRIMARY KEY ("id"))' }])
  assert.deepEqual(out.drift.map(key), ['column_missing:A:b'])
  assert.deepEqual(out.notes, [])
})

