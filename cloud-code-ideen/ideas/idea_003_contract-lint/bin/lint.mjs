#!/usr/bin/env node
// Usage: node bin/lint.mjs [repoRoot] [--json] [--rules=C01,C02]
// Exit code: 0 no violation and nothing blind, 1 violation(s), 3 blind rule (extractor stale), 2 usage.
import { resolve } from 'node:path'
import { fsSources } from '../src/sources.ts'
import { runRules, summarize } from '../src/rules.ts'

const args = process.argv.slice(2)
const flags = args.filter((a) => a.startsWith('--'))
const root = resolve(args.find((a) => !a.startsWith('--')) ?? new URL('../../../..', import.meta.url).pathname)
const only = flags.find((f) => f.startsWith('--rules='))?.slice(8).split(',')
const results = runRules(fsSources(root), only)
const summary = summarize(results)

if (flags.includes('--json')) {
  console.log(JSON.stringify({ root, summary, results }, null, 2))
} else {
  for (const result of results) {
    const worst = result.findings.some((f) => f.severity === 'violation') ? 'FAIL' : result.findings.some((f) => f.severity === 'blind') ? 'BLIND' : 'ok  '
    console.log(`${worst}  ${result.id}  ${result.title}`)
    for (const finding of result.findings) {
      const tag = { violation: 'VIOLATION', 'known-exception': 'known', blind: 'BLIND', note: 'note' }[finding.severity]
      console.log(`        [${tag}] ${finding.message}`)
      for (const e of finding.evidence) console.log(`                 - ${e.file}: ${e.detail}`)
    }
  }
  console.log(`\n${summary.violations} violation(s), ${summary.blind} blind, ${summary.knownExceptions} known exception(s), ${summary.notes} note(s)`)
}
process.exit(summary.violations > 0 ? 1 : summary.blind > 0 ? 3 : 0)
