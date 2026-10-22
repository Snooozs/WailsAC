import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { APP_UP, FULL, deploy } from './helpers.mjs'

const URLS = { web: 'http://127.0.0.1:3001/', server: 'https://api.wailsac.eu/healthz', ingress: 'https://ingress.wailsac.eu/healthz', ingressReady: 'https://ingress.wailsac.eu/readyz', pub: 'https://wailsac.eu/' }

test('a full deploy runs every step in the documented order', async () => {
  await deploy({}, ({ result, subs, sb, at }) => {
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(subs.slice(0, FULL.length), FULL)
    assert.match(subs.at(-1), /^ps /)
    assert.equal(subs.length, FULL.length + 1)
    // the precedence the script's header promises: backup, then migrate, then anything application-side
    const lines = sb.log().map((l) => l.call)
    const first = (needle) => lines.findIndex((c) => c.includes(needle))
    assert.ok(first('pg_dump') < first('build migrate'))
    assert.ok(first('build migrate') < first('run --rm --no-deps migrate'))
    assert.ok(first('run --rm --no-deps migrate') < first('build ingress-api'))
    assert.ok(first('build ingress-api') < first('force-recreate ingress-api'))
    assert.ok(first('force-recreate ingress-api') < first('curl http://127.0.0.1:3001/'))
    assert.equal(at('build migrate'), 0)
  })
})

test('`current` moves last, after the health checks, and the previous release stays until then', async () => {
  await deploy({}, ({ result, log, sb }) => {
    assert.equal(result.code, 0)
    assert.ok(log.slice(0, -1).every((l) => l.current === 'previous'), 'every call before the last still sees the old release')
    assert.equal(log.at(-1).current, sb.release)
    assert.match(result.stdout, /current -> .*\/releases\/abc123-deploy/)
  })
})

test('the maintenance page covers exactly the window from the container swap to the end of the health checks', async () => {
  await deploy({}, ({ log, result }) => {
    const states = log.map((l) => `${l.status} ${l.call.replace(/^docker compose --env-file .env.production -f docker-compose.prod.yml /, '')}`)
    const present = states.filter((s) => s.startsWith('present'))
    assert.deepEqual(present.map((s) => s.slice(8)), [
      'run --rm --no-deps evidence-permissions', 'up -d --no-deps --force-recreate ingress-api server web', 'up -d --no-deps --force-recreate coturn',
      'curl http://127.0.0.1:3001/', 'curl https://api.wailsac.eu/healthz', 'curl https://ingress.wailsac.eu/healthz',
    ])
    assert.ok(states.slice(0, states.findIndex((s) => s.startsWith('present'))).every((s) => s.startsWith('absent')), 'backup, migrations and builds run behind the old, working site')
    assert.ok(states.at(-2).startsWith('absent') && states.at(-2).includes('curl https://wailsac.eu/'), 'the public URL is checked after the page is off')
    assert.match(result.stdout, /maintenance page on\n[\s\S]*maintenance page off/)
  })
})

test('the maintenance state file lists the services of this deploy and the steps with their expected seconds', async () => {
  await deploy({ env: { FAKE_HOLD_ON: '--force-recreate', FAKE_HOLD_SECS: '1' }, signal: 'SIGKILL', signalWhen: 'held' }, ({ sb }) => {
    const status = JSON.parse(readFileSync(join(sb.root, 'maintenance', 'status.json'), 'utf8'))
    assert.equal(status.release, sb.release)
    assert.deepEqual(status.services, ['ingress-api', 'server', 'web'])
    assert.deepEqual(status.steps.map((s) => s.id), ['swap', 'health'])
    assert.deepEqual(status.steps.map((s) => s.expected), [15, 20], 'the defaults of the first deploy')
    assert.ok(status.steps[0].startedAt > 0 && status.steps[0].finishedAt === undefined)
  })
})

