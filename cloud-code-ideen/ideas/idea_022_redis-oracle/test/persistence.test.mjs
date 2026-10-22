// How the production Redis is started (docker-compose.prod.yml: `redis-server --requirepass <secret>`, data in /data) and what
// that means for the short-lived data the Panel keeps there. The same command line, a real redis-server, a made-up password.
import { readFileSync, mkdtempSync, rmSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { load, redisAvailable, hex } from './support.mjs'
import { startTempRedis } from '../src/redis-server.mjs'
import { repoPath } from '../../../tools/load-panel-module.mjs'

const skip = !redisAvailable() && 'no local redis-server'

// The `command:` list of the `redis:` service, read from the compose file as checked out.
function productionRedisCommand() {
  const text = readFileSync(repoPath('Panel/docker-compose.prod.yml'), 'utf8').split('\n')
  const start = text.findIndex((line) => /^  redis:\s*$/.test(line))
  assert.ok(start >= 0, 'redis service found')
  const block = []
  for (let i = start + 1; i < text.length && !/^  \S/.test(text[i]); i += 1) block.push(text[i])
  const at = block.findIndex((line) => /^\s{4}command:\s*$/.test(line))
  assert.ok(at >= 0, 'command list found')
  const args = []
  for (let i = at + 1; i < block.length && /^\s{6}- /.test(block[i]); i += 1) args.push(block[i].replace(/^\s{6}- /, '').trim())
  return args
}

describe('the production Redis command line, executed', { skip }, () => {
  const dirs = []
  after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

  it('the compose file starts plain redis-server with a password and nothing about persistence', () => {
    const [bin, ...rest] = productionRedisCommand()
    assert.equal(bin, 'redis-server')
    assert.deepEqual(rest.map((a, i) => (i === 0 ? a : '<secret>')), ['--requirepass', '<secret>'])
  })

  it('so the built-in defaults apply: snapshots to disk on a schedule, no append-only file', async () => {
    const dir = mkdtempSync('/dev/shm/wails-redis-persist-'); dirs.push(dir)
    const password = 'made-up-password-for-the-test'
    const server = await startTempRedis({ dir, keepDir: true, password, inheritDefaults: true, extraArgs: ['--requirepass', password] })
    try {
      const c = await server.open()
      const [, save] = await c.call('CONFIG', 'GET', 'save')
      const [, append] = await c.call('CONFIG', 'GET', 'appendonly')
      assert.equal(save, '3600 1 300 100 60 10000', 'built-in snapshot rules of this server version')
      assert.equal(append, 'no')
    } finally { server.stop() }
  })

  it('a pending session written by the Panel code reaches the disk and comes back after a restart, caller IP and all', async () => {
    const dir = mkdtempSync('/dev/shm/wails-redis-persist-'); dirs.push(dir)
    const st = await load('session-token.ts'), ap = await load('auth-protocol.ts')
    const record = { licenseId: 'lic-1', callerIp: '203.0.113.9', bootId: hex('b'), protocolVersion: ap.AUTH_PROTOCOL_VERSION, policySchemaVersion: ap.POLICY_SCHEMA_VERSION, clientVersion: '0.4.50', sessionMode: 'full' }
    const first = await startTempRedis({ dir, keepDir: true, inheritDefaults: true })
    try {
      const c = await first.open()
      await st.issuePendingSessionToken(c, hex('a'), record, 120)
      assert.equal(await c.call('SAVE'), 'OK', 'a snapshot is what the 3600/300/60 s rules would also write')
    } finally { first.stop() }
    assert.ok(existsSync(join(dir, 'dump.rdb')) && statSync(join(dir, 'dump.rdb')).size > 0)
    const second = await startTempRedis({ dir, keepDir: false, inheritDefaults: true })
    try {
      const c = await second.open()
      const restored = await c.get(st.pendingSessionKey(hex('a')))
      assert.ok(restored, 'the key was loaded from dump.rdb')
      assert.equal(JSON.parse(restored).callerIp, '203.0.113.9')
      assert.ok((await c.pttl(st.pendingSessionKey(hex('a')))) > 0, 'with its remaining lifetime')
    } finally { second.stop() }
  })
})
