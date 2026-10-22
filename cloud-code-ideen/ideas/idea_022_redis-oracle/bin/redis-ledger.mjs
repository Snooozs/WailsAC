#!/usr/bin/env node
// Prints the Redis write ledger of the Panel as checked out; with --write it updates REDIS-LEDGER.md next to this idea.
import { writeFileSync } from 'node:fs'
import { buildLedger, renderLedger } from '../src/ledger.mjs'
import { repoPath } from '../../../tools/load-panel-module.mjs'

const text = renderLedger(buildLedger(repoPath('')))
if (process.argv.includes('--write')) writeFileSync(new URL('../REDIS-LEDGER.md', import.meta.url), text)
else process.stdout.write(text)