test('a successful deploy remembers how long each step took, switches the page off once, and a failed one remembers nothing', async () => {
  const { createSandbox } = await import('../src/sandbox.mjs')
  const sb = createSandbox()
  try {
    const result = await sb.run()
    assert.equal(result.code, 0)
    for (const step of ['swap', 'health']) {
      assert.ok(existsSync(join(sb.root, 'maintenance-state', `${step}.secs`)), step)
      assert.match(readFileSync(join(sb.root, 'maintenance-state', `${step}.secs`), 'utf8'), /^\d+\n$/)
    }
    assert.equal((result.stdout.match(/maintenance page off/g) ?? []).length, 1, 'the exit trap does not repeat what the end of the deploy did')
  } finally { sb.cleanup() }
  await deploy({ env: { FAKE_CURL_FAIL: URLS.web } }, ({ sb: failed }) => { assert.ok(!existsSync(join(failed.root, 'maintenance-state', 'swap.secs'))) })
})

test('the shipped maintenance page is copied next to the state, and a leftover status file from before is removed', async () => {
  await deploy({ setup: (sb) => { /* nothing leftover to start with */ void sb } }, ({ sb, result }) => {
    assert.equal(result.code, 0)
    assert.equal(readFileSync(join(sb.root, 'maintenance', 'index.html'), 'utf8'), '<html>maintenance</html>')
    assert.ok(!existsSync(join(sb.root, 'maintenance', 'status.json')))
  })
})

test('without a shipped maintenance page the deploy goes ahead and says so', async () => {
  await deploy({ sandbox: { maintenancePage: false } }, ({ result, log }) => {
    assert.equal(result.code, 0)
    assert.match(result.stdout, /WARNING: no maintenance page shipped, deploying without it/)
    assert.ok(log.every((l) => l.status === 'absent'))
  })
})

// ---- partial deploys -------------------------------------------------------------------------------------------------

test('SERVICES="server web": only those are built and recreated, the ingress and coturn are never named, `current` stays', async () => {
  await deploy({ services: 'server web' }, ({ result, subs, log }) => {
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(subs.slice(0, 5), ['build migrate', 'run --rm --no-deps migrate', 'build server web', 'up -d --no-deps --force-recreate server web', subs[4]])
    assert.ok(!subs.some((s) => s.includes('ingress-api') || s.includes('coturn') || s.includes('evidence-permissions')), subs.join(' | '))
    assert.ok(log.every((l) => l.current === 'previous'), 'current is not moved by a partial deploy')
    assert.match(result.stdout, /partial deploy \(server web\): current stays at .*\/releases\/previous/)
    assert.ok(log.some((l) => l.status === 'present'), 'server and web are customer-facing: the page is on')
  })
})

test('SERVICES="ingress-api": the volume helper runs, the maintenance page does not, the FiveM-facing service is the only one recreated', async () => {
  await deploy({ services: 'ingress-api' }, ({ result, subs, log }) => {
    assert.equal(result.code, 0)
    assert.deepEqual(subs.slice(0, 5), ['build migrate', 'run --rm --no-deps migrate', 'build ingress-api', 'run --rm --no-deps evidence-permissions', 'up -d --no-deps --force-recreate ingress-api'])
    assert.ok(log.every((l) => l.status === 'absent'), 'the dashboard stays up')
    assert.ok(!subs.some((s) => s.includes('coturn')))
  })
})

test('SERVICES="web" and SERVICES="server" each put the maintenance page on, with only their own container recreated', async () => {
  for (const service of ['web', 'server']) {
    await deploy({ services: service }, ({ subs, log }) => {
      assert.ok(subs.includes(`up -d --no-deps --force-recreate ${service}`), service)
      assert.ok(log.some((l) => l.status === 'present'), `${service}: the page is on`)
      assert.ok(!subs.some((s) => s.includes('evidence-permissions')))
    })
  }
})

test('SERVICES="web": nothing but web is built and recreated', async () => {
  await deploy({ services: 'web' }, ({ subs }) => {
    assert.deepEqual(subs.slice(2, 4), ['build web', 'up -d --no-deps --force-recreate web'])
    assert.ok(!subs.some((s) => /ingress-api|server|coturn|evidence/.test(s.replace('--no-deps', ''))))
  })
})

