// The real Lua scripts of apps/ingress-api/src/session-token.ts, executed by a real redis-server. The Panel's own unit
// tests replace them with a JavaScript fake that matches on the script text, so until now no test ran this Lua.
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { load, redisAvailable, snapshot, sleep, hex, withRedis } from './support.mjs'
import { startTempCluster, startTempRedis } from '../src/redis-server.mjs'

const skip = !redisAvailable() && 'no local redis-server'

describe('session-token.ts against a real Redis', { skip }, () => {
  let server, redis, st, ap
  const record = (extra = {}) => ({
    licenseId: 'lic-1', callerIp: '203.0.113.9', bootId: hex('b'), protocolVersion: ap.AUTH_PROTOCOL_VERSION,
    policySchemaVersion: ap.POLICY_SCHEMA_VERSION, clientVersion: '0.4.50', sessionMode: 'full', ...extra,
  })

  before(async () => {
    server = await startTempRedis()
    redis = await server.open()
    st = await load('session-token.ts')
    ap = await load('auth-protocol.ts')
  })
  after(() => server.stop())

  it('talks to a real Redis 7 (the oracle is not a fake)', async () => {
    assert.match(server.version, /^7\./)
    assert.equal(await redis.call('PING'), 'PONG')
    // A Lua script is really run: the Redis scripting engine knows cjson, a fake would not.
    assert.equal(await redis.eval('return cjson.encode({1,2})', 0), '[1,2]')
  })

  it('issue writes the pending record and the per-license index under digests, both with the requested lifetime', async () => {
    await redis.flushall()
    const token = hex('a')
    await st.issuePendingSessionToken(redis, token, record(), 60)
    const state = await snapshot(redis)
    const keys = Object.keys(state)
    assert.equal(keys.length, 2)
    assert.deepEqual(keys, [st.pendingSessionIndexKey('lic-1', hex('b')), st.pendingSessionKey(token)].sort())
    for (const key of keys) assert.ok(state[key].pttl > 59_000 && state[key].pttl <= 60_000, `${key} lifetime ${state[key].pttl}`)
    assert.equal(state[st.pendingSessionIndexKey('lic-1', hex('b'))].value, ap.hashRedisIdentifier(token), 'the index holds the digest of the current token')
    assert.ok(!keys.some((key) => key.includes(token)), 'the token itself is in no key name')
    assert.deepEqual(JSON.parse(state[st.pendingSessionKey(token)].value), record())
  })

  it('a second issue for the same license and boot removes the first pending token', async () => {
    await redis.flushall()
    const first = hex('1'), second = hex('2')
    await st.issuePendingSessionToken(redis, first, record(), 60)
    await st.issuePendingSessionToken(redis, second, record(), 60)
    assert.equal(await redis.get(st.pendingSessionKey(first)), null, 'the superseded token is gone')
    assert.notEqual(await redis.get(st.pendingSessionKey(second)), null)
    assert.deepEqual(await st.redeemSessionToken(redis, first, 'lic-1'), { status: 'unknown' })
    assert.equal((await st.redeemSessionToken(redis, second, 'lic-1')).status, 'redeemed')
  })

  it('tokens for another boot or another license are independent', async () => {
    await redis.flushall()
    const a = hex('1'), b = hex('2'), c = hex('3')
    await st.issuePendingSessionToken(redis, a, record(), 60)
    await st.issuePendingSessionToken(redis, b, record({ bootId: hex('c') }), 60)
    await st.issuePendingSessionToken(redis, c, record({ licenseId: 'lic-2' }), 60)
    for (const token of [a, b, c]) assert.notEqual(await redis.get(st.pendingSessionKey(token)), null)
  })

  it('redeem is single use: the second call sees "replayed", and the pending record is gone after the first', async () => {
    await redis.flushall()
    const token = hex('4')
    await st.issuePendingSessionToken(redis, token, record(), 60)
    const first = await st.redeemSessionToken(redis, token, 'lic-1')
    assert.equal(first.status, 'redeemed')
    assert.deepEqual(first.session, record())
    assert.equal(await redis.get(st.pendingSessionKey(token)), null)
    assert.deepEqual(await st.redeemSessionToken(redis, token, 'lic-1'), { status: 'replayed' })
    assert.deepEqual(await st.redeemSessionToken(redis, token, 'lic-1'), { status: 'replayed' })
  })

  it('the replay marker lives 300 s and stores the license id, not the token', async () => {
    await redis.flushall()
    const token = hex('5')
    await st.issuePendingSessionToken(redis, token, record(), 60)
    await st.redeemSessionToken(redis, token, 'lic-1')
    const marker = (await snapshot(redis))[st.redeemedSessionKey(token)]
    assert.ok(marker.pttl > 299_000 && marker.pttl <= 300_000)
    assert.equal(marker.value, 'lic-1')
    await redis.pexpire(st.redeemedSessionKey(token), 1)
    await sleep(20)
    assert.deepEqual(await st.redeemSessionToken(redis, token, 'lic-1'), { status: 'unknown' }, 'after the marker expires a replay looks like an unknown token')
  })

  it('a different license cannot redeem, and the attempt does not use the token up (the code comment in ws.ts says so)', async () => {
    await redis.flushall()
    const token = hex('6')
    await st.issuePendingSessionToken(redis, token, record(), 60)
    assert.deepEqual(await st.redeemSessionToken(redis, token, 'lic-2'), { status: 'license_mismatch' })
    assert.deepEqual(await st.redeemSessionToken(redis, token, 'lic-3'), { status: 'license_mismatch' })
    assert.notEqual(await redis.get(st.pendingSessionKey(token)), null, 'still there')
    assert.equal((await st.redeemSessionToken(redis, token, 'lic-1')).status, 'redeemed', 'the rightful license still gets it')
    assert.deepEqual(await st.redeemSessionToken(redis, token, 'lic-2'), { status: 'license_mismatch' }, 'and afterwards a different license sees a mismatch, not "replayed"')
  })

  it('50 parallel redemptions of one token produce exactly one "redeemed"', async () => {
    await redis.flushall()
    const token = hex('7')
    await st.issuePendingSessionToken(redis, token, record(), 60)
    const clients = await Promise.all(Array.from({ length: 10 }, () => server.open()))
    const results = await Promise.all(Array.from({ length: 50 }, (_, i) => st.redeemSessionToken(clients[i % 10], token, 'lic-1')))
    assert.equal(results.filter((r) => r.status === 'redeemed').length, 1)
    assert.equal(results.filter((r) => r.status === 'replayed').length, 49)
  })

  it('malformed stored JSON is a license mismatch, never a crash or a grant', async () => {
    await redis.flushall()
    const token = hex('8')
    await redis.set(st.pendingSessionKey(token), '{not json', 'EX', 60)
    assert.deepEqual(await st.redeemSessionToken(redis, token, 'lic-1'), { status: 'license_mismatch' })
    await redis.set(st.pendingSessionKey(token), '"a string"', 'EX', 60)
    assert.deepEqual(await st.redeemSessionToken(redis, token, 'lic-1'), { status: 'license_mismatch' })
    await redis.set(st.pendingSessionKey(token), JSON.stringify(record({ extra: true })), 'EX', 60)
    assert.deepEqual(await st.redeemSessionToken(redis, token, 'lic-1'), { status: 'unknown' }, 'a record with an unknown field redeems in Redis but is refused by the shape check')
    assert.equal(await redis.get(st.pendingSessionKey(token)), null, 'and that refused record is consumed')
  })

  it('ledger: what a pending session leaves in Redis (the caller IP and the control-plane keys sit there in clear for up to the lifetime)', async () => {
    await redis.flushall()
    const token = hex('9')
    const controlPlane = { version: 1, c2sKey: Buffer.alloc(32, 1).toString('base64'), s2cKey: Buffer.alloc(32, 2).toString('base64'), c2sNoncePrefix: Buffer.alloc(4, 3).toString('base64'), s2cNoncePrefix: Buffer.alloc(4, 4).toString('base64') }
    await st.issuePendingSessionToken(redis, token, record({ controlPlane }), 120)
    const value = (await snapshot(redis))[st.pendingSessionKey(token)].value
    assert.ok(value.includes('203.0.113.9'), 'the caller IP is stored readable in the pending record')
    assert.ok(value.includes(controlPlane.c2sKey) && value.includes(controlPlane.s2cKey), 'so are the session keys of the control plane')
    await st.redeemSessionToken(redis, token, 'lic-1')
    const after = JSON.stringify(await snapshot(redis))
    assert.ok(!after.includes('203.0.113.9') && !after.includes(controlPlane.c2sKey), 'redeeming removes both')
  })

  it('issue refuses a lifetime outside 15..120 s and a malformed token before touching Redis', async () => {
    await redis.flushall()
    for (const ttl of [14, 121, 0, -1, 1.5]) await assert.rejects(st.issuePendingSessionToken(redis, hex('a'), record(), ttl), /invalid_pending_session/)
    await assert.rejects(st.issuePendingSessionToken(redis, 'short', record(), 60), /invalid_pending_session/)
    assert.equal(await redis.dbsize(), 0)
  })

  it('an unredeemed token disappears by itself at its lifetime', async () => {
    await redis.flushall()
    const token = hex('d')
    await st.issuePendingSessionToken(redis, token, record(), 15)
    await redis.pexpire(st.pendingSessionKey(token), 50)
    await redis.pexpire(st.pendingSessionIndexKey('lic-1', hex('b')), 50)
    await sleep(120)
    // GET, not DBSIZE: Redis deletes an expired key when it is read or on its next active-expiry pass (every 100 ms, sampled), and DBSIZE still counts the ones not yet swept.
    assert.equal(await redis.get(st.pendingSessionKey(token)), null)
    assert.equal(await redis.get(st.pendingSessionIndexKey('lic-1', hex('b'))), null)
    assert.deepEqual(await st.redeemSessionToken(redis, token, 'lic-1'), { status: 'unknown' })
  })

  it('the issue script reaches a key it was not given in KEYS (the superseded token): fine on one Redis, a CROSSSLOT error in a cluster', async () => {
    const cluster = await startTempCluster()
    try {
      const c = await cluster.open()
      await c.call('CLUSTER', 'ADDSLOTSRANGE', 0, 16383)
      for (let i = 0; i < 50 && !/cluster_state:ok/.test(await c.call('CLUSTER', 'INFO')); i += 1) await sleep(100)
      await assert.rejects(st.issuePendingSessionToken(c, hex('e'), record(), 60), /CROSSSLOT/, 'pending key and index key hash to different slots')
    } finally { cluster.stop() }
  })
})
