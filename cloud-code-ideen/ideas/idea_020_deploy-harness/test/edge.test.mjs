import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSandbox, patchedScript, SCRIPT_PATH } from '../src/sandbox.mjs'
import { deploy } from './helpers.mjs'

const refused = (result, message) => { assert.equal(result.code, 1); assert.match(result.stderr, message) }

// ---- preconditions: nothing may happen to the host before they hold ---------------------------------------------------

test('a tarball outside the upload directory is refused before anything else', async () => {
  await deploy({ env: { TARBALL: '/tmp/wails-panel-x.tar' } }, ({ result, log }) => { refused(result, /FAILED: TARBALL must live in /); assert.deepEqual(log, []) })
})

test('RELEASE and TARBALL are required', async () => {
  await deploy({ env: { RELEASE: '' } }, ({ result }) => { assert.equal(result.code, 1); assert.match(result.stderr, /RELEASE not set/) })
  await deploy({ env: { TARBALL: '' } }, ({ result }) => { assert.equal(result.code, 1); assert.match(result.stderr, /TARBALL not set/) })
})

test('a host without a releases directory is not the host: refused, nothing created', async () => {
  await deploy({ setup: (sb) => rmSync(join(sb.root, 'releases'), { recursive: true }) }, ({ result, log, sb }) => {
    refused(result, /releases does not exist - is this the right host\?/)
    assert.deepEqual(log, [])
    assert.ok(!existsSync(join(sb.root, 'backups', `${sb.release}.sql.gz`)))
  })
})

test('a missing shared data directory is refused rather than letting Compose create an empty database', async () => {
  await deploy({ setup: (sb) => rmSync(join(sb.root, 'shared'), { recursive: true }) }, ({ result, log }) => { refused(result, /shared data directory .* is missing - refusing to let Compose create a fresh one/); assert.deepEqual(log, []) })
})

test('a release name that already exists is refused and the existing one is untouched', async () => {
  await deploy({ setup: (sb) => { mkdirSync(join(sb.root, 'releases', sb.release), { recursive: true }); writeFileSync(join(sb.root, 'releases', sb.release, 'keep'), 'x') } }, ({ result, log, sb }) => {
    refused(result, /release .* already exists/)
    assert.deepEqual(log, [])
    assert.equal(readFileSync(join(sb.root, 'releases', sb.release, 'keep'), 'utf8'), 'x')
  })
})

test('without docker in the PATH the deploy stops with a message, before any change', async () => {
  const { mkdirSync: mk, symlinkSync, existsSync: ex } = await import('node:fs')
  const { execFileSync } = await import('node:child_process')
  await deploy({}, () => undefined)
  const sb = createSandbox()
  try {
    const tools = join(sb.dir, 'tools')
    mk(tools)
    for (const tool of ['bash', 'tr', 'tar', 'gzip', 'cp', 'ln', 'ls', 'tail', 'du', 'cut', 'date', 'mkdir', 'mv', 'rm', 'cat', 'grep', 'sort', 'seq', 'readlink', 'dirname', 'basename', 'xargs', 'curl', 'sleep']) {
      const found = ex(join(sb.bin, tool)) ? join(sb.bin, tool) : execFileSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim()
      if (found) symlinkSync(found, join(tools, tool))
    }
    const result = await sb.run({ env: { PATH: tools } })
    refused(result, /FAILED: docker not found/)
    assert.deepEqual(sb.log(), [])
    assert.ok(!ex(join(sb.root, 'releases', sb.release)))
  } finally { sb.cleanup() }
})

test('the env file is found through the running container, then through `current`, and refused if neither has one', async () => {
  await deploy({ env: { FAKE_PREV_PANEL: '' } }, ({ result }) => {
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /server container gave no usable working_dir, falling back to current -> .*\/releases\/previous\/Panel/)
  })
  await deploy({ env: { FAKE_PREV_PANEL: '/nonexistent/place' } }, ({ result }) => { assert.equal(result.code, 0); assert.match(result.stdout, /falling back to current/) })
  await deploy({ env: { FAKE_PREV_PANEL: '' }, sandbox: { currentLink: false } }, ({ result, log }) => {
    refused(result, /no \.env\.production in /)
    assert.ok(!log.some((l) => l.call.startsWith('docker compose')))
  })
})

