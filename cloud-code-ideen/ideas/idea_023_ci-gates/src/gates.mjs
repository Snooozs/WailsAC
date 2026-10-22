// One runner for the CLI gates of the other experiments, each invoked against the repository as checked out with its own baseline.
// A gate has a command and a verdict function: pass, known (a failure that is written down and expected: F-001 in the contract lint),
// fail, or skip (a tool it needs is missing). The runner exits 1 on any fail. Nothing here modifies the repository.
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const WORKSPACE = resolve(here, '../../..')
export const REPO = resolve(WORKSPACE, '..')

const idea = (name) => join(WORKSPACE, 'ideas', name)
const lastLine = (out) => out.trim().split('\n').filter(Boolean).pop() ?? ''
const byStatus = (passNote) => ({ status, out }) => (status === 0
  ? { verdict: 'pass', note: typeof passNote === 'function' ? passNote(out) : passNote }
  : { verdict: 'fail', note: `exit ${status}: ${lastLine(out)}` })

// contract-lint: the two violations are F-001 (license_watermark can never be delivered, patch 0001). Anything else is a new failure,
// and fewer or none means the patch landed and the expectation can go.
export function contractLintVerdict({ status, out }) {
  if (status === 0) return { verdict: 'pass', note: 'no violation (F-001 fixed? then drop the exception here)' }
  const summary = /(\d+) violation\(s\), (\d+) blind/.exec(out)
  if (status !== 1 || !summary) return { verdict: 'fail', note: `exit ${status}: ${lastLine(out)}` }
  const violations = out.split('\n').filter((l) => l.includes('[VIOLATION]'))
  const known = violations.length === 2 && violations.every((l) => l.includes('"license_watermark"'))
  if (Number(summary[2]) > 0) return { verdict: 'fail', note: `${summary[2]} blind rule(s): the linter could not read something` }
  return known
    ? { verdict: 'known', note: 'the 2 violations of F-001 (license_watermark), as written down' }
    : { verdict: 'fail', note: `${summary[1]} violation(s), not only the known F-001 pair` }
}

export const GATES = [
  { id: 'contract-lint', title: 'cross-file contracts (idea 003)', run: () => [join(idea('idea_003_contract-lint'), 'bin/lint.mjs'), REPO], verdict: contractLintVerdict },
  { id: 'route-matrix', title: 'route guard matrix against its baseline (007)', run: () => [join(idea('idea_007_route-matrix'), 'bin/matrix.mjs'), '--format=json', `--check=${join(idea('idea_007_route-matrix'), 'route-matrix.json')}`], verdict: byStatus('the matrix equals its baseline, no violation, nothing blind') },
  { id: 'panel-scan', title: 'panel scanner against its baseline (008)', run: () => [join(idea('idea_008_panel-scanner'), 'bin/scan.mjs'), '--format=text', `--check=${join(idea('idea_008_panel-scanner'), 'scan-baseline.json')}`], verdict: byStatus('no rule and file has more findings than its baseline allows') },
  { id: 'index-coverage', title: 'index coverage against its baseline (014)', run: () => [join(idea('idea_014_index-coverage'), 'bin/coverage.mjs'), '--format=json', `--check=${join(idea('idea_014_index-coverage'), 'index-baseline.json')}`], verdict: byStatus('no rule has more findings than its baseline allows') },
  { id: 'migration-lint', title: 'migration safety, failing findings only (015)', run: () => [join(idea('idea_015_migration-safety'), 'bin/migration-lint.mjs'), '--fail-on', 'error'], verdict: byStatus(lastLine) },
  { id: 'schema-drift', title: 'schema.prisma vs the migrations on PostgreSQL (017)', needs: 'postgres', run: () => [join(idea('idea_017_schema-drift'), 'bin/schema-drift.mjs'), '--baseline', join(idea('idea_017_schema-drift'), 'schema-drift-baseline.json')], verdict: byStatus((out) => out.trim().split('\n').filter(Boolean).slice(-1)[0] ?? 'no new difference') },
  { id: 'privacy-claims', title: 'privacy text against the code (018)', run: () => [join(idea('idea_018_privacy-claims'), 'bin/privacy-claims.mjs'), '--format', 'text'], verdict: byStatus('no unreadable claim or stale check (the gaps listed are the known F-032..F-036)') },
  { id: 'env-contract', title: 'environment contract against its baseline (019)', run: () => [join(idea('idea_019_env-contract'), 'bin/env-contract.mjs'), '--baseline', join(idea('idea_019_env-contract'), 'env-baseline.json')], verdict: byStatus(lastLine) },
  { id: 'redis-ledger', title: 'Redis write ledger is current and every write ends (022)', run: () => ['--test', join(idea('idea_022_redis-oracle'), 'test/ledger.test.mjs')], verdict: byStatus('REDIS-LEDGER.md is current and every Redis write in the Panel ends by itself') },
]

export function postgresAvailable() {
  const result = spawnSync(process.execPath, ['--no-warnings', '-e', `import(${JSON.stringify(join(WORKSPACE, 'tools/tmp-postgres.mjs'))}).then((m) => process.exit(m.postgresAvailable() ? 0 : 1))`])
  return result.status === 0
}

// `spawn` and `available` can be replaced (the tests do); by default every gate is a node child process.
export function runGates({ only, spawn = defaultSpawn, available = { postgres: postgresAvailable } } = {}) {
  const results = []
  for (const gate of GATES) {
    if (only && !only.includes(gate.id)) continue
    if (gate.needs && !available[gate.needs]()) { results.push({ id: gate.id, title: gate.title, verdict: 'skip', note: `needs ${gate.needs}, not found`, seconds: 0 }); continue }
    const started = Date.now()
    const { status, out } = spawn(gate.run())
    results.push({ id: gate.id, title: gate.title, ...gate.verdict({ status, out }), seconds: (Date.now() - started) / 1000 })
  }
  return results
}

export function defaultSpawn(args) {
  const child = spawnSync(process.execPath, ['--no-warnings', ...args], { encoding: 'utf8', timeout: 600_000, maxBuffer: 64 * 1024 * 1024 })
  return { status: child.status ?? 2, out: `${child.stdout ?? ''}${child.stderr ?? ''}` }
}

export const exitCodeOf = (results) => (results.some((r) => r.verdict === 'fail') || results.length === 0 ? 1 : 0)

export function renderTable(results) {
  const rows = results.map((r) => [r.verdict.toUpperCase(), r.id, `${r.seconds.toFixed(1)}s`, r.note.slice(0, 110)])
  const widths = [0, 1, 2].map((i) => Math.max(...rows.map((row) => row[i].length)))
  const lines = rows.map((row) => `${row[0].padEnd(widths[0])}  ${row[1].padEnd(widths[1])}  ${row[2].padStart(widths[2])}  ${row[3]}`)
  const count = (v) => results.filter((r) => r.verdict === v).length
  lines.push('', `${count('pass')} pass, ${count('known')} known, ${count('skip')} skipped, ${count('fail')} FAIL`)
  return lines.join('\n')
}
