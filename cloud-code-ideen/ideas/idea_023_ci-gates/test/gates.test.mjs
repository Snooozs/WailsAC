import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { GATES, WORKSPACE, contractLintVerdict, defaultSpawn, exitCodeOf, renderTable, runGates } from '../src/gates.mjs'

const known = [
  'FAIL  C02  Downstream push types agree',
  '        [VIOLATION] "license_watermark" can be published by the Panel hub but ingress-api\'s decoder drops it',
  '        [VIOLATION] "license_watermark" is a push type in ingress.js that the ingress-api decoder would not forward',
  '2 violation(s), 0 blind, 2 known exception(s), 5 note(s)',
].join('\n')

describe('verdicts', () => {
  it('contract lint: the F-001 pair is "known", nothing else is', () => {
    assert.equal(contractLintVerdict({ status: 1, out: known }).verdict, 'known')
    assert.equal(contractLintVerdict({ status: 0, out: 'all ok' }).verdict, 'pass')
    const three = `${known.replace('2 violation(s)', '3 violation(s)')}\n[VIOLATION] "another_type" is missing`
    assert.equal(contractLintVerdict({ status: 1, out: three }).verdict, 'fail')
    const threeAlike = `${known.replace('2 violation(s)', '3 violation(s)')}\n[VIOLATION] "license_watermark" again`
    assert.equal(contractLintVerdict({ status: 1, out: threeAlike }).verdict, 'fail', 'a third violation of the same kind is still a new one')
    assert.equal(contractLintVerdict({ status: 1, out: known.replace('"license_watermark" is a push type', '"other" is a push type') }).verdict, 'fail', 'two violations, but not the known two')
    assert.equal(contractLintVerdict({ status: 1, out: known.replace('0 blind', '1 blind') }).verdict, 'fail', 'a blind rule is a failure')
    assert.equal(contractLintVerdict({ status: 2, out: 'crash' }).verdict, 'fail')
    assert.equal(contractLintVerdict({ status: 1, out: 'no summary line' }).verdict, 'fail')
  })
  it('every other gate passes on exit 0 and fails on any other exit, including a crash (2) and "blind" (3)', () => {
    for (const gate of GATES.filter((g) => g.id !== 'contract-lint')) {
      assert.equal(gate.verdict({ status: 0, out: 'x' }).verdict, 'pass', gate.id)
      for (const status of [1, 2, 3, 137]) assert.equal(gate.verdict({ status, out: 'x' }).verdict, 'fail', `${gate.id} exit ${status}`)
    }
  })
})

describe('the runner', () => {
  const scripted = (map) => (args) => map(args)
  it('runs all gates, skips the one whose tool is missing, and exits 0 when none fails', () => {
    const results = runGates({ spawn: (args) => { const isContractLint = args.some((a) => String(a).includes('idea_003_contract-lint')); return { status: isContractLint ? 1 : 0, out: isContractLint ? known : 'ok' } }, available: { postgres: () => false } })
    assert.equal(results.length, GATES.length)
    assert.deepEqual(results.filter((r) => r.verdict === 'skip').map((r) => r.id), ['schema-drift'])
    assert.equal(results.find((r) => r.id === 'contract-lint').verdict, 'known')
    assert.equal(exitCodeOf(results), 0)
  })
  it('one failing gate fails the run, and a run of nothing is not a pass', () => {
    const results = runGates({ spawn: scripted((args) => ({ status: String(args[0]).includes('matrix') ? 1 : 0, out: known })), available: { postgres: () => true } })
    assert.equal(results.find((r) => r.id === 'route-matrix').verdict, 'fail')
    assert.equal(exitCodeOf(results), 1)
    assert.equal(exitCodeOf([]), 1)
    assert.equal(exitCodeOf(runGates({ only: ['no-such-gate'], spawn: () => ({ status: 0, out: '' }) })), 1)
  })
  it('--only selects (in the order of the gate list), and a postgres gate runs when postgres is available', () => {
    const results = runGates({ only: ['schema-drift', 'env-contract'], spawn: () => ({ status: 0, out: '0 new, 14 known' }), available: { postgres: () => true } })
    assert.deepEqual(results.map((r) => [r.id, r.verdict]), [['schema-drift', 'pass'], ['env-contract', 'pass']])
  })
  it('the table shows every verdict and the totals', () => {
    const text = renderTable([{ id: 'a', verdict: 'pass', seconds: 1, note: 'fine' }, { id: 'bb', verdict: 'fail', seconds: 12.34, note: 'broken' }, { id: 'bc', verdict: 'fail', seconds: 1, note: 'broken too' }, { id: 'c', verdict: 'skip', seconds: 0, note: 'no tool' }, { id: 'd', verdict: 'known', seconds: 0.1, note: 'F-001' }])
    assert.match(text, /PASS +a +1\.0s +fine/)
    assert.match(text, /FAIL +bb +12\.3s +broken/)
    assert.match(text, /1 pass, 1 known, 1 skipped, 2 FAIL/)
  })
})

