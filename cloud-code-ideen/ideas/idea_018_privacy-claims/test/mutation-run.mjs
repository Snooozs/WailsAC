import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const srcDir = new URL('../src/', import.meta.url).pathname

function run(dir, files) {
  return new Promise((resolve) => {
    const env = { ...process.env, PRIVACY_SRC: dir }
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--no-warnings', '--test', ...files], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
}

export async function runMutations(list, files, label, parallel = 4) {
  const root = mkdtempSync(join(tmpdir(), 'privacy-claims-mutation-'))
  try {
    const prepared = list.map(([file, name, find, replace], i) => {
      const text = readFileSync(join(srcDir, `${file}.ts`), 'utf8')
      const occurrences = text.split(find).length - 1
      assert.equal(occurrences, 1, `mutation "${name}": pattern must occur exactly once in ${file}.ts, found ${occurrences}`)
      assert.notEqual(find, replace, `mutation "${name}" changes nothing`)
      const dir = join(root, `m${i}`)
      cpSync(srcDir, dir, { recursive: true })
      writeFileSync(join(dir, `${file}.ts`), text.replace(find, () => replace))
      return { name, dir }
    })
    const control = await run(srcDir.replace(/\/$/, ''), files)
    assert.equal(control.code, 0, `the unmutated source must pass before mutations mean anything:\n${control.out.slice(-1500)}`)
    const survivors = []
    for (let start = 0; start < prepared.length; start += parallel) {
      const results = await Promise.all(prepared.slice(start, start + parallel).map(async ({ name, dir }) => ({ name, ...(await run(dir, files)) })))
      for (const r of results) if (r.code === 0) survivors.push(r.name)
    }
    assert.deepEqual(survivors, [], `${label}: mutations that no test noticed: ${survivors.join('; ')}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
