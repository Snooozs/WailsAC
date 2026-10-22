// The report and the command line: stable keys for a baseline, a ratchet that fails only when something got worse.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeMod, realPanel, reportMod, ts } from './load.mjs'

const bin = new URL('../bin/coverage.mjs', import.meta.url).pathname
const committed = new URL('../index-baseline.json', import.meta.url).pathname
const panel = realPanel()
const skip = !panel && 'Panel sources not found'
const run = (...args) => spawnSync(process.execPath, ['--no-warnings', bin, ...args], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: '' } })

test('a finding key has no line number (a moved line is not a new problem) and is stable for non-query findings', () => {
  assert.equal(reportMod.findingKey({ rule: 'I1', severity: 'warn', where: 'a/b.ts:12 Ban.count', message: 'm' }), 'I1 a/b.ts Ban.count')
  assert.equal(reportMod.findingKey({ rule: 'D1', severity: 'warn', where: 'Ban', message: 'has x' }), 'D1 Ban: has x')
  assert.equal(reportMod.findingKey({ rule: 'F1', severity: 'warn', where: 'Ban.playerId', message: 'm; loaded by include at a.ts:5' }), 'F1 Ban.playerId', 'the include sites in an F1 message are not part of its key')
  const counts = reportMod.countsByKey([
    { rule: 'X1', severity: 'info', where: 'X.y', message: 'z' }, { rule: 'I1', severity: 'warn', where: 'a.ts:1 Ban.count', message: '' }, { rule: 'I1', severity: 'warn', where: 'a.ts:9 Ban.count', message: '' },
  ])
  assert.deepEqual(counts, { 'I1 a.ts Ban.count': 2, 'X1 X.y: z': 1 }, 'two sites in one file and call count twice')
  assert.deepEqual(Object.keys(counts), ['I1 a.ts Ban.count', 'X1 X.y: z'], 'keys are sorted, so a regenerated baseline does not churn')
})

test('the markdown report names every rule, the numbers of the analysis, and the tables', { skip }, () => {
  const a = analyzeMod.analyze({ ts, ...panel })
  const md = reportMod.renderMarkdown(a, Object.keys(panel.files).length, '0.0.0')
  for (const rule of ['I1', 'I2', 'I3', 'I4', 'I5', 'D1', 'D2', 'F1', 'X1']) assert.match(md, new RegExp(`^## ${rule} `, 'm'), rule)
  assert.match(md, new RegExp(`${a.located.length} Prisma calls`))
  assert.match(md, /Parsed with the TypeScript compiler 0\.0\.0/)
  assert.match(md, /^## Every call that no index serves/m)
  assert.match(md, /^## Indexes the migrated database has/m)
  assert.match(md, /\| PlayerSession \|.*playerId \(unique\) \(partial\)/, 'the partial unique index is shown as such')
  assert.ok(!md.includes('undefined') && !md.includes('[object'), 'no unrendered values')
  for (const rule of ['I1', 'F1', 'X1']) assert.equal((md.match(new RegExp(`^## ${rule} .*\\((\\d+)\\)`, 'm')) ?? [])[1], String(a.findings.filter((f) => f.rule === rule).length), rule)
})

test('the committed baseline equals what the tool finds now, and --check is a ratchet', { skip }, () => {
  const now = JSON.parse(run('--format=json').stdout).counts
  const baseline = JSON.parse(readFileSync(committed, 'utf8')).counts
  assert.deepEqual(now, baseline, 'regenerate index-baseline.json on purpose when the Panel changes')
  assert.ok(!Object.keys(now).some((k) => /\.ts:\d+/.test(k)), 'no line numbers in the baseline')
  assert.equal(run(`--check=${committed}`, '--format=text').status, 0)
  const dir = mkdtempSync(join(tmpdir(), 'index-baseline-'))
  try {
    const stricter = { counts: { ...baseline } }
    const key = Object.keys(baseline).find((k) => k.startsWith('I1 '))
    delete stricter.counts[key]
    writeFileSync(join(dir, 'stricter.json'), JSON.stringify(stricter))
    const worse = run(`--check=${join(dir, 'stricter.json')}`, '--format=text')
    assert.equal(worse.status, 1)
    assert.match(worse.stderr, new RegExp(`${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: 1 \\(baseline 0\\)`))
    const lower = { counts: { ...baseline, [key]: 0 } }
    writeFileSync(join(dir, 'lower.json'), JSON.stringify(lower))
    assert.equal(run(`--check=${join(dir, 'lower.json')}`, '--format=text').status, 1, 'a baseline count of 0 is a count, not "missing"')
    writeFileSync(join(dir, 'looser.json'), JSON.stringify({ counts: { ...baseline, 'I1 nowhere.ts Ban.count': 5 } }))
    assert.equal(run(`--check=${join(dir, 'looser.json')}`, '--format=text').status, 0, 'fewer findings than the baseline allows is fine')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
