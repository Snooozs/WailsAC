import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PATHS, realRepoAvailable } from './load.mjs'
import { COMPOSE, FILES } from './fixtures.mjs'

const cli = new URL('../bin/env-contract.mjs', import.meta.url).pathname
const baselineFile = new URL('../env-baseline.json', import.meta.url).pathname
const run = (...args) => spawnSync(process.execPath, ['--no-warnings', cli, ...args], { encoding: 'utf8' })
const skip = !realRepoAvailable && 'the Panel sources are not next to this workspace'

function writeRepo(files) {
  const root = mkdtempSync(join(tmpdir(), 'env-contract-'))
  for (const [path, text] of Object.entries(files)) { mkdirSync(join(root, dirname(path)), { recursive: true }); writeFileSync(join(root, path), text) }
  return root
}
const withTemp = (files, body) => { const root = writeRepo(files); try { return body(root) } finally { rmSync(root, { recursive: true, force: true }) } }

test('on the real repository without a baseline: the error and the warnings make it exit 1', { skip }, () => {
  const r = run()
  assert.equal(r.status, 1, r.stderr)
  assert.match(r.stdout, /14 findings \(1 error, 5 warn, 8 info\)/)
  assert.match(r.stdout, /ERROR E1 ingress-api {2}STEAM_API_KEY/)
})

test('on the real repository against the committed baseline: nothing new, exit 0', { skip }, () => {
  const r = run('--baseline', baselineFile)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /0 new, 14 known\n$/)
  assert.ok(!r.stdout.includes('resolved since the baseline'))
})

test('the Markdown report in this folder is what a fresh run writes', { skip }, () => {
  const r = run('--format', 'md')
  assert.equal(r.status, 1)
  assert.equal(readFileSync(new URL('../ENV-CONTRACT.md', import.meta.url), 'utf8').trimEnd(), r.stdout.trimEnd())
})

test('JSON carries findings and inventory', { skip }, () => {
  const data = JSON.parse(run('--format', 'json').stdout)
  assert.equal(data.findings.length, 14)
  assert.ok(data.inventory.length > 60)
  assert.deepEqual(Object.keys(data.findings[0]), ['rule', 'severity', 'service', 'name', 'message', 'evidence'])
})

test('--out writes the file and prints nothing', () => {
  withTemp(FILES, (root) => {
    const out = join(root, 'report.md')
    const r = run('--root', root, '--format', 'md', '--out', out)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, '')
    assert.match(readFileSync(out, 'utf8'), /^# Environment contract\n/)
    assert.ok(readFileSync(out, 'utf8').endsWith('\n'))
  })
})

test('--root on a repository in which everything agrees: no finding, exit 0', () => {
  withTemp(FILES, (root) => {
    const r = run('--root', root)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.stdout.trim(), '0 findings (0 error, 0 warn, 0 info)')
  })
})

test('a finding that is only info does not fail the run; a warning does', () => {
  const info = { ...FILES, 'Panel/apps/server/src/index.ts': `${FILES['Panel/apps/server/src/index.ts']}const a = process.env.NEWVAR ?? "d"\n` }
  withTemp(info, (root) => assert.equal(run('--root', root).status, 0))
  const warn = { ...FILES, 'Panel/apps/server/src/index.ts': `${FILES['Panel/apps/server/src/index.ts']}const a = process.env.NEWVAR\n` }
  withTemp(warn, (root) => { const r = run('--root', root); assert.equal(r.status, 1); assert.match(r.stdout, /1 findings \(0 error, 1 warn, 0 info\)/) })
})

