// Applies each change of mutation-list.mjs to a COPY of apps/ingress-api/src and runs the tests that cover that file against it.
// A change is "caught" when at least one test fails. Nothing in Panel/ is touched.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MUTATIONS } from './mutation-list.mjs'
import { repoPath } from '../../../tools/load-panel-module.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const TESTS = {
  'session-token.ts': ['session-token.test.mjs', 'persistence.test.mjs'],
  'socket-ownership.ts': ['socket-ownership.test.mjs'],
  'redis-rate-limit.ts': ['rate-limit.test.mjs'],
  'globe-store.ts': ['globe-store.test.mjs'],
  'control-plane-crypto.ts': ['exchange.test.mjs'],
  'hub.ts': ['downstream.test.mjs'],
}

// A child `node --test` that inherits NODE_TEST_CONTEXT believes it runs inside the parent's test run and executes nothing (exit 0).
const childEnvironment = () => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; return env }

export function applyMutation(source, [, name, find, replace]) {
  const count = source.split(find).length - 1
  if (count !== 1) throw new Error(`mutation "${name}": the text occurs ${count} times, expected 1`)
  return source.replace(find, () => replace)
}

export function runMutations({ only } = {}) {
  const copy = mkdtempSync(join(tmpdir(), 'wails-redis-mut-'))
  const src = join(copy, 'src')
  const hub = join(copy, 'hub.ts')
  cpSync(repoPath('Panel/apps/server/src/realtime/hub.ts'), hub)
  cpSync(repoPath('Panel/apps/ingress-api/src'), src, { recursive: true, filter: (p) => !/\.test\.ts$/.test(p) })
  const survivors = []
  const results = []
  const runTests = (file) => spawnSync('node', ['--no-warnings', '--test', ...TESTS[file].map((t) => join(here, t))], {
    env: { ...childEnvironment(), INGRESS_SRC: src, HUB_SRC: hub }, encoding: 'utf8', timeout: 300_000,
  })
  try {
    // Control: the unchanged copy must pass, or "a test failed" would only mean "the copy does not load".
    for (const file of Object.keys(TESTS)) {
      const control = runTests(file)
      if (control.status !== 0) throw new Error(`control run of the unchanged copy failed for ${file}:\n${control.stdout.slice(-1500)}${control.stderr.slice(-500)}`)
      if (!/# pass [1-9]/.test(control.stdout)) throw new Error(`control run for ${file} executed no passing test:\n${control.stdout.slice(-800)}`)
    }
    for (const mutation of MUTATIONS) {
      const [file, name] = mutation
      if (only && !only.has(`${file}|${name}`)) continue
      const path = file === 'hub.ts' ? hub : join(src, file)
      const original = readFileSync(path, 'utf8')
      writeFileSync(path, applyMutation(original, mutation))
      const run = runTests(file)
      writeFileSync(path, original)
      const caught = run.status !== 0
      results.push({ file, name, caught })
      if (!caught) survivors.push(`${file}|${name}`)
    }
  } finally { rmSync(copy, { recursive: true, force: true }) }
  return { survivors, results }
}
