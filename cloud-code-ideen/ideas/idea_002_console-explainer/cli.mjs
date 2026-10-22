#!/usr/bin/env node
// Usage: node cli.mjs <logfile|-> [--json] [--redact] [--keep-server-ip]
//   explain (default): print what each recognised Wails message means and what to do.
//   --redact:          print the text with private data replaced, for pasting into a ticket.
// Reads stdin when the file is "-". Exit code 0 always when the input could be read.
import { readFileSync } from 'node:fs'
import { explainLog } from './src/explain.ts'
import { redact } from './src/redact.ts'

const args = process.argv.slice(2)
const flags = new Set(args.filter((a) => a.startsWith('--')))
const file = args.find((a) => !a.startsWith('--'))
if (!file) {
  console.error('usage: node cli.mjs <logfile|-> [--json] [--redact] [--keep-server-ip]')
  process.exit(2)
}
let text
try {
  text = readFileSync(file === '-' ? 0 : file, 'utf8')
} catch (error) {
  console.error(`cannot read ${file}: ${error.message}`)
  process.exit(2)
}

if (flags.has('--redact')) {
  const result = redact(text, { keepServerIp: flags.has('--keep-server-ip') })
  process.stdout.write(result.text.endsWith('\n') ? result.text : `${result.text}\n`)
  const replaced = Object.values(result.counts).reduce((a, b) => a + b, 0)
  console.error(`(${replaced} value(s) replaced; the mapping is not printed. Do not share the original.)`)
  process.exit(0)
}

const report = explainLog(text)
if (flags.has('--json')) {
  console.log(JSON.stringify(report, null, 2))
  process.exit(0)
}
const mark = { error: 'ERROR  ', warning: 'WARNING', info: 'INFO   ', ok: 'OK     ' }
for (const group of report.groups) {
  const times = group.count > 1 ? ` (x${group.count})` : ''
  console.log(`${mark[group.entry.severity]} ${group.entry.id}  ${group.entry.title}${times}`)
  console.log(`        ${group.entry.cause}`)
  for (const [name, value] of Object.entries(group.captures)) console.log(`        ${name}: ${value}`)
  for (const detail of group.details) console.log(`        line: ${detail}`)
  group.entry.steps.forEach((step, i) => console.log(`        ${i + 1}. ${step}`))
  console.log('')
}
if (report.unrecognizedWails.length) {
  console.log(`${report.unrecognizedWails.length} Wails line(s) are not in the catalogue:`)
  for (const line of report.unrecognizedWails) console.log(`  - ${line}`)
}
console.log(`${report.stats.recognizedLines}/${report.stats.lines} line(s) recognised.`)
