#!/usr/bin/env node
// Runs every CLI gate of the experiments against the repository as checked out. Exit 1 when any gate fails.
//   ci-gates.mjs [--only=id,id] [--list] [--json]
import { GATES, exitCodeOf, renderTable, runGates } from '../src/gates.mjs'

const args = process.argv.slice(2)
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
if (args.includes('--list')) { for (const g of GATES) console.log(`${g.id.padEnd(16)} ${g.title}${g.needs ? `  [needs ${g.needs}]` : ''}`); process.exit(0) }
const only = flag('only')?.split(',')
if (only && only.some((id) => !GATES.some((g) => g.id === id))) { console.error(`unknown gate in --only (known: ${GATES.map((g) => g.id).join(', ')})`); process.exit(2) }
const results = runGates({ only })
console.log(args.includes('--json') ? JSON.stringify(results, null, 2) : renderTable(results))
process.exit(exitCodeOf(results))
