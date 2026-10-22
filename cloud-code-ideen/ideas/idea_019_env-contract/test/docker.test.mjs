// An independent reader of the compose file: Docker's own `docker compose config`, which needs no daemon. It is given
// made-up values (SYN_<NAME>) for every variable the file substitutes, never the host's .env.production; it runs with an
// empty environment so that no variable of this machine can be substituted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PATHS, REPO_ROOT, fsRepo, readInput, realRepoAvailable } from './load.mjs'

const hasCompose = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8', timeout: 20000 }).status === 0
const skip = (!realRepoAvailable && 'the Panel sources are not next to this workspace') || (!hasCompose && '`docker compose` is not installed')
const SYNTHETIC_KEY = 'STEAM_API_KEY'

function resolve(names) {
  const dir = mkdtempSync(join(tmpdir(), 'env-contract-docker-'))
  try {
    const envFile = join(dir, 'synthetic.env')
    writeFileSync(envFile, `${[...names, SYNTHETIC_KEY].map((n) => `${n}=SYN_${n}`).join('\n')}\n`)
    const r = spawnSync('docker', ['compose', '-f', PATHS.compose.replace('Panel/', ''), '--env-file', envFile, 'config', '--format', 'json'], { cwd: `${REPO_ROOT}/Panel`, encoding: 'utf8', timeout: 60000, env: { PATH: process.env.PATH, HOME: dir } })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

const substituted = (text) => text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::?-[^}]*|:?\?[^}]*)?\}/g, (_, name) => `SYN_${name}`)

test('docker compose and the reader agree on every service: environment keys and values, build arguments', { skip }, () => {
  const { input } = readInput(fsRepo(REPO_ROOT))
  const names = new Set(Object.values(input.compose.services).flatMap((s) => s.references.map((r) => r.name)))
  const config = resolve(names)
  assert.deepEqual(Object.keys(config.services).sort(), Object.keys(input.compose.services).sort())
  let values = 0
  for (const [name, service] of Object.entries(input.compose.services)) {
    const resolved = config.services[name]
    assert.deepEqual(Object.keys(resolved.environment ?? {}).sort(), Object.keys(service.environment).sort(), `${name}: environment keys`)
    assert.deepEqual(Object.keys(resolved.build?.args ?? {}).sort(), Object.keys(service.buildArgs).sort(), `${name}: build argument keys`)
    for (const [key, value] of Object.entries(service.environment)) { values++; assert.equal(String(resolved.environment[key]), substituted(value), `${name} ${key}`) }
    for (const [key, value] of Object.entries(service.buildArgs)) { values++; assert.equal(String(resolved.build.args[key]), substituted(value), `${name} build arg ${key}`) }
  }
  assert.ok(values > 40, `${values} values compared`)
})

test('F-037 as Docker resolves it: with STEAM_API_KEY set for the substitution, no container receives it', { skip }, () => {
  const { input } = readInput(fsRepo(REPO_ROOT))
  const config = resolve(new Set(Object.values(input.compose.services).flatMap((s) => s.references.map((r) => r.name))))
  const ingress = config.services['ingress-api']
  assert.ok(!(SYNTHETIC_KEY in (ingress.environment ?? {})))
  for (const [name, service] of Object.entries(config.services)) {
    const carried = Object.entries(service.environment ?? {}).filter(([, value]) => String(value).includes(`SYN_${SYNTHETIC_KEY}`))
    assert.deepEqual(carried, [], `${name} carries the key`)
  }
  assert.equal(ingress.env_file, undefined, 'and there is no env_file that could bring it')
})
