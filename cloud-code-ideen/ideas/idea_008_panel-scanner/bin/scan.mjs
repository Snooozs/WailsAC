#!/usr/bin/env node
// Usage: node bin/scan.mjs [panelDir] [--format=md|json|text] [--write=file] [--check=baseline.json]
// Exit: 0 ok, 1 more findings of a rule/file than the baseline allows, 2 usage.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadTypeScript } from '../../idea_007_route-matrix/src/sources.ts'
import { renderMarkdown, scanTree, countsByRuleAndFile } from '../src/report.ts'

const args = process.argv.slice(2)
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
// A bare --check (or --write) compares (writes) nothing; it used to be silently ignored, which let a CI step pass without comparing.
for (const name of ['check', 'write']) if (args.includes(`--${name}`)) { console.error(`--${name} needs a value: --${name}=<file>`); process.exit(2) }
const panel = resolve(args.find((a) => !a.startsWith('--')) ?? new URL('../../../../Panel', import.meta.url).pathname)
const { ts } = await loadTypeScript(panel)
const webDir = join(panel, 'apps/web')
const files = {}
const walk = (dir, base) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.next') walk(p, base) }
    else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.test\.|\.d\.ts$/.test(e.name)) files[p.slice(base.length + 1)] = readFileSync(p, 'utf8')
  }
}
for (const d of ['app', 'components', 'lib', 'hooks']) { try { walk(join(webDir, d), webDir) } catch { /* directory may not exist */ } }
const result = scanTree(ts, files)
const format = flag('format') ?? 'md'
const out = format === 'json' ? JSON.stringify({ counts: countsByRuleAndFile(result.findings), findings: result.findings }, null, 2)
  : format === 'text' ? result.findings.map((f) => `${f.rule} ${f.file}:${f.line} ${f.message}`).join('\n')
  : renderMarkdown(result, ts.version)
if (flag('write')) writeFileSync(resolve(flag('write')), `${out}\n`)
else console.log(out)
const check = flag('check')
if (check) {
  const base = JSON.parse(readFileSync(resolve(check), 'utf8')).counts
  const now = countsByRuleAndFile(result.findings)
  const worse = Object.entries(now).filter(([k, n]) => n > (base[k] ?? 0))
  if (worse.length) { console.error(`\nmore findings than the baseline allows:\n${worse.map(([k, n]) => `${k}: ${n} (baseline ${base[k] ?? 0})`).join('\n')}`); process.exit(1) }
}