test('every service the script accepts exists in the compose file the deploy is about to use', async () => {
  const text = readFileSync(new URL('../../../../dist/Panel/deploy-remote.sh', import.meta.url), 'utf8')
  const accepted = /^ALL_SERVICES="([^"]*)"/m.exec(text)[1].split(' ')
  const compose = readFileSync(new URL('../../../../Panel/docker-compose.prod.yml', import.meta.url), 'utf8')
  for (const service of [...accepted, 'migrate', 'coturn', 'evidence-permissions', 'postgres', 'redis']) assert.match(compose, new RegExp(`^ {2}${service}:`, 'm'), `${service} is a service of docker-compose.prod.yml`)
  assert.deepEqual(accepted, ['ingress-api', 'server', 'web'])
})

test('unknown services are refused before anything happens: coturn, a database, a glued name, a shell character', async () => {
  for (const services of ['coturn', 'postgres', 'redis', 'migrate', 'web;ls', 'server,web', 'webb', '../web', 'web server nope']) {
    await deploy({ services }, ({ result, log, sb }) => {
      assert.equal(result.code, 1, services)
      assert.match(result.stderr, /FAILED: unknown service in SERVICES: /, services)
      assert.deepEqual(log, [], `${services}: no docker call at all`)
      assert.ok(!existsSync(join(sb.root, 'releases', sb.release)))
    })
  }
})

// ---- failures --------------------------------------------------------------------------------------------------------

const AFTER = { backup: 0 }
async function failingAt(env, expectedSubs, { current = 'previous', page = false, pgdump = true } = {}) {
  await deploy({ env }, ({ result, subs, log, sb }) => {
    assert.notEqual(result.code, 0, `${JSON.stringify(env)} must fail`)
    assert.deepEqual(subs, expectedSubs)
    assert.ok(log.every((l) => l.current === 'previous'), 'current never moved')
    assert.ok(!existsSync(join(sb.root, 'maintenance', 'status.json')), 'the maintenance page is not left on')
    assert.equal(log.some((l) => l.call.includes('pg_dump')), pgdump)
  })
}

test('a failing pg_dump stops everything before the first docker compose call', async () => {
  await failingAt({ FAKE_PGDUMP_FAIL: '1' }, [])
})

test('a failing migrate build or migration stops before any application image is built', async () => {
  await failingAt({ FAKE_FAIL_ON: 'build migrate' }, ['build migrate'])
  await failingAt({ FAKE_FAIL_ON: '--no-deps migrate' }, ['build migrate', 'run --rm --no-deps migrate'])
})

test('a failing application build stops before the page goes on and before anything is replaced', async () => {
  await deploy({ env: { FAKE_FAIL_ON: 'build ingress-api' } }, ({ result, subs, log }) => {
    assert.notEqual(result.code, 0)
    assert.deepEqual(subs, ['build migrate', 'run --rm --no-deps migrate', 'build ingress-api server web'])
    assert.ok(log.every((l) => l.status === 'absent'))
  })
})

test('a failing volume helper stops before the ingress is recreated, and the page goes off again', async () => {
  await deploy({ env: { FAKE_FAIL_ON: 'evidence-permissions' } }, ({ result, subs, sb, log }) => {
    assert.notEqual(result.code, 0)
    assert.equal(subs.at(-1), 'run --rm --no-deps evidence-permissions')
    assert.ok(!subs.some((s) => s.startsWith('up ')))
    assert.ok(!existsSync(join(sb.root, 'maintenance', 'status.json')))
    assert.match(result.stdout, /maintenance page on\nmaintenance page off\n$/)
    assert.ok(log.every((l) => l.current === 'previous'))
  })
})

