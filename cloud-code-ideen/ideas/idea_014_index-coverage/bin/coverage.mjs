#!/usr/bin/env node
// Usage: node bin/coverage.mjs [panelDir] [--format=md|json|text] [--write=file] [--check=baseline.json]
// Exit: 0 ok, 1 more findings of a kind than the baseline allows, 2 usage.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadTypeScript } from '../../idea_007_route-matrix/src/sources.ts'
import { analyze } from '../src/analyze.ts'
import { countsByKey, renderMarkdown } from '../src/report.ts'

const args = process.argv.slice(2)
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
// A bare --check (or --write) compares (writes) nothing; it used to be silently ignored, which let a CI step pass without comparing.
for (const name of ['check', 'write']) if (args.includes(`--${name}`)) { console.error(`--${name} needs a value: --${name}=<file>`); process.exit(2) }
const panel = resolve(args.find((a) => !a.startsWith('--')) ?? new URL('../../../../Panel', import.meta.url).pathname)
const { ts } = await loadTypeScript(panel)
const dbDir = join(panel, 'packages/database/prisma')
const schemaText = readFileSync(join(dbDir, 'schema.prisma'), 'utf8')
const migrations = readdirSync(join(dbDir, 'migrations'), { withFileTypes: true }).filter((e) => e.isDirectory())
  .map((e) => ({ name: e.name, sql: readFileSync(join(dbDir, 'migrations', e.name, 'migration.sql'), 'utf8') }))
const files = {}
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) { if (!['node_modules', 'dist', '.next'].includes(e.name)) walk(p) }
    else if (p.endsWith('.ts') && !/\.test\.|\.d\.ts$/.test(p)) files[p.slice(panel.length + 1)] = readFileSync(p, 'utf8')
  }
}
for (const d of ['apps/server/src', 'apps/ingress-api/src']) walk(join(panel, d))
const result = analyze({ ts, schemaText, migrations, files })
const format = flag('format') ?? 'md'
const out = format === 'json' ? JSON.stringify({ counts: countsByKey(result.findings) }, null, 2)
  : format === 'text' ? result.findings.map((f) => `${f.rule} ${f.severity} ${f.where} ${f.message}`).join('\n')
  : renderMarkdown(result, Object.keys(files).length, ts.version)
if (flag('write')) writeFileSync(resolve(flag('write')), `${out}\n`)
else console.log(out)
const check = flag('check')
if (check) {
  const base = JSON.parse(readFileSync(resolve(check), 'utf8')).counts
  const now = countsByKey(result.findings)
  const worse = Object.entries(now).filter(([k, n]) => n > (base[k] ?? 0))
  if (worse.length) { console.error(`\nmore findings than the baseline allows:\n${worse.map(([k, n]) => `${k}: ${n} (baseline ${base[k] ?? 0})`).join('\n')}`); process.exit(1) }
}
