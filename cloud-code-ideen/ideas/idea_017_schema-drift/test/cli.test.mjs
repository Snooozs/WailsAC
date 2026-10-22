import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PANEL_DIR, readSchemaFile } from './load.mjs'
import { postgresAvailable } from '../../../tools/tmp-postgres.mjs'

const bin = new URL('../bin/schema-drift.mjs', import.meta.url).pathname
const here = new URL('../', import.meta.url).pathname
const run = (...args) => spawnSync(process.execPath, ['--no-warnings', bin, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const skipNoPg = !postgresAvailable() && 'no local PostgreSQL server'
const skipReal = skipNoPg || (readSchemaFile() === null && 'schema.prisma not found')
const tmp = () => mkdtempSync(join(tmpdir(), 'drift-'))

test('usage errors exit 2 before anything is started', () => {
  for (const args of [['--nonsense'], ['--format'], ['--format', 'xml'], ['--schema'], ['--update-baseline'], ['--baseline']]) assert.equal(run(...args).status, 2, args.join(' '))
  assert.match(run('--nonsense').stderr, /usage:/)
  const r = run('--schema', '/nonexistent/schema.prisma')
  assert.equal(r.status, 2)
  assert.match(r.stderr, /cannot read the inputs/)
  const dir = tmp()
  try {
    writeFileSync(join(dir, 's.prisma'), 'model A {\n  id String @id\n}\n')
    const r2 = run('--schema', join(dir, 's.prisma'), '--migrations', dir)
    assert.equal(r2.status, 2)
    assert.match(r2.stderr, /no migrations/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('against the checked-in baseline the repository as checked out has nothing new, and the checked-in report is the fresh one', { skip: skipReal, timeout: 300000 }, () => {
  const known = run('--baseline', `${here}schema-drift-baseline.json`)
  assert.equal(known.status, 0, known.stdout + known.stderr)
  assert.match(known.stdout, /0 new, 4 known/)
  assert.doesNotMatch(known.stdout, /^NEW /m)
  const md = run('--format', 'md')
  assert.equal(md.stdout.trimEnd(), readFileSync(`${here}SCHEMA-DRIFT.md`, 'utf8').trimEnd(), 'SCHEMA-DRIFT.md is stale: run bin/schema-drift.mjs --format md --out SCHEMA-DRIFT.md')
  assert.equal(md.status, 1, 'without a baseline the two warnings fail')
})

test('an edit that creates a difference is new against the baseline and fails; a baseline entry that disappeared is reported as resolved', { skip: skipReal, timeout: 300000 }, () => {
  const dir = tmp()
  try {
    const text = readSchemaFile()
    const edited = text.replace('  isAdmin             Boolean   @default(false)', '  isAdmin             Boolean')
    assert.notEqual(edited, text, 'the edit must match')
    writeFileSync(join(dir, 'schema.prisma'), edited)
    const r = run('--schema', join(dir, 'schema.prisma'), '--baseline', `${here}schema-drift-baseline.json`)
    assert.equal(r.status, 1)
    assert.match(r.stdout, /^NEW +WARN +column_default +column `user\.isAdmin`: default false in the database, \(none\) in schema.prisma$/m)
    assert.match(r.stdout, /1 new, 4 known/)
    // an info difference alone does not fail
    const baseline = JSON.parse(readFileSync(`${here}schema-drift-baseline.json`, 'utf8'))
    baseline.entries = baseline.entries.filter((e) => e.kind !== 'enum_order')
    baseline.entries.push({ kind: 'column_type', table: 'gone', object: 'x', severity: 'error' })
    writeFileSync(join(dir, 'baseline.json'), JSON.stringify(baseline))
    const r2 = run('--baseline', join(dir, 'baseline.json'))
    assert.equal(r2.status, 0, 'a new info difference (the enum order) does not fail')
    assert.match(r2.stdout, /^NEW +INFO +enum_order/m)
    assert.match(r2.stdout, /1 new, 3 known, 1 resolved since the baseline: column_type gone\.x/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('--update-baseline writes the current differences and exits 0; json output parses; a schema that cannot be read exits 2 with the line', { skip: skipReal, timeout: 300000 }, () => {
  const dir = tmp()
  try {
    const r = run('--baseline', join(dir, 'b.json'), '--update-baseline')
    assert.equal(r.status, 0)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'b.json'), 'utf8')).entries.map((e) => e.kind).sort(), ['column_nullability', 'enum_order', 'index_extra', 'index_not_expressible'])
    const j = JSON.parse(run('--format', 'json', '--out', join(dir, 'o.json')).stdout || readFileSync(join(dir, 'o.json'), 'utf8'))
    assert.equal(j.stats.migrations, 44)
    assert.equal(j.drift.length, 4)
    writeFileSync(join(dir, 'bad.prisma'), 'model A {\n  id\n}\n')
    const bad = run('--schema', join(dir, 'bad.prisma'))
    assert.equal(bad.status, 2)
    assert.match(bad.stderr, /schema\.prisma could not be read: line 2: field A\.id has no type/)
    mkdirSync(join(dir, 'mig', '20260101000000_x'), { recursive: true })
    writeFileSync(join(dir, 'mig', '20260101000000_x', 'migration.sql'), 'CREATE TABLE a (x int REFERENCES nothing(id));')
    writeFileSync(join(dir, 'ok.prisma'), 'model A {\n  id String @id\n}\n')
    const broken = run('--schema', join(dir, 'ok.prisma'), '--migrations', join(dir, 'mig'))
    assert.equal(broken.status, 2)
    assert.match(broken.stderr, /migration 20260101000000_x failed/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a schema and migrations that agree: exit 0, no differences, and the notes of what is not modelled are printed', { skip: skipNoPg, timeout: 300000 }, () => {
  const dir = tmp()
  try {
    writeFileSync(join(dir, 'schema.prisma'), 'model A {\n  id String @id\n  x Int\n  @@fulltext([x])\n}\n')
    mkdirSync(join(dir, 'mig', '20260101000000_init'), { recursive: true })
    writeFileSync(join(dir, 'mig', '20260101000000_init', 'migration.sql'), 'CREATE TABLE "A" ("id" TEXT NOT NULL, "x" INTEGER NOT NULL, CONSTRAINT "A_pkey" PRIMARY KEY ("id"));')
    const r = run('--schema', join(dir, 'schema.prisma'), '--migrations', join(dir, 'mig'))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /1 tables, 2 columns, 0 indexes, 0 foreign keys, 0 enums compared after 1 migrations; 0 differences/)
    assert.match(r.stdout, /Not modelled \(the comparison says nothing about these\): A: @@fulltext is not modelled/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