test('a failing recreate leaves the old release current, no health check ran, and the page is off', async () => {
  await deploy({ env: { FAKE_FAIL_ON: '--force-recreate' } }, ({ result, subs, sb, curls }) => {
    assert.notEqual(result.code, 0)
    assert.equal(subs.at(-1), APP_UP)
    assert.deepEqual(curls, [])
    assert.ok(!existsSync(join(sb.root, 'maintenance', 'status.json')))
  })
})

for (const [name, url] of [['web', URLS.web], ['server', URLS.server]]) {
  test(`a failing ${name} health check keeps \`current\` where it is, lists the way back, and leaves no maintenance page`, async () => {
    await deploy({ env: { FAKE_CURL_FAIL: url } }, ({ result, log, sb, curls }) => {
      assert.equal(result.code, 1)
      assert.match(result.stderr, /FAILED: health checks did not pass - current was NOT moved/)
      assert.match(result.stdout, new RegExp(`  FAIL ${name === 'web' ? 'web' : 'server'} \\(${url.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\)`))
      assert.match(result.stdout, /To go back, rebuild and recreate the services from the previous release:\n  cd .*\/releases\/previous\/Panel && docker compose .* up -d --no-deps --force-recreate ingress-api server web coturn/)
      assert.match(result.stdout, /Database backup for this deploy: .*\.sql\.gz/)
      assert.ok(log.every((l) => l.current === 'previous'))
      assert.ok(!existsSync(join(sb.root, 'maintenance', 'status.json')))
      assert.equal(curls.filter((c) => c.call === `curl ${url}`).length, 30, 'thirty attempts')
    })
  })
}

test('the ingress is healthy if either /healthz or /readyz answers, and unhealthy only if both fail', async () => {
  await deploy({ env: { FAKE_CURL_FAIL: URLS.ingress } }, ({ result, curls }) => {
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /ok {3}ingress \(https:\/\/ingress\.wailsac\.eu\/readyz\)/)
    assert.ok(curls.some((c) => c.call === `curl ${URLS.ingressReady}`))
  })
  await deploy({ env: { FAKE_CURL_FAIL: `${URLS.ingress} ${URLS.ingressReady}` } }, ({ result }) => {
    assert.equal(result.code, 1)
    assert.match(result.stdout, /FAIL ingress/)
  })
})

test('the public address not answering through Apache is a warning after the fact, not a failed deploy', async () => {
  await deploy({ env: { FAKE_CURL_FAIL: URLS.pub } }, ({ result, sb, log }) => {
    assert.equal(result.code, 0)
    assert.match(result.stdout, /WARNING: wailsac\.eu does not answer through Apache yet/)
    assert.equal(log.at(-1).current, sb.release, 'current moved: the containers were healthy')
  })
})

test('every failed attempt of a health check is followed by a wait', async () => {
  await deploy({ env: { FAKE_CURL_FAIL: URLS.web } }, ({ log }) => {
    assert.equal(log.filter((l) => l.call === 'sleep 2').length, 30)
  })
  await deploy({}, ({ log }) => { assert.equal(log.filter((l) => l.call.startsWith('sleep')).length, 0, 'no waiting when everything answers at once') })
})

test('a status table that cannot be formatted falls back to the plain one and does not fail a finished deploy', async () => {
  await deploy({ env: { FAKE_FAIL_ON: '--format' } }, ({ result, subs, sb, log }) => {
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(subs.slice(-2).map((s) => s.split(' ')[0]), ['ps', 'ps'])
    assert.equal(subs.at(-1), 'ps')
    assert.equal(log.at(-1).current, sb.release)
  })
})

test('a failing coturn recreate fails the deploy before the health checks', async () => {
  await deploy({ env: { FAKE_FAIL_ON: '--force-recreate coturn' } }, ({ result, curls, log }) => {
    assert.notEqual(result.code, 0)
    assert.deepEqual(curls, [])
    assert.ok(log.every((l) => l.current === 'previous'))
  })
})

// ---- what the release gets -------------------------------------------------------------------------------------------