test('baseline: --update-baseline writes it and exits 0, later runs know the findings; a new one fails; a fixed one is resolved', () => {
  const warn = { ...FILES, 'Panel/apps/server/src/index.ts': `${FILES['Panel/apps/server/src/index.ts']}const a = process.env.NEWVAR\n` }
  withTemp(warn, (root) => {
    const baseline = join(root, 'baseline.json')
    const update = run('--root', root, '--baseline', baseline, '--update-baseline')
    assert.equal(update.status, 0, update.stderr)
    assert.deepEqual(JSON.parse(readFileSync(baseline, 'utf8')), { entries: [{ rule: 'E1', service: 'server', name: 'NEWVAR', severity: 'warn' }] })
    assert.ok(readFileSync(baseline, 'utf8').endsWith('}\n'))
    const known = run('--root', root, '--baseline', baseline)
    assert.equal(known.status, 0, known.stdout)
    assert.match(known.stdout, /0 new, 1 known/)
    writeFileSync(join(root, 'Panel/apps/server/src/index.ts'), `${warn['Panel/apps/server/src/index.ts']}const b = process.env.OTHERVAR\n`)
    const fresh = run('--root', root, '--baseline', baseline)
    assert.equal(fresh.status, 1)
    assert.match(fresh.stdout, /^NEW WARN +E1 server +OTHERVAR/m)
    assert.match(fresh.stdout, /1 new, 1 known/)
    writeFileSync(join(root, 'Panel/apps/server/src/index.ts'), FILES['Panel/apps/server/src/index.ts'])
    const resolved = run('--root', root, '--baseline', baseline)
    assert.equal(resolved.status, 0)
    assert.match(resolved.stdout, /0 new, 0 known, 1 resolved since the baseline: E1 server NEWVAR/)
  })
})

test('baseline: --update-baseline without a file, and a baseline that cannot be read, are usage problems (exit 2)', () => {
  withTemp(FILES, (root) => {
    const noFile = run('--root', root, '--update-baseline')
    assert.equal(noFile.status, 2)
    assert.match(noFile.stderr, /^usage:/)
    const missing = run('--root', root, '--baseline', join(root, 'nope.json'))
    assert.equal(missing.status, 2)
    assert.match(missing.stderr, /^cannot read the baseline: /)
    writeFileSync(join(root, 'broken.json'), '{ not json')
    assert.equal(run('--root', root, '--baseline', join(root, 'broken.json')).status, 2)
  })
})

test('usage: unknown flag, missing value, bad format all print the usage line and exit 2', () => {
  for (const args of [['--nope'], ['--root'], ['--format'], ['--format', 'xml'], ['--out'], ['--baseline'], ['--root', '--format']]) {
    const r = run(...args)
    assert.equal(r.status, 2, args.join(' '))
    assert.match(r.stderr, /^usage: env-contract\.mjs /, args.join(' '))
    assert.equal(r.stdout, '')
  }
})

test('an unreadable repository says which file is missing and exits 2', () => {
  withTemp({ 'x.txt': '' }, (root) => {
    const r = run('--root', root)
    assert.equal(r.status, 2)
    assert.equal(r.stderr.trim(), `cannot read ${PATHS.compose} below ${root}`)
  })
  const { [PATHS.example]: _drop, ...noExample } = FILES
  withTemp(noExample, (root) => assert.equal(run('--root', root).stderr.trim(), `cannot read ${PATHS.example} below ${root}`))
  withTemp({ ...FILES, [PATHS.compose]: 'version: 3\n' }, (root) => {
    const r = run('--root', root)
    assert.equal(r.status, 2)
    assert.match(r.stderr, /has no services I can read: no `services:` block found below /)
  })
})

test('what the compose reader does not understand is printed as a note on stderr and does not change the exit code', () => {
  withTemp({ ...FILES, [PATHS.compose]: COMPOSE.replace('PORT: "3000"', '??? odd') }, (root) => {
    const r = run('--root', root)
    assert.equal(r.status, 0, r.stdout)
    assert.match(r.stderr, /^note: server: line \d+ of the environment block is not understood: \?\?\? odd$/m)
  })
})

test('the committed baseline is exactly the findings of the real repository today', { skip }, () => {
  const r = run('--baseline', baselineFile)
  assert.match(r.stdout, /0 new, 14 known$/m)
  assert.equal(JSON.parse(readFileSync(baselineFile, 'utf8')).entries.length, 14)
})
