import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { REPO_ROOT, realRepoAvailable } from './load.mjs'

const cli = new URL('../bin/privacy-claims.mjs', import.meta.url).pathname
const run = (...args) => spawnSync(process.execPath, ['--no-warnings', cli, ...args], { encoding: 'utf8' })
const skip = !realRepoAvailable && 'the Panel sources are not next to this workspace'

test('on the real repository: exit 0 and a summary that says the ledger still holds', { skip }, () => {
  const r = run()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^42 sentences: 24 checked against code, 8 legal, 6 organizational, 3 about others, 1 not checked yet/)
  assert.match(r.stdout, /25 checks: 17 hold, 8 gaps, 0 unreadable/)
  assert.match(r.stdout, /The ledger still describes the policy and the code\./)
  assert.match(r.stdout, /F-032 {2}browser-third-party-contacts/)
})

test('the Markdown report in this folder is what a fresh run writes', { skip }, () => {
  const r = run('--format', 'md')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(readFileSync(new URL('../PRIVACY-CLAIMS.md', import.meta.url), 'utf8').trimEnd(), r.stdout.trimEnd())
})

test('JSON has the coverage, the problems, one entry per check and one per column', { skip }, () => {
  const r = run('--format', 'json')
  const data = JSON.parse(r.stdout)
  assert.equal(data.coverage.sentences, 42)
  assert.deepEqual(data.problems, [])
  assert.equal(data.checks.length, 25)
  assert.ok(data.checks.every((c) => ['holds', 'gap', 'unreadable'].includes(c.verdict) && Array.isArray(c.facts)))
  assert.equal(data.columns.length, 65)
})

test('--out writes the file and prints nothing', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'privacy-cli-'))
  try {
    const out = join(dir, 'report.md')
    const r = run('--format', 'md', '--out', out)
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
    assert.match(readFileSync(out, 'utf8'), /^# Privacy policy against the code/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a repository that has the policy and none of the code: every check is unreadable and the exit code is 1', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'privacy-cli-root-'))
  try {
    mkdirSync(join(dir, 'Panel/apps/web/lib'), { recursive: true })
    copyFileSync(`${REPO_ROOT}/Panel/apps/web/lib/privacy-content.ts`, join(dir, 'Panel/apps/web/lib/privacy-content.ts'))
    const r = run('--root', dir)
    assert.equal(r.status, 1)
    assert.match(r.stdout, /25 checks: 0 hold, 0 gaps, 25 unreadable/)
    assert.match(r.stdout, /schema_unreadable/)
    assert.match(r.stdout, /verdict_changed/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('usage errors and a missing policy exit with 2', () => {
  assert.equal(run('--nonsense').status, 2)
  assert.equal(run('--format', 'html').status, 2)
  assert.equal(run('--format').status, 2)
  assert.equal(run('--root').status, 2)
  const dir = mkdtempSync(join(tmpdir(), 'privacy-cli-empty-'))
  try {
    const r = run('--root', dir)
    assert.equal(r.status, 2)
    assert.match(r.stderr, /no privacy policy at/)
    assert.equal(existsSync(join(dir, 'Panel')), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