describe('the real gates, on the repository as checked out', () => {
  const fast = GATES.filter((g) => g.id !== 'schema-drift').map((g) => g.id)
  it('every fast gate passes or is the documented F-001 exception', () => {
    const results = runGates({ only: fast, available: { postgres: () => false } })
    assert.deepEqual(results.filter((r) => r.verdict === 'fail').map((r) => `${r.id}: ${r.note}`), [])
    assert.equal(results.length, fast.length)
    assert.equal(results.find((r) => r.id === 'contract-lint').verdict, 'known')
  })
  it('negative control: a baseline that is one finding stricter than reality makes the scanner gate fail', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gates-'))
    try {
      const baseline = JSON.parse(readFileSync(join(WORKSPACE, 'ideas/idea_008_panel-scanner/scan-baseline.json'), 'utf8'))
      const key = Object.keys(baseline.counts)[0]
      baseline.counts[key] -= 1
      const strict = join(dir, 'strict.json')
      writeFileSync(strict, JSON.stringify(baseline))
      const gate = GATES.find((g) => g.id === 'panel-scan')
      const args = gate.run().map((a) => (String(a).startsWith('--check=') ? `--check=${strict}` : a))
      const { status, out } = defaultSpawn(args)
      assert.equal(status, 1)
      assert.equal(gate.verdict({ status, out }).verdict, 'fail')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('a gate killed by a signal is not a pass', () => {
    const { status } = defaultSpawn(['-e', 'process.kill(process.pid, "SIGKILL")'])
    assert.notEqual(status, 0)
    assert.equal(defaultSpawn(['-e', 'process.exit(0)']).status, 0)
    assert.equal(defaultSpawn(['-e', 'process.exit(7)']).status, 7)
  })
  it('the three baseline CLIs refuse a bare --check or --write instead of ignoring it', () => {
    for (const [dir, file] of [['idea_007_route-matrix', 'matrix.mjs'], ['idea_008_panel-scanner', 'scan.mjs'], ['idea_014_index-coverage', 'coverage.mjs']]) {
      for (const flag of ['--check', '--write']) {
        const { status, out } = defaultSpawn([join(WORKSPACE, 'ideas', dir, 'bin', file), flag])
        assert.equal(status, 2, `${file} ${flag}`)
        assert.match(out, new RegExp(`${flag} needs a value`))
      }
    }
  })
  it('negative control: the scanner gate really compares (the bare --check flag compares nothing: it needs --check=<file>)', () => {
    const gate = GATES.find((g) => g.id === 'panel-scan')
    assert.ok(gate.run().some((a) => /^--check=.+scan-baseline\.json$/.test(String(a))))
    for (const id of ['route-matrix', 'index-coverage']) assert.ok(GATES.find((g) => g.id === id).run().some((a) => /^--check=.+\.json$/.test(String(a))), id)
  })
})
