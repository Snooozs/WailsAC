import { test } from 'node:test'
import assert from 'node:assert/strict'
import { againstBaseline, baselineOf, findingKey, formatJson, formatMarkdown, formatText, inventory, summaryOf } from './load.mjs'
import { scenario } from './fixtures.mjs'

const finding = (over = {}) => ({ rule: 'E1', severity: 'warn', service: 'server', name: 'A', message: 'm', evidence: [], ...over })

test('findingKey names rule, service and variable; severity and text do not change it', () => {
  assert.equal(findingKey(finding()), 'E1:server:A')
  assert.equal(findingKey(finding({ severity: 'error', message: 'other' })), 'E1:server:A')
  assert.notEqual(findingKey(finding({ service: 'web' })), findingKey(finding()))
  assert.notEqual(findingKey(finding({ rule: 'E2' })), findingKey(finding()))
  assert.notEqual(findingKey(finding({ name: 'B' })), findingKey(finding()))
})

test('baselineOf keeps what identifies a finding and its severity, nothing else', () => {
  assert.deepEqual(baselineOf([finding({ evidence: [{ file: 'f', line: 1, text: 't' }] })]), { entries: [{ rule: 'E1', service: 'server', name: 'A', severity: 'warn' }] })
  assert.deepEqual(baselineOf([]), { entries: [] })
})

test('againstBaseline: new, known and resolved are told apart by key', () => {
  const known = finding({ name: 'KNOWN' })
  const fresh = finding({ name: 'FRESH' })
  const baseline = { entries: [{ rule: 'E1', service: 'server', name: 'KNOWN', severity: 'warn' }, { rule: 'E3', service: '(example)', name: 'GONE', severity: 'warn' }] }
  const result = againstBaseline([known, fresh], baseline)
  assert.deepEqual(result.fresh, [fresh])
  assert.deepEqual(result.known, [known])
  assert.deepEqual(result.resolved, [{ rule: 'E3', service: '(example)', name: 'GONE', severity: 'warn' }])
  const same = againstBaseline([known], { entries: [baseline.entries[0]] })
  assert.deepEqual([same.fresh.length, same.known.length, same.resolved.length], [0, 1, 0])
  const sameNameOtherRule = againstBaseline([finding({ rule: 'E2', name: 'KNOWN' })], baseline)
  assert.equal(sameNameOtherRule.fresh.length, 1)
  assert.equal(sameNameOtherRule.resolved.length, 2)
  const otherService = againstBaseline([finding({ name: 'KNOWN', service: 'web' })], baseline)
  assert.equal(otherService.fresh.length, 1)
})

test('summaryOf counts the three severities', () => {
  assert.equal(summaryOf([]), '0 findings (0 error, 0 warn, 0 info)')
  assert.equal(summaryOf([finding({ severity: 'error' }), finding({ severity: 'warn' }), finding({ severity: 'warn' }), finding({ severity: 'info' })]), '4 findings (1 error, 2 warn, 1 info)')
})

test('formatText: one line per finding with severity, rule, service, name and message, then the summary', () => {
  const text = formatText([finding({ severity: 'error', rule: 'E3', service: '(example)', name: 'LONGER_NAME', message: 'the message' })])
  const lines = text.split('\n')
  assert.equal(lines[0], `    ERROR E3 (example)    ${'LONGER_NAME'.padEnd(38)} the message`)
  assert.equal(lines[1], '')
  assert.equal(lines[2], '1 findings (1 error, 0 warn, 0 info)')
  assert.equal(lines.length, 3)
  assert.equal(formatText([finding({ severity: 'info' })]).split('\n')[0].startsWith('    INFO  E1 server'), true)
})

test('formatText with a baseline marks new findings and says what was resolved', () => {
  const fresh = finding({ name: 'FRESH' })
  const known = finding({ name: 'KNOWN' })
  const comparison = againstBaseline([fresh, known], { entries: [{ rule: 'E1', service: 'server', name: 'KNOWN', severity: 'warn' }, { rule: 'E2', service: 'web', name: 'OLD', severity: 'warn' }, { rule: 'E4', service: 'server', name: 'OLDER', severity: 'info' }] })
  const lines = formatText([fresh, known], comparison).split('\n')
  assert.ok(lines[0].startsWith('NEW WARN'), lines[0])
  assert.ok(lines[1].startsWith('    WARN'), lines[1])
  assert.equal(lines.at(-1), '1 new, 1 known, 2 resolved since the baseline: E2 web OLD, E4 server OLDER')
  const none = formatText([known], againstBaseline([known], { entries: [{ rule: 'E1', service: 'server', name: 'KNOWN', severity: 'warn' }] })).split('\n')
  assert.equal(none.at(-1), '0 new, 1 known')
})

test('formatMarkdown: a section per rule with its count, "None." when empty, evidence beneath its finding', () => {
  const md = formatMarkdown([finding({ evidence: [{ file: 'a/b.ts', line: 7, text: 'x = `y`' }] }), finding({ rule: 'E3', service: '(example)', name: 'Z', severity: 'info', message: 'z msg' })], [])
  assert.match(md, /^# Environment contract\n/)
  assert.match(md, /\*\*2 findings \(0 error, 1 warn, 1 info\)\.\*\*/)
  assert.match(md, /## E1 — Read by the code, never passed to the container \(1\)\n\n\* \*\*warn\*\* `server` `A`: m\n {2}\* `a\/b\.ts:7` `x = 'y'`\n/)
  assert.match(md, /## E2 — Substituted by the compose file, not listed in the example \(0\)\n\nNone\.\n/)
  assert.match(md, /## E3 — Listed in the example, used by nothing \(1\)\n\n\* \*\*info\*\* `\(example\)` `Z`: z msg\n/)
  assert.match(md, /## E4 — Passed to the container, never named in its source \(0\)\n\nNone\./)
  assert.match(md, /## E5 — An unset variable arrives as an empty string and defeats a `\?\?` fallback \(0\)\n\nNone\./)
  assert.match(formatMarkdown([], [], { title: 'Custom' }), /^# Custom\n/)
})

test('formatMarkdown: the inventory table has a row per variable, an em dash for no form and pipes escaped', () => {
  const rows = [{ service: 'server', name: 'A', reads: 2, forms: ['bare', 'nullish-default'], providedBy: 'compose environment', documented: true }, { service: 'web', name: 'B', reads: 0, forms: [], providedBy: '—', documented: false }, { service: 'x', name: 'C', reads: 1, forms: ['a|b'], providedBy: 'p', documented: false }]
  const md = formatMarkdown([], rows)
  assert.match(md, /\| service \| variable \| read \| form \| provided by \| documented \|\n\|---\|---\|---\|---\|---\|---\|\n/)
  assert.match(md, /\| server \| A \| 2 \| bare, nullish-default \| compose environment \| yes \|\n/)
  assert.match(md, /\| web \| B \| 0 \| — \| — \| no \|\n/)
  assert.match(md, /\| x \| C \| 1 \| a\\\|b \| p \| no \|\n/)
  assert.ok(md.endsWith('\n'))
})

test('formatJson carries the findings and the inventory untouched', () => {
  const s = scenario()
  const rows = inventory(s)
  const parsed = JSON.parse(formatJson([finding()], rows))
  assert.deepEqual(Object.keys(parsed), ['findings', 'inventory'])
  assert.ok(formatJson([], []).startsWith('{\n  "findings": []'))
  assert.deepEqual(parsed.findings, [finding()])
  assert.equal(parsed.inventory.length, rows.length)
  assert.deepEqual(parsed.inventory[0], rows[0])
})