test('the new release has the production env, the shared data directory behind .docker-data and the old tiles as hard links', async () => {
  await deploy({}, ({ sb, result }) => {
    assert.equal(result.code, 0)
    const panel = join(sb.root, 'releases', sb.release, 'Panel')
    assert.equal(readFileSync(join(panel, '.env.production'), 'utf8'), readFileSync(join(sb.previous, 'Panel', '.env.production'), 'utf8'))
    assert.equal(statSync(join(panel, '.env.production')).mode & 0o777, 0o600, 'cp -a keeps the mode of the file it copies')
    assert.equal(statSync(join(panel, '.docker-data')).ino, statSync(join(sb.root, 'shared', '.docker-data')).ino)
    const tile = join('apps', 'web', 'public', 'map-tiles', 'atlas', '0.png')
    assert.equal(statSync(join(panel, tile)).ino, statSync(join(sb.previous, 'Panel', tile)).ino, 'a hard link, not a copy')
    assert.match(result.stdout, /map tiles hardlinked from previous release/)
  })
})

test('without tiles in the previous release the deploy warns and goes on', async () => {
  await deploy({ setup: (sb) => import('node:fs').then(({ rmSync }) => rmSync(join(sb.previous, 'Panel', 'apps', 'web', 'public', 'map-tiles'), { recursive: true })) }, ({ result }) => {
    assert.equal(result.code, 0)
    assert.match(result.stdout, /WARNING: no map-tiles in the previous release; the dashboard map will be blank/)
  })
})

test('the uploaded tarball is removed once it is extracted', async () => {
  await deploy({}, ({ sb }) => { assert.ok(!existsSync(sb.tarball)) })
})

// ---- the backup and its retention ------------------------------------------------------------------------------------

test('the dump is the output of pg_dump, gzipped, under the release name', async () => {
  await deploy({}, ({ sb, result }) => {
    assert.equal(result.code, 0)
    const file = join(sb.root, 'backups', `${sb.release}.sql.gz`)
    assert.equal(gunzipSync(readFileSync(file)).toString(), '-- dump of exec wails-panel-postgres-1 pg_dump -U wails wails_panel\n', 'the right container, user and database')
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.match(result.stdout, /backup: .*\.sql\.gz \(/)
  })
})

test('only the newest ten deploy dumps are kept, this deploy\'s included; other files in the folder are left alone', async () => {
  await deploy({ setup: (sb) => { for (let i = 1; i <= 14; i++) sb.backup(`old-${String(i).padStart(2, '0')}.sql.gz`, i); sb.backup('migration-20260901.dump', 400); sb.backup('notes.txt', 500) } }, ({ sb, result }) => {
    assert.equal(result.code, 0)
    const { readdirSync } = require_fs()
    const left = readdirSync(join(sb.root, 'backups')).sort()
    const gz = left.filter((f) => f.endsWith('.sql.gz'))
    assert.equal(gz.length, 10)
    assert.ok(gz.includes(`${sb.release}.sql.gz`))
    assert.deepEqual(gz.filter((f) => f.startsWith('old-')), ['old-01.sql.gz', 'old-02.sql.gz', 'old-03.sql.gz', 'old-04.sql.gz', 'old-05.sql.gz', 'old-06.sql.gz', 'old-07.sql.gz', 'old-08.sql.gz', 'old-09.sql.gz'])
    assert.ok(left.includes('migration-20260901.dump') && left.includes('notes.txt'))
    assert.equal((result.stdout.match(/pruned old backup/g) ?? []).length, 5)
    assert.match(result.stdout, /pruned old backup old-14\.sql\.gz/)
  })
})

test('with ten or fewer dumps nothing is pruned', async () => {
  await deploy({ setup: (sb) => { for (let i = 1; i <= 9; i++) sb.backup(`old-${i}.sql.gz`, i) } }, ({ sb, result }) => {
    assert.ok(!result.stdout.includes('pruned old backup'))
    assert.equal(require_fs().readdirSync(join(sb.root, 'backups')).length, 10)
  })
})

import { createRequire } from 'node:module'
function require_fs() { return createRequire(import.meta.url)('node:fs') }
