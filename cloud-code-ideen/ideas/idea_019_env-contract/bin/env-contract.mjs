#!/usr/bin/env node
// Compares what the services read from the environment with what the compose file passes and what the example documents.
// Usage: env-contract.mjs [--root <repository>] [--format text|md|json] [--out <file>] [--baseline <file>] [--update-baseline]
// With --baseline only findings that are not in the baseline fail. Exit codes: 0 nothing new that is an error or a warning,
// 1 a new error or warning, 2 usage or an unreadable repository.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const src = (name) => import(new URL(`../src/${name}.ts`, import.meta.url).href)
const { fsRepo } = await src('repo')
const { checkContract, inventory } = await src('contract')
const { InputError, readInput } = await src('input')
const { againstBaseline, baselineOf, formatJson, formatMarkdown, formatText } = await src('report')

const opts = { root: resolve(here, '../../../..'), format: 'text', out: null, baseline: null, update: false }
const usage = () => { console.error('usage: env-contract.mjs [--root <repository>] [--format text|md|json] [--out <file>] [--baseline <file>] [--update-baseline]'); process.exit(2) }
const args = process.argv.slice(2)
for (let i = 0; i < args.length; i++) {
  const next = () => { const v = args[++i]; if (v === undefined || v.startsWith('--')) usage(); return v }
  const a = args[i]
  if (a === '--root') opts.root = resolve(next())
  else if (a === '--format') opts.format = next()
  else if (a === '--out') opts.out = resolve(next())
  else if (a === '--baseline') opts.baseline = resolve(next())
  else if (a === '--update-baseline') opts.update = true
  else usage()
}
if (!['text', 'md', 'json'].includes(opts.format)) usage()

const repo = fsRepo(opts.root)
let input
let notes
try { ({ input, notes } = readInput(repo)) } catch (error) {
  if (!(error instanceof InputError)) throw error
  console.error(`${error.message} below ${opts.root}`)
  process.exit(2)
}
const findings = checkContract(input)
const rows = inventory(input)
if (opts.update) {
  if (!opts.baseline) usage()
  writeFileSync(opts.baseline, `${JSON.stringify(baselineOf(findings), null, 2)}\n`)
}
let comparison
if (opts.baseline && !opts.update) {
  try { comparison = againstBaseline(findings, JSON.parse(readFileSync(opts.baseline, 'utf8'))) } catch (error) { console.error(`cannot read the baseline: ${error.message}`); process.exit(2) }
}
const text = opts.format === 'md' ? formatMarkdown(findings, rows) : opts.format === 'json' ? formatJson(findings, rows) : formatText(findings, comparison)
if (opts.out) writeFileSync(opts.out, `${text}\n`)
else console.log(text)
for (const note of notes) console.error(`note: ${note}`)
const failing = (comparison ? comparison.fresh : findings).filter((f) => f.severity !== 'info')
process.exit(opts.update ? 0 : failing.length ? 1 : 0)
