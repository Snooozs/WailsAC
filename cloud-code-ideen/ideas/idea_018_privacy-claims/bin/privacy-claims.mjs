#!/usr/bin/env node
// Holds the privacy policy against the code. Usage: privacy-claims.mjs [--root <repository>] [--format text|md|json] [--out <file>]
// Exit codes: 0 the ledger still matches the policy and the code, 1 something needs a person (a sentence or column changed,
// a check answers differently), 2 usage or a repository that cannot be read.
import { existsSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const src = (name) => import(new URL(`../src/${name}.ts`, import.meta.url).href)
const opts = { root: resolve(here, '../../../..'), format: 'text', out: null }
const usage = () => { console.error('usage: privacy-claims.mjs [--root <repository>] [--format text|md|json] [--out <file>]'); process.exit(2) }
const args = process.argv.slice(2)
for (let i = 0; i < args.length; i++) {
  const next = () => { const v = args[++i]; if (v === undefined || v.startsWith('--')) usage(); return v }
  if (args[i] === '--root') opts.root = resolve(next())
  else if (args[i] === '--format') opts.format = next()
  else if (args[i] === '--out') opts.out = resolve(next())
  else usage()
}
if (!['text', 'md', 'json'].includes(opts.format)) usage()
const policyPath = `${opts.root}/Panel/apps/web/lib/privacy-content.ts`
if (!existsSync(policyPath)) { console.error(`no privacy policy at ${policyPath}`); process.exit(2) }

const { importPanelModule } = await import(new URL('../../../tools/load-panel-module.mjs', import.meta.url).href)
const { PRIVACY_SECTIONS } = await importPanelModule(policyPath)
const { itemsOf } = await src('privacy')
const { fsRepo } = await src('repo')
const { audit } = await src('audit')
const { formatJson, formatMarkdown, formatText } = await src('report')
const items = itemsOf(PRIVACY_SECTIONS)
const result = audit({ repo: fsRepo(opts.root), items })
const text = opts.format === 'md' ? formatMarkdown(result, items) : opts.format === 'json' ? formatJson(result) : formatText(result)
if (opts.out) writeFileSync(opts.out, `${text}\n`)
else console.log(text)
process.exit(result.problems.length ? 1 : 0)
