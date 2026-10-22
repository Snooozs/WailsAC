#!/usr/bin/env node
// Usage: node cli.mjs <server.cfg> [--json] [--no-exec]
// Reads the file (and `exec`'d files next to it unless --no-exec) and prints findings.
// Exit code: 0 no errors, 1 at least one error, 2 usage/IO problem.
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve, isAbsolute } from 'node:path'
import { diagnose } from './src/index.ts'

const args = process.argv.slice(2)
const flags = new Set(args.filter((a) => a.startsWith('--')))
const file = args.find((a) => !a.startsWith('--'))
if (!file) {
  console.error('usage: node cli.mjs <server.cfg> [--json] [--no-exec]')
  process.exit(2)
}
let text
try {
  text = readFileSync(file, 'utf8')
} catch (error) {
  console.error(`cannot read ${file}: ${error.message}`)
  process.exit(2)
}
const base = dirname(resolve(file))
const resolveExec = flags.has('--no-exec')
  ? undefined
  : (target) => {
      const path = isAbsolute(target) ? target : resolve(base, target)
      return existsSync(path) ? readFileSync(path, 'utf8') : undefined
    }
const report = diagnose(text, { file, resolveExec })

if (flags.has('--json')) {
  console.log(JSON.stringify(report, null, 2))
} else {
  const mark = { error: 'ERROR  ', warning: 'WARNING', info: 'INFO   ' }
  for (const f of report.findings) {
    console.log(`${mark[f.severity]} ${f.id}  ${f.title}${f.where ? `  (${f.where})` : ''}`)
    console.log(`        ${f.detail}`)
    if (f.fix) console.log(`        fix: ${f.fix}`)
  }
  if (report.suggestedBlock) console.log(`\nSuggested block (above the first "ensure Wails"):\n${report.suggestedBlock.replace(/^(?=.)/gm, '  ')}`)
  console.log(`\n${report.likelyReady ? 'No blocking problem found.' : `${report.summary.errors} blocking problem(s).`} (${report.summary.warnings} warning, ${report.summary.infos} info)`)
}
process.exit(report.likelyReady ? 0 : 1)
