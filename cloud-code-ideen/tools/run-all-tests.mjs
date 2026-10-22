#!/usr/bin/env node
// Runs every experiment's tests and prints one summary table. Exit code 1 if anything failed.
// Usage: node tools/run-all-tests.mjs [--only=idea_001] [--mutations]
// The mutation harnesses (test/mutations*.test.*, minutes to an hour each, heavy on four cores) are left out unless --mutations is given;
// their results are recorded in each idea's README.
// Each idea directory may contain test/*.test.ts and test/*.test.mjs; they run with node's test
// runner (Node >= 22.18 strips TypeScript types itself).
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7)
const withMutations = process.argv.includes('--mutations')
const ideas = readdirSync(join(root, 'ideas'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && (!only || d.name.startsWith(only)))
  .map((d) => d.name)
  .sort()

const rows = []
for (const idea of ideas) {
  const dir = join(root, 'ideas', idea)
  if (!existsSync(join(dir, 'test'))) continue
  const started = Date.now()
  const files = readdirSync(join(dir, 'test')).filter((f) => /\.test\.(ts|mjs)$/.test(f) && (withMutations || !/^mutations/.test(f))).sort().map((f) => `test/${f}`)
  if (!files.length) continue
  const run = spawnSync(process.execPath, ['--no-warnings', '--test', ...files], { cwd: dir, encoding: 'utf8' })
  const out = `${run.stdout}\n${run.stderr}`
  const grab = (label) => Number(new RegExp(`^# ${label} (\\d+)`, 'm').exec(out)?.[1] ?? 0)
  rows.push({ idea, pass: grab('pass'), fail: grab('fail'), skipped: grab('skipped'), seconds: ((Date.now() - started) / 1000).toFixed(1), status: run.status })
  if (run.status !== 0) process.stderr.write(`\n--- ${idea} output ---\n${out.split('\n').filter((l) => /not ok|error:|Error/.test(l)).slice(0, 12).join('\n')}\n`)
}

const pad = (v, n) => String(v).padEnd(n)
console.log(`${pad('idea', 34)}${pad('pass', 6)}${pad('fail', 6)}${pad('skip', 6)}seconds`)
for (const r of rows) console.log(`${pad(r.idea, 34)}${pad(r.pass, 6)}${pad(r.fail, 6)}${pad(r.skipped, 6)}${r.seconds}`)
const total = rows.reduce((t, r) => ({ pass: t.pass + r.pass, fail: t.fail + r.fail, skipped: t.skipped + r.skipped }), { pass: 0, fail: 0, skipped: 0 })
console.log(`${pad('TOTAL', 34)}${pad(total.pass, 6)}${pad(total.fail, 6)}${pad(total.skipped, 6)}`)
mkdirSync(join(root, 'reports'), { recursive: true })
writeFileSync(join(root, 'reports', 'last-test-run.json'), JSON.stringify({ at: new Date().toISOString(), rows, total }, null, 2))
process.exit(rows.some((r) => r.status !== 0) ? 1 : 0)
