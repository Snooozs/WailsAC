// The report on a hand-made audit, so every line of it can be compared with the characters it must have.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { audit, formatJson, formatMarkdown, formatText, fsRepo, realItems, realRepoAvailable, REPO_ROOT, LEDGER, HOSTS } from './load.mjs'

const evidence = (file, line, text) => ({ file, line, text })
const made = () => ({
  results: new Map([
    ['geo-retention', { verdict: 'gap', facts: ['first fact', 'second fact', 'third fact'], evidence: [evidence('a/b.ts', 7, 'const x = `y`')] }],
    ['login-discord-only', { verdict: 'holds', facts: ['fine'], evidence: [] }],
    ['guild-join-scope', { verdict: 'unreadable', facts: ['gone'], evidence: [] }],
    ['twofactor-secret', { verdict: 'holds', facts: ['fine'], evidence: [] }],
    ['vpn-lookup', { verdict: 'unreadable', facts: ['gone'], evidence: [] }],
    ['ai-support-gated', { verdict: 'unreadable', facts: ['gone'], evidence: [] }],
  ]),
  problems: [{ kind: 'sentence_changed', id: '3.4', message: 'the wording changed' }],
  coverage: { sentences: 42, code: 24, organizational: 6, legal: 8, external: 3, unchecked: 1, withCheck: 24 },
  gaps: [{ check: 'geo-retention', finding: 'F-035', items: ['5.4'], facts: ['first fact', 'second fact', 'third fact'] }],
  columns: [
    { id: 'A.b', type: 'String', cls: 'identity', covered: [], note: 'x | y\nz' },
    { id: 'A.c', type: 'String?', cls: 'credential', covered: [], note: 'secret' },
    { id: 'A.d', type: 'Json', cls: 'content', covered: ['3.6', '4.1'], note: 'covered' },
    { id: 'A.e', type: 'String', cls: 'operational', covered: [], note: 'n' },
  ],
})
const items = [{ id: '5.4', section: 5, index: 4, text: 'The position is kept for 15 minutes.', fp: 'x' }]

test('text: three summary lines, the problems with their ids, then each gap with its first two facts', () => {
  const lines = formatText(made()).split('\n')
  assert.equal(lines[0], '42 sentences: 24 checked against code, 8 legal, 6 organizational, 3 about others, 1 not checked yet')
  assert.equal(lines[1], '6 checks: 2 hold, 1 gaps, 3 unreadable')
  assert.equal(lines[2], '4 columns that can hold personal data, 1 of them without a sentence that covers them')
  assert.equal(lines[3], '')
  assert.equal(lines[4], '1 thing to look at again:')
  assert.equal(lines[5], `  ${'sentence_changed'.padEnd(20)} ${'3.4'.padEnd(28)} the wording changed`)
  assert.equal(lines[6], '')
  assert.equal(lines[7], 'Gaps (the code does something the policy does not say):')
  assert.equal(lines[8], `  ${'F-035'.padEnd(6)} ${'geo-retention'.padEnd(30)} sentences 5.4`)
  assert.equal(lines[9], '         first fact')
  assert.equal(lines[10], '         second fact')
  assert.equal(lines.length, 11)
})

test('text: several problems are counted in the plural, none says the ledger still holds, no gaps no gap section', () => {
  const two = made()
  two.problems.push({ kind: 'column_new', id: 'X.y', message: 'new' })
  assert.match(formatText(two), /\n2 things to look at again:\n/)
  const none = made()
  none.problems = []
  none.gaps = []
  const text = formatText(none)
  assert.match(text, /\n\nThe ledger still describes the policy and the code\.$/)
  assert.doesNotMatch(text, /Gaps/)
  assert.doesNotMatch(text, /to look at again/)
})

