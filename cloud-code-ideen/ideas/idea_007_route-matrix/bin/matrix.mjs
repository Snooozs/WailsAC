#!/usr/bin/env node
// Usage: node bin/matrix.mjs [panelDir] [--format=md|json|findings] [--check=baseline.json] [--write=file]
// Exit: 0 clean, 1 a violation (or a drift against --check), 3 blind spot (stale vocabulary), 2 usage.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { analyzeFileSet, loadTypeScript, readSourceTree } from '../src/sources.ts'
import { renderMarkdown, snapshot } from '../src/render.ts'

const args = process.argv.slice(2)
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
// A bare --check (or --write) compares (writes) nothing; it used to be silently ignored, which let a CI step pass without comparing.
for (const name of ['check', 'write']) if (args.includes(`--${name}`)) { console.error(`--${name} needs a value: --${name}=<file>`); process.exit(2) }
const panel = resolve(args.find((a) => !a.startsWith('--')) ?? new URL('../../../../Panel', import.meta.url).pathname)
const { ts } = await loadTypeScript(panel)
const set = readSourceTree(resolve(panel, 'apps/server/src'))
const matrix = analyzeFileSet(ts, set)
const format = flag('format') ?? 'md'
const out = format === 'json' ? JSON.stringify(snapshot(matrix), null, 2) : format === 'findings'
  ? matrix.findings.map((f) => `${f.severity.toUpperCase().padEnd(9)} ${f.rule} ${f.row ?? '-'} ${f.where} ${f.message}`).join('\n')
  : renderMarkdown(matrix, { typescriptVersion: ts.version })
if (flag('write')) writeFileSync(resolve(flag('write')), `${out}\n`)
else console.log(out)

const check = flag('check')
if (check) {
  const baseline = JSON.parse(readFileSync(resolve(check), 'utf8'))
  const current = snapshot(matrix)
  const keyOf = (r) => `${r.id}|${r.class}|${r.flags.join(',')}|${r.chain.join('>')}`
  const was = new Map(baseline.rows.map((r) => [r.id, keyOf(r)]))
  const now = new Map(current.rows.map((r) => [r.id, keyOf(r)]))
  const drift = [
    ...[...now].filter(([id, k]) => was.get(id) !== k).map(([id, k]) => `${was.has(id) ? 'changed' : 'new    '} ${k}`),
    ...[...was].filter(([id]) => !now.has(id)).map(([id]) => `removed ${id}`),
  ]
  if (drift.length) { console.error(`\nroute matrix differs from ${check}:\n${drift.join('\n')}`); process.exit(1) }
}
const violations = matrix.findings.filter((f) => f.severity === 'violation').length
const blind = matrix.findings.filter((f) => f.severity === 'blind').length
process.exit(violations ? 1 : blind ? 3 : 0)
