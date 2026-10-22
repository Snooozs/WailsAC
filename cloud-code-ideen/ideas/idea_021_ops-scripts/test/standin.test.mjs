// The stand-in is part of what is tested: a stand-in that cannot start makes every "docker failed" path look fine.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHost } from '../src/host.mjs'

const fixture = {
  containers: [{ id: 'c1', image: 'wails-panel-web:latest', workdir: '/r/one/Panel' }, { id: 'c2', image: 'redis:7', workdir: '/r/two/Panel' }],
  images: [{ repo: 'wails-panel-web', tag: 'latest', created: '2026-10-20 10:00:00 +0200 CEST' }, { repo: 'wails-panel-web', tag: 'a', created: '2026-10-01 10:00:00 +0200 CEST' }, { repo: 'redis', tag: '7', created: '2026-09-01 10:00:00 +0200 CEST' }],
  dangling: ['x', 'y'],
}
const run = async (command, f = fixture) => { const h = createHost(f); try { return { ...(await h.run(command)), calls: h.calls_(), fixture: h.fixture() } } finally { h.cleanup() } }

test('the stand-in starts and answers the calls the scripts make', async () => {
  const ps = await run('docker ps -q; echo "exit $?"')
  assert.equal(ps.stdout, 'c1\nc2\nexit 0\n')
  assert.equal((await run("docker ps --format '{{.Image}}'")).stdout, 'wails-panel-web:latest\nredis:7\n')
  assert.equal((await run('docker ps -q | xargs -r docker inspect --format \'{{index .Config.Labels "com.docker.compose.project.working_dir"}}\'')).stdout, '/r/one/Panel\n/r/two/Panel\n')
  assert.equal((await run("docker images --format '{{.Repository}}'")).stdout, 'wails-panel-web\nwails-panel-web\nredis\n')
  assert.equal((await run("docker images wails-panel-web --format '{{.Tag}}\\t{{.CreatedAt}}'")).stdout, 'latest\t2026-10-20 10:00:00 +0200 CEST\na\t2026-10-01 10:00:00 +0200 CEST\n')
  assert.equal((await run('docker images -f dangling=true -q')).stdout, 'x\ny\n')
})

test('it records every call, refuses to remove an image a container uses, and removes the others', async () => {
  const r = await run('docker rmi wails-panel-web:a; echo "exit $?"; docker rmi wails-panel-web:latest; echo "exit $?"')
  assert.match(r.stdout, /Untagged: wails-panel-web:a\nexit 0\n/)
  assert.match(r.stdout, /exit 1\n$/)
  assert.deepEqual(r.fixture.images.map((i) => `${i.repo}:${i.tag}`), ['wails-panel-web:latest', 'redis:7'])
  assert.deepEqual(r.calls, ['docker rmi wails-panel-web:a', 'docker rmi wails-panel-web:latest'])
})

test('a simulated failure and an unknown call both exit non-zero, the unknown one with 2', async () => {
  const failing = await run('docker ps -q; echo "exit $?"', { ...fixture, fail: { ps: true } })
  assert.match(failing.stdout, /exit 1\n$/)
  assert.match(failing.stderr, /simulated failure of ps/)
  const unknown = await run('docker volume ls; echo "exit $?"')
  assert.match(unknown.stdout, /exit 2\n$/)
  assert.match((await run('docker builder prune -af; echo $?')).stdout, /^Total:\t0B\n0\n$/)
})