test('the release that the running container was built from is the one that counts, not the one `current` points at', async () => {
  const sb = createSandbox()
  try {
    const running = join(sb.root, 'releases', 'running', 'Panel')
    mkdirSync(join(running, 'apps', 'web', 'public', 'map-tiles'), { recursive: true })
    writeFileSync(join(running, '.env.production'), 'POSTGRES_PASSWORD=from-running\nDATABASE_URL=x\nCONTROL_KEY=y\n')
    writeFileSync(join(running, 'apps', 'web', 'public', 'map-tiles', 'only-here.png'), 'tile')
    const result = await sb.run({ env: { FAKE_PREV_PANEL: running } })
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, new RegExp(`previous release: ${running.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    const panel = join(sb.root, 'releases', sb.release, 'Panel')
    assert.match(readFileSync(join(panel, '.env.production'), 'utf8'), /from-running/)
    assert.ok(existsSync(join(panel, 'apps', 'web', 'public', 'map-tiles', 'only-here.png')))
    assert.ok(result.stdout.includes('To go back') === false)
  } finally { sb.cleanup() }
})

test('a previous release without an env file is refused even when ENV_SOURCE has one; ENV_SOURCE is checked too, by name', async () => {
  const sb = createSandbox()
  try {
    rmSync(join(sb.previous, 'Panel', '.env.production'))
    const other = join(sb.root, 'releases', 'older', 'Panel')
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, '.env.production'), 'POSTGRES_PASSWORD=x\nDATABASE_URL=y\n')
    const refusedResult = await sb.run({ envSource: other })
    refused(refusedResult, /FAILED: no \.env\.production in .*\/releases\/previous\/Panel/)
  } finally { sb.cleanup() }
  await deploy({ envSource: '/nonexistent' }, ({ result }) => refused(result, /FAILED: no \.env\.production in \/nonexistent/))
})

test('a status file left behind by a killed deploy is removed by the next one, also when that one ships no page', async () => {
  await deploy({ sandbox: { maintenancePage: false }, setup: (sb) => { mkdirSync(join(sb.root, 'maintenance'), { recursive: true }); writeFileSync(join(sb.root, 'maintenance', 'status.json'), '{"release":"killed"}') } }, ({ result, sb }) => {
    assert.equal(result.code, 0)
    assert.ok(!existsSync(join(sb.root, 'maintenance', 'status.json')))
  })
})

test('compose is run from the new release: its files are looked up relative to the directory the script moved to', async () => {
  await deploy({}, ({ result, sb }) => {
    assert.equal(result.code, 0, result.stderr)
    assert.ok(!/no such file or directory/.test(result.stderr))
  })
})

test('ENV_SOURCE picks the env file of another release and says so', async () => {
  const sb = createSandbox()
  try {
    const other = join(sb.root, 'releases', 'older', 'Panel')
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, '.env.production'), 'POSTGRES_PASSWORD=other\nDATABASE_URL=other\nCONTROL_KEY=other\n')
    const result = await sb.run({ envSource: other })
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, new RegExp(`env source: {7}${other.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    assert.match(readFileSync(join(sb.root, 'releases', sb.release, 'Panel', '.env.production'), 'utf8'), /other/)
    const missing = await createSandbox().run({ envSource: '/nonexistent' })
    assert.equal(missing.code, 1)
  } finally { sb.cleanup() }
})

test('the archive must hold the compose file', async () => {
  await deploy({ sandbox: { composeName: 'other.yml' } }, ({ result, log }) => {
    refused(result, /archive did not contain Panel\/docker-compose\.prod\.yml/)
    assert.ok(!log.some((l) => l.call.startsWith('docker compose')))
  })
})

// ---- the env file guard: names only, and only the variables a deploy can check --------------------------------------

test('a ${VAR} the production env does not define stops the deploy and removes the half-made release', async () => {
  await deploy({ sandbox: { previousEnv: 'CONTROL_KEY=x\n' } }, ({ result, log, sb }) => {
    refused(result, /\.env\.production from .* lacks: DATABASE_URL POSTGRES_PASSWORD \(set ENV_SOURCE to a release that has them\)/)
    assert.ok(!existsSync(join(sb.root, 'releases', sb.release)))
    assert.ok(!log.some((l) => l.call.startsWith('docker compose')))
    assert.ok(!result.stdout.includes('made-up') && !result.stderr.includes('made-up'), 'values are never printed')
  })
})

test('the guard lists every missing name, sorted, and never a value', async () => {
  await deploy({ sandbox: { previousEnv: '# POSTGRES_PASSWORD=commented\nOTHER=secret-value\n' } }, ({ result }) => {
    assert.match(result.stderr, /lacks: DATABASE_URL POSTGRES_PASSWORD/)
    assert.ok(!/secret-value|commented/.test(result.stdout + result.stderr))
  })
})

test('the guard only checks plain ${VAR}: a variable with a default or a required marker is Compose\'s business, and an empty value passes', async () => {
  await deploy({ sandbox: { previousEnv: 'POSTGRES_PASSWORD=\nDATABASE_URL=\nCONTROL_KEY=\n' } }, ({ result }) => {
    assert.equal(result.code, 0, 'KNOWN LIMIT: empty values are accepted, Compose starts those containers with an empty string')
  })
  await deploy({ sandbox: { previousEnv: 'POSTGRES_PASSWORD=x\nDATABASE_URL=y\n' } }, ({ result }) => {
    assert.equal(result.code, 0, 'CONTROL_KEY (${CONTROL_KEY:?…}) and OPTIONAL_VALUE (${…:-x}) are missing from the env and the guard does not ask for them')
  })
})

// ---- what ends up behind .docker-data ---------------------------------------------------------------------------------

test('a .docker-data that arrives in the archive as a directory is refused: the data must never live in a release', async () => {
  await deploy({ sandbox: { stage: (dir) => mkdirSync(join(dir, 'Panel', '.docker-data', 'postgres'), { recursive: true }) } }, ({ result, log }) => {
    refused(result, /FAILED: \.docker-data is not a symlink/)
    assert.ok(!log.some((l) => l.call.includes('pg_dump')))
  })
})

test('a .docker-data that arrives as a symlink to somewhere else is pointed at the shared directory', async () => {
  const { symlinkSync, realpathSync } = await import('node:fs')
  await deploy({ sandbox: { stage: (dir) => symlinkSync('/nonexistent/elsewhere', join(dir, 'Panel', '.docker-data')) } }, ({ result, sb }) => {
    assert.equal(result.code, 0, result.stderr)
    assert.equal(realpathSync(join(sb.root, 'releases', sb.release, 'Panel', '.docker-data')), realpathSync(join(sb.root, 'shared', '.docker-data')))
  })
})

// ---- the health check asks curl to fail on HTTP errors --------------------------------------------------------------------

test('a service that answers with an HTTP error is unhealthy: the checks use curl -f', async () => {
  for (const url of ['http://127.0.0.1:3001/', 'https://api.wailsac.eu/healthz']) {
    await deploy({ env: { FAKE_HTTP_500: url } }, ({ result, log, sb }) => {
      assert.equal(result.code, 1, url)
      assert.ok(log.every((l) => l.current === 'previous'))
    })
  }
  await deploy({ env: { FAKE_HTTP_500: 'https://ingress.wailsac.eu/healthz https://ingress.wailsac.eu/readyz' } }, ({ result }) => assert.equal(result.code, 1))
  await deploy({ env: { FAKE_HTTP_500: 'https://wailsac.eu/' } }, ({ result }) => { assert.equal(result.code, 0); assert.match(result.stdout, /WARNING: wailsac\.eu does not answer/) })
})

// ---- the load-bearing stdin redirect ----------------------------------------------------------------------------------

test('a `docker compose run` that reads standard input cannot swallow the rest of the script', async () => {
  await deploy({ env: { FAKE_RUN_READS_STDIN: '1' } }, ({ result, subs }) => {
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /==> Deployed/)
    assert.ok(subs.some((s) => s.startsWith('up -d')))
  })
})

test('the same run against a script without the redirect is truncated yet exits 0 (the 2026-09-01 failure), so this test can see it', async () => {
  const script = patchedScript(readFileSync(SCRIPT_PATH, 'utf8')).replace('$DC run --rm --no-deps migrate < /dev/null', '$DC run --rm --no-deps migrate')
  assert.ok(script.includes('$DC run --rm --no-deps migrate\n'))
  await deploy({ script, env: { FAKE_RUN_READS_STDIN: '1' } }, ({ result, subs }) => {
    assert.equal(result.code, 0, 'the truncated script still exits 0')
    assert.ok(!/==> Deployed/.test(result.stdout))
    assert.ok(!subs.some((s) => s.startsWith('up -d')))
  })
})

test('Windows line endings in the script file do not matter: deploy.bat strips them in front of bash', async () => {
  const script = patchedScript(readFileSync(SCRIPT_PATH, 'utf8')).replace(/\n/g, '\r\n')
  await deploy({ script }, ({ result }) => { assert.equal(result.code, 0, result.stderr); assert.match(result.stdout, /==> Deployed/) })
})

// ---- the cleanup trap ---------------------------------------------------------------------------------------------------

// (SIGINT is left out on purpose: a shell started from a parent that ignores SIGINT keeps ignoring it, so its result would depend on how the tests were started.)
for (const [signal, code] of [['SIGHUP', 129], ['SIGTERM', 143], ['SIGPIPE', 141]]) {
  test(`${signal} to the shell that runs the script, while the containers are being replaced, removes the maintenance page (exit ${code})`, async () => {
    const sb = createSandbox()
    try {
      const running = sb.run({ env: { FAKE_HOLD_ON: '--force-recreate', FAKE_HOLD_SECS: '3' } })
      for (let i = 0; i < 500 && !existsSync(join(sb.dir, 'held')); i++) await new Promise((r) => setTimeout(r, 20))
      assert.ok(existsSync(join(sb.dir, 'held')), 'the deploy reached the recreate step')
      assert.ok(existsSync(join(sb.root, 'maintenance', 'status.json')), 'the page is on while it waits')
      const { execFileSync } = await import('node:child_process')
      const pid = execFileSync('bash', ['-c', `for p in $(pgrep -f '^bash -s$'); do tr '\\0' '\\n' < /proc/$p/environ 2>/dev/null | grep -q '^SANDBOX_ROOT=${sb.root}$' && echo $p; done | head -1`], { encoding: 'utf8' }).trim()
      assert.ok(pid, 'found the shell')
      process.kill(Number(pid), signal)
      const result = await running
      assert.equal(result.code, code)
      assert.ok(!existsSync(join(sb.root, 'maintenance', 'status.json')), 'page removed by the EXIT trap')
      assert.match(result.stdout, /maintenance page off\n$/)
      assert.equal(sb.log().at(-1).current, 'previous', 'current did not move')
    } finally { sb.cleanup() }
  })
}

test('SIGKILL cannot be trapped: the page stays on until someone removes status.json (the limit of the trap)', async () => {
  const sb = createSandbox()
  try {
    const running = sb.run({ env: { FAKE_HOLD_ON: '--force-recreate', FAKE_HOLD_SECS: '2' }, signal: 'SIGKILL', signalWhen: 'held' })
    await running
    assert.ok(existsSync(join(sb.root, 'maintenance', 'status.json')), 'KNOWN LIMIT: nothing outlives a SIGKILL')
    assert.equal(sb.log().at(-1).current, 'previous')
  } finally { sb.cleanup() }
})

// ---- known gaps: these assert today's behaviour; when the script is fixed they fail on purpose and are flipped ----------

test('KNOWN GAP (F-039): a SERVICES value of only spaces passes the name check and then names no service to `up`, which means every service', async () => {
  await deploy({ services: ' ' }, ({ result, subs, log }) => {
    assert.equal(result.code, 0, 'accepted')
    assert.deepEqual(subs.slice(0, 4), ['build migrate', 'run --rm --no-deps migrate', 'build', 'up -d --no-deps --force-recreate'])
    assert.ok(log.every((l) => l.status === 'absent'), 'and without the maintenance page')
    assert.ok(log.every((l) => l.current === 'previous'), 'and counted as a partial deploy')
  })
})

test('KNOWN GAP (F-039): the same value is not an unknown service for a tab or a newline either', async () => {
  for (const services of ['\t', '\n', ' \t ']) await deploy({ services }, ({ result, subs }) => { assert.equal(result.code, 0, JSON.stringify(services)); assert.ok(subs.includes('up -d --no-deps --force-recreate'), JSON.stringify(services)) })
})

test('KNOWN GAP (F-040): an empty dump is accepted, because gzip turns "nothing" into 20 bytes and the guard asks only for a non-empty file', async () => {
  await deploy({ env: { FAKE_PGDUMP_EMPTY: '1' } }, ({ result, sb }) => {
    assert.equal(result.code, 0, 'the deploy goes on with a useless backup')
    assert.equal(statSync(join(sb.root, 'backups', `${sb.release}.sql.gz`)).size, 20)
    assert.match(result.stdout, /backup: .*\.sql\.gz \(4\.0K\)/)
  })
})

// ---- proposed fixes (patches/0002): they fail on the committed script and pass on the patched one ------------------------
const proposed = process.env.PROPOSED ? {} : { skip: 'PROPOSED=1 DEPLOY_SCRIPT=<patched script> runs the tests of the proposed fix' }

test('PROPOSED (F-039): a SERVICES value of only blanks is refused before anything else happens', proposed, async () => {
  for (const services of [' ', '\t', '\n', ' \t ']) {
    await deploy({ services }, ({ result, log }) => { refused(result, /FAILED: SERVICES names no service/); assert.deepEqual(log, [], JSON.stringify(services)) })
  }
})

test('PROPOSED (F-040): an empty dump is refused before migrations', proposed, async () => {
  await deploy({ env: { FAKE_PGDUMP_EMPTY: '1' } }, ({ result, subs }) => {
    refused(result, /FAILED: backup .* is empty or unreadable/)
    assert.deepEqual(subs, [])
  })
})
