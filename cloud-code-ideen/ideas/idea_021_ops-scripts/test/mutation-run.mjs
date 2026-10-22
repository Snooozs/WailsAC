import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const scriptsDir = new URL('../../../../Panel/scripts/', import.meta.url).pathname
const testFor = { 'prune-releases.sh': 'releases', 'prune-docker-images.sh': 'images', 'drive-backup.sh': 'backup', 'uptime-check.sh': 'uptime' }

function run(scriptDir, file) {
  return new Promise((resolve) => {
    const env = { ...process.env, OPS_SCRIPT_DIR: scriptDir }
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--no-warnings', '--test', new URL(`./${file}.test.mjs`, import.meta.url).pathname], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
}

export async function runMutations(all, label, parallel = 4) {
  const only = process.env.MUTATION_ONLY ? new Set(process.env.MUTATION_ONLY.split(';')) : null
  const list = only ? all.filter(([script, name]) => only.has(`${script}|${name}`)) : all
  const root = mkdtempSync(join(tmpdir(), 'ops-scripts-mutation-'))
  try {
    const prepared = list.map(([script, name, find, replace], i) => {
      const text = readFileSync(join(scriptsDir, script), 'utf8')
      const occurrences = text.split(find).length - 1
      assert.equal(occurrences, 1, `mutation "${name}": pattern must occur exactly once in ${script}, found ${occurrences}`)
      assert.notEqual(find, replace, `mutation "${name}" changes nothing`)
      assert.ok(testFor[script], `no test file for ${script}`)
      const dir = join(root, `m${i}`)
      cpSync(scriptsDir, dir, { recursive: true })
      writeFileSync(join(dir, script), text.replace(find, () => replace))
      return { name: `${script}|${name}`, dir, file: testFor[script] }
    })
    for (const file of new Set(Object.values(testFor))) {
      const control = await run(scriptsDir, file)
      assert.equal(control.code, 0, `the unmutated scripts must pass ${file} before mutations mean anything:\n${control.out.slice(-1500)}`)
    }
    const survivors = []
    for (let start = 0; start < prepared.length; start += parallel) {
      const results = await Promise.all(prepared.slice(start, start + parallel).map(async ({ name, dir, file }) => ({ name, ...(await run(dir, file)) })))
      for (const r of results) if (r.code === 0) survivors.push(r.name)
    }
    assert.deepEqual(survivors, [], `${label}: mutations that no test noticed: ${survivors.join('; ')}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
