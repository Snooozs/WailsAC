import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { realMigrations } from './load.mjs'

const bin = new URL('../bin/migration-lint.mjs', import.meta.url).pathname
const run = (...args) => spawnSync(process.execPath, ['--no-warnings', bin, ...args], { encoding: 'utf8' })

function world(migrations) {
  const dir = mkdtempSync(join(tmpdir(), 'mig-'))
  for (const [name, sql] of Object.entries(migrations)) { mkdirSync(join(dir, name)); writeFileSync(join(dir, name, 'migration.sql'), sql) }
  return dir
}

test('a clean world exits 0, a world with a current error exits 1, an unreadable one exits 2', () => {
  const clean = world({ '20261101000000_a': 'ALTER TABLE "t" ADD COLUMN "x" TEXT;' })
  const bad = world({ '20261101000000_a': 'DROP TABLE "t";' })
  try {
    assert.equal(run('--dir', clean).status, 0)
    const failing = run('--dir', bad)
    assert.equal(failing.status, 1)
    assert.match(failing.stdout, /FAIL\s+20261101000000_a:1 M1 error/)
    assert.equal(run('--dir', join(clean, 'nothing')).status, 2)
    assert.equal(run('--dir', world({})).status, 2)
  } finally { for (const d of [clean, bad]) rmSync(d, { recursive: true, force: true }) }
})

test('--since decides what is historic; "all" makes everything count', () => {
  const dir = world({ '20260801000000_old': 'DROP TABLE "t";', '20261101000000_new': 'ALTER TABLE "t" ADD COLUMN "x" TEXT;' })
  try {
    assert.equal(run('--dir', dir).status, 0)
    assert.equal(run('--dir', dir, '--since', 'all').status, 1)
    assert.equal(run('--dir', dir, '--since', '20260701000000').status, 1)
    const shown = run('--dir', dir, '--show-historic')
    assert.match(shown.stdout, /HISTORIC\s+20260801000000_old:1 M1/)
    assert.doesNotMatch(run('--dir', dir).stdout, /HISTORIC/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('--fail-on warn also fails on warnings that are not historic or acknowledged', () => {
  const dir = world({ '20261101000000_a': 'CREATE UNIQUE INDEX "i" ON "t"("x");' })
  const acked = world({ '20261101000000_a': '-- wails-migration-ok: M3 duplicates checked with check-unique-duplicates.sql\nCREATE UNIQUE INDEX "i" ON "t"("x");' })
  try {
    assert.equal(run('--dir', dir).status, 0)
    assert.equal(run('--dir', dir, '--fail-on', 'warn').status, 1)
    assert.equal(run('--dir', acked, '--fail-on', 'warn').status, 0)
    assert.match(run('--dir', acked, '--show-info').stdout, /ACKED/)
  } finally { for (const d of [dir, acked]) rmSync(d, { recursive: true, force: true }) }
})

test('--only reports one migration but learns from the history (policyRevision exists by then)', () => {
  const dir = world({
    '20260901000000_a': 'ALTER TABLE "licenses" ADD COLUMN "policyRevision" INT NOT NULL DEFAULT 1;',
    '20261101000000_b': `-- wails-migration-ok: M5 owner approved this backfill for the step\nUPDATE "licenses" SET "settings" = '{}';`,
    '20261102000000_c': 'DROP TABLE "x";',
  })
  try {
    const only = run('--dir', dir, '--only', '20261101')
    assert.equal(only.status, 1, only.stdout)
    assert.match(only.stdout, /M7 error/)
    assert.doesNotMatch(only.stdout, /20261102000000_c/)
    assert.equal(run('--dir', dir, '--only', '20269999').status, 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('formats: json parses, markdown has the rule table, --out writes a file instead of printing', () => {
  const dir = world({ '20261101000000_a': 'DROP TABLE "t";' })
  const out = join(dir, 'report.md')
  try {
    const json = JSON.parse(run('--dir', dir, '--format', 'json').stdout)
    assert.equal(json.failing, 1)
    assert.equal(json.migrations[0].findings[0].rule, 'M1')
    const md = run('--dir', dir, '--format', 'md')
    assert.match(md.stdout, /\| M1 \| Deletes data or schema/)
    assert.match(md.stdout, /\*\*Failing now: 1\.\*\*/)
    const written = run('--dir', dir, '--format', 'md', '--out', out)
    assert.equal(written.stdout, '')
    assert.match(readFileSync(out, 'utf8'), /Failing now: 1/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('usage errors exit 2: unknown flag, missing value, bad format', () => {
  assert.equal(run('--nonsense').status, 2)
  assert.equal(run('--dir').status, 2)
  assert.equal(run('--format', 'xml').status, 2)
  assert.equal(run('--fail-on', 'info').status, 2)
})

test('the generated report of the real migrations is the one checked in', { skip: !realMigrations() }, () => {
  const fresh = run('--format', 'md', '--show-historic').stdout
  assert.equal(fresh.trimEnd(), readFileSync(new URL('../MIGRATION-SAFETY.md', import.meta.url), 'utf8').trimEnd(), 'run: node bin/migration-lint.mjs --format md --out MIGRATION-SAFETY.md --show-historic')
})

test('the real migrations as checked out do not fail the production rules', { skip: !realMigrations() }, () => {
  assert.equal(run().status, 0)
})

test('--preflight prints a read-only SQL script, exits 0 even when a finding fails, and respects --only and --show-historic', () => {
  const dir = world({
    '20260801000000_old': 'CREATE UNIQUE INDEX "old_i" ON "t"("o");',
    '20261101000000_new': 'CREATE UNIQUE INDEX "new_i" ON "t"("n");\nDROP TABLE "gone";',
    '20261102000000_other': 'CREATE UNIQUE INDEX "other_i" ON "u"("p");',
  })
  try {
    assert.equal(run('--dir', dir).status, 1, 'the drop fails the normal run')
    const script = run('--dir', dir, '--preflight')
    assert.equal(script.status, 0)
    assert.match(script.stdout, /^-- Pre-flight queries/)
    assert.match(script.stdout, /BEGIN READ ONLY;[\s\S]*FROM "t"\nWHERE "n" IS NOT NULL[\s\S]*FROM "u"\nWHERE "p" IS NOT NULL[\s\S]*ROLLBACK;\n?$/)
    assert.doesNotMatch(script.stdout, /"o"/, 'a historic migration is left out')
    assert.match(run('--dir', dir, '--preflight', '--show-historic').stdout, /WHERE "o" IS NOT NULL/)
    const only = run('--dir', dir, '--preflight', '--only', '20261102')
    assert.match(only.stdout, /"p" IS NOT NULL/)
    assert.doesNotMatch(only.stdout, /"n" IS NOT NULL/)
    const out = join(dir, 'pre.sql')
    assert.equal(run('--dir', dir, '--preflight', '--out', out).status, 0)
    assert.match(readFileSync(out, 'utf8'), /ROLLBACK;\n$/)
    const clean = world({ '20261101000000_a': 'ALTER TABLE "t" ADD COLUMN "x" TEXT;' })
    assert.match(run('--dir', clean, '--preflight').stdout, /No pre-flight query applies/)
    rmSync(clean, { recursive: true, force: true })
    assert.equal(run('--dir', join(dir, 'nothing'), '--preflight').status, 2, 'an unreadable directory is still a usage error')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
