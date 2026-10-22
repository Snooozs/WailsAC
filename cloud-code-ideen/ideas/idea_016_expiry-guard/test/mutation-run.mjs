import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ideaDir = new URL('../', import.meta.url).pathname

function run(srcDir, files) {
  return new Promise((resolve) => {
    const env = { ...process.env, EXPIRY_SRC: srcDir }
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--no-warnings', '--test', ...files], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
}

/** Each mutation gets its own copy of src/ and proposal/ side by side (the proposal imports ../src/). */
export async function runMutations(list, files, label) {
  const root = mkdtempSync(join(tmpdir(), 'expiry-mutation-'))
  try {
    const layout = (name) => { const dir = join(root, name); mkdirSync(dir); cpSync(join(ideaDir, 'src'), join(dir, 'src'), { recursive: true }); cpSync(join(ideaDir, 'proposal'), join(dir, 'proposal'), { recursive: true }); return dir }
    const prepared = list.map(([file, name, find, replace], i) => {
      const path = join(ideaDir, `${file}.ts`)
      const text = readFileSync(path, 'utf8')
      const occurrences = text.split(find).length - 1
      assert.equal(occurrences, 1, `mutation "${name}": pattern must occur exactly once in ${file}.ts, found ${occurrences}`)
      assert.notEqual(find, replace, `mutation "${name}" changes nothing`)
      const dir = layout(`m${i}`)
      writeFileSync(join(dir, `${file}.ts`), text.replace(find, () => replace))
      return { name, dir }
    })
    const controlDir = layout('control')
    const control = await run(join(controlDir, 'src'), files)
    assert.equal(control.code, 0, `the unmutated source must pass before mutations mean anything:\n${control.out.slice(-1500)}`)
    const survivors = []
    for (let start = 0; start < prepared.length; start += 4) {
      const batch = prepared.slice(start, start + 4)
      const results = await Promise.all(batch.map(async ({ name, dir }) => ({ name, ...(await run(join(dir, 'src'), files)) })))
      for (const r of results) if (r.code === 0) survivors.push(r.name)
    }
    assert.deepEqual(survivors, [], `${label}: mutations that no test noticed: ${survivors.join('; ')}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
