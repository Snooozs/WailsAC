// Copies src/ and test/gates.test.mjs to a sibling directory of the same depth (so the relative workspace path inside gates.mjs still
// resolves), applies one change to the copy and runs the tests there. Nothing in this idea's own files changes.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MUTATIONS } from './mutation-list.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const ideaDir = dirname(here)
const copy = join(dirname(ideaDir), 'idea_023_ci-gates-mutcopy')

const childEnvironment = () => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; return env }
const runTests = () => spawnSync(process.execPath, ['--no-warnings', '--test', join(copy, 'test/gates.test.mjs')], { env: childEnvironment(), encoding: 'utf8', timeout: 300_000 })

export function applyMutation(source, [name, find, replace]) {
  const count = source.split(find).length - 1
  if (count !== 1) throw new Error(`mutation "${name}": the text occurs ${count} times, expected 1`)
  return source.replace(find, () => replace)
}

export function runMutations() {
  rmSync(copy, { recursive: true, force: true })
  mkdirSync(join(copy, 'test'), { recursive: true })
  cpSync(join(ideaDir, 'src'), join(copy, 'src'), { recursive: true })
  cpSync(join(here, 'gates.test.mjs'), join(copy, 'test/gates.test.mjs'))
  const file = join(copy, 'src/gates.mjs')
  const original = readFileSync(file, 'utf8')
  const survivors = []
  try {
    const control = runTests()
    if (control.status !== 0 || !/# pass [1-9]/.test(control.stdout)) throw new Error(`control run of the unchanged copy failed:\n${control.stdout.slice(-1500)}`)
    for (const mutation of MUTATIONS) {
      writeFileSync(file, applyMutation(original, mutation))
      if (runTests().status === 0) survivors.push(mutation[0])
    }
  } finally { rmSync(copy, { recursive: true, force: true }) }
  return survivors
}