test('markdown: gaps with their sentence, facts and evidence; a table of sentences, columns and hosts; cells are escaped', () => {
  const md = formatMarkdown(made(), items)
  const lines = md.split('\n')
  assert.equal(lines[0], '# Privacy policy against the code')
  assert.ok(md.includes('**42 sentences:** 24 are held against code (6 checks), 8 are legal text, 6 describe how the operator works, 3 are about other parties, 1 could be checked and is not yet.'))
  assert.ok(md.includes('### F-035 · geo-retention'))
  assert.ok(md.includes('Sentences **5.4**: The map position is kept while the player is online and for 15 minutes after joining.'))
  assert.ok(md.includes('> 5.4: The position is kept for 15 minutes.'))
  assert.ok(md.includes('* first fact\n* second fact\n* third fact'))
  assert.ok(md.includes("* `a/b.ts:7` `const x = 'y'`"), 'a backtick in the quoted line is replaced')
  assert.ok(md.includes('| sentence | kind | checks | answer | note |'))
  assert.ok(lines.some((l) => l.startsWith('| 5.4 | code | geo-no-ip, geo-retention | ?, gap | ')), 'a check the audit has no answer for shows as ?')
  assert.ok(md.includes('| 1.1 | organizational | — | — | who runs the service |'))
  assert.ok(md.includes('| A.b | String | identity | — | x \\| y z |'), 'a pipe is escaped and a newline flattened')
  assert.ok(md.includes('| A.d | Json | content | 3.6, 4.1 | covered |'))
  assert.ok(md.includes('| docs.fivem.net | browser | model preview images on the Models page |'))
  assert.ok(md.includes('| ingress.wailsac.eu | none | the license server itself |'))
  const hosts = md.split('## Other hosts')[1].split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| host') && !l.startsWith('|---'))
  assert.deepEqual(hosts.map((l) => l.split(' | ')[0].slice(2)), Object.keys(HOSTS).sort((a, b) => a.localeCompare(b)))
  assert.equal(lines.filter((l) => /^\| \d+\.\d+ \|/.test(l)).length, LEDGER.length, 'one row per sentence')
})

test('markdown: with no gap it says so, and a gap on a sentence that is gone shows a marker', () => {
  const none = made()
  none.gaps = []
  assert.ok(formatMarkdown(none, items).includes('## Gaps\n\nA gap is something'))
  assert.ok(formatMarkdown(none, items).includes('\n\nNone.\n'))
  const lost = made()
  assert.ok(formatMarkdown(lost, []).includes('> 5.4: (missing)'))
})

test('json: coverage, problems, one entry per check with its answer, facts and evidence, and the columns', () => {
  const data = JSON.parse(formatJson(made()))
  assert.deepEqual(Object.keys(data), ['coverage', 'problems', 'checks', 'columns'])
  assert.deepEqual(data.checks.map((c) => [c.id, c.verdict]), [['geo-retention', 'gap'], ['login-discord-only', 'holds'], ['guild-join-scope', 'unreadable'], ['twofactor-secret', 'holds'], ['vpn-lookup', 'unreadable'], ['ai-support-gated', 'unreadable']])
  assert.deepEqual(data.checks[0].evidence, [evidence('a/b.ts', 7, 'const x = `y`')])
  assert.equal(data.coverage.sentences, 42)
  assert.equal(data.columns.length, 4)
  assert.ok(formatJson(made()).includes('\n  "coverage"'), 'indented')
})

const pinned = new URL('../PRIVACY-CLAIMS.md', import.meta.url)
test('the Markdown report in this folder is what the report code writes for the real repository', { skip: (!realRepoAvailable || !existsSync(pinned)) && 'no repository or no report' }, async () => {
  const items = await realItems()
  const result = audit({ repo: fsRepo(REPO_ROOT), items })
  assert.equal(readFileSync(pinned, 'utf8').trimEnd(), formatMarkdown(result, items).trimEnd())
})

test('markdown: more than one sentence that could be checked and is not is "are"', () => {
  const two = made()
  two.coverage = { ...two.coverage, unchecked: 2 }
  assert.ok(formatMarkdown(two, items).includes('2 could be checked and are not yet.'))
})
