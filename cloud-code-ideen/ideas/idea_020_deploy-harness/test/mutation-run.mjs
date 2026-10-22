import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const scriptPath = new URL('../../../../dist/Panel/deploy-remote.sh', import.meta.url).pathname

function run(scriptFile, files) {
  return new Promise((resolve) => {
    const env = { ...process.env, DEPLOY_SCRIPT: scriptFile }
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--no-warnings', '--test', ...files], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
}

export async function runMutations(list, files, label, parallel = 4) {
  const root = mkdtempSync(join(tmpdir(), 'deploy-harness-mutation-'))
  try {
    const original = readFileSync(scriptPath, 'utf8')
    const prepared = list.map(([name, find, replace], i) => {
      const occurrences = original.split(find).length - 1
      assert.equal(occurrences, 1, `mutation "${name}": pattern must occur exactly once in deploy-remote.sh, found ${occurrences}`)
      assert.notEqual(find, replace, `mutation "${name}" changes nothing`)
      const file = join(root, `m${i}.sh`)
      writeFileSync(file, original.replace(find, () => replace))
      return { name, file }
    })
    const control = await run(scriptPath, files)
    assert.equal(control.code, 0, `the unmutated script must pass before mutations mean anything:\n${control.out.slice(-1500)}`)
    const survivors = []
    for (let start = 0; start < prepared.length; start += parallel) {
      const results = await Promise.all(prepared.slice(start, start + parallel).map(async ({ name, file }) => ({ name, ...(await run(file, files)) })))
      for (const r of results) if (r.code === 0) survivors.push(r.name)
    }
    assert.deepEqual(survivors, [], `${label}: mutations that no test noticed: ${survivors.join('; ')}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
