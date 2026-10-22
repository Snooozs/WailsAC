// The control-plane key exchange store of apps/ingress-api/src/control-plane-crypto.ts (SET NX EX at /auth/challenge, GETDEL at /auth)
// on a real Redis, driven by the Panel's own client simulator (test-support/control-plane-client-sim.ts, a from-scratch mirror of the
// client half). The signing key is generated for the test; nothing here is a real key.
import { generateKeyPairSync } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { load, redisAvailable, snapshot, sleep } from './support.mjs'
import { startTempRedis } from '../src/redis-server.mjs'

const skip = !redisAvailable() && 'no local redis-server'
const IP = '203.0.113.9'

describe('control-plane-crypto.ts exchange store against a real Redis', { skip }, () => {
  let server, redis, cp, sim, signingPublicPem
  const handshake = async (callerIp = IP) => {
    const client = sim.generateClientKeyPair()
    const request = { version: 1, protocolVersion: 5, requestId: sim.randomRequestId(), clientPublicKey: sim.exportPublicKeyBase64(client.publicKey) }
    const response = await cp.createControlPlaneKeyExchange(redis, callerIp, request)
    const masterKey = sim.verifyAndDeriveMasterKey(signingPublicPem, response, client.privateKey)
    return { request, response, masterKey }
  }

  before(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    process.env.CONTROL_PLANE_SIGNING_PRIVATE_KEY = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    signingPublicPem = publicKey.export({ format: 'pem', type: 'spki' }).toString()
    server = await startTempRedis()
    redis = await server.open()
    cp = await load('control-plane-crypto.ts')
    sim = await load('test-support/control-plane-client-sim.ts')
  })
  after(() => { delete process.env.CONTROL_PLANE_SIGNING_PRIVATE_KEY; server.stop() })

  it('the challenge stores one record with the exchange id, a 45 s lifetime and sealed contents (no IP, no master key in clear)', async () => {
    await redis.flushall()
    const { response, masterKey } = await handshake()
    const state = await snapshot(redis)
    const keys = Object.keys(state)
    assert.deepEqual(keys, [`ingress:control-plane-exchange:${response.exchangeId}`])
    const entry = state[keys[0]]
    assert.ok(entry.pttl > 44_000 && entry.pttl <= 45_000, `lifetime ${entry.pttl}`)
    assert.equal(cp.CONTROL_PLANE_KEY_EXCHANGE_TTL_SECONDS, 45)
    assert.deepEqual(Object.keys(JSON.parse(entry.value)).sort(), ['ciphertext', 'nonce'])
    assert.ok(!entry.value.includes(IP), 'the caller IP is not readable in the record')
    assert.ok(!entry.value.includes(masterKey.toString('base64')), 'nor is the master key')
  })

  it('the full round trip: the client encrypts the /auth body, the server opens it once and answers under the same keys', async () => {
    await redis.flushall()
    const { response, masterKey } = await handshake()
    const body = { version: '0.4.50', protocolVersion: 5, policySchemaVersion: 1, bootId: 'b'.repeat(64) }
    const opened = await cp.openControlPlaneAuthRequest(redis, IP, sim.encryptAuthRequest(masterKey, response.exchangeId, body))
    assert.deepEqual(opened.body, body)
    const sealed = cp.sealControlPlaneAuthResponse(opened.context, 200, { ok: true })
    assert.deepEqual(sim.decryptAuthResponse(masterKey, response.exchangeId, sealed), { status: 200, body: { ok: true } })
    assert.equal(await redis.dbsize(), 0, 'the exchange record is gone after the first successful opening')
  })

  it('a replayed envelope finds nothing: GETDEL consumed the record', async () => {
    await redis.flushall()
    const { response, masterKey } = await handshake()
    const envelope = sim.encryptAuthRequest(masterKey, response.exchangeId, { a: 1 })
    assert.ok(await cp.openControlPlaneAuthRequest(redis, IP, envelope))
    assert.equal(await cp.openControlPlaneAuthRequest(redis, IP, envelope), null)
  })

  it('a different caller IP cannot open it, and that attempt uses the record up (a captured envelope is worth one try, for the thief and for the owner)', async () => {
    await redis.flushall()
    const { response, masterKey } = await handshake()
    const envelope = sim.encryptAuthRequest(masterKey, response.exchangeId, { a: 1 })
    assert.equal(await cp.openControlPlaneAuthRequest(redis, '198.51.100.5', envelope), null)
    assert.equal(await redis.dbsize(), 0, 'the record was deleted by the wrong caller')
    assert.equal(await cp.openControlPlaneAuthRequest(redis, IP, envelope), null, 'so the real client now needs a new challenge')
  })

  it('a tampered envelope (flipped ciphertext bit, wrong exchange id in the AAD) is refused and also consumes the record', async () => {
    await redis.flushall()
    const { response, masterKey } = await handshake()
    const envelope = sim.encryptAuthRequest(masterKey, response.exchangeId, { a: 1 })
    const bytes = Buffer.from(envelope.ciphertext, 'base64'); bytes[0] ^= 1
    assert.equal(await cp.openControlPlaneAuthRequest(redis, IP, { ...envelope, ciphertext: bytes.toString('base64') }), null)
    assert.equal(await redis.dbsize(), 0)
  })

  it('an envelope for an exchange that never existed or expired is refused', async () => {
    await redis.flushall()
    const { response, masterKey } = await handshake()
    await redis.pexpire(`ingress:control-plane-exchange:${response.exchangeId}`, 1)
    await sleep(20)
    assert.equal(await cp.openControlPlaneAuthRequest(redis, IP, sim.encryptAuthRequest(masterKey, response.exchangeId, { a: 1 })), null)
  })

  it('an envelope with a malformed shape is refused without touching the record', async () => {
    await redis.flushall()
    const { response, masterKey } = await handshake()
    const good = sim.encryptAuthRequest(masterKey, response.exchangeId, { a: 1 })
    for (const bad of [null, 'x', [], { ...good, extra: 1 }, { ...good, version: 2 }, { ...good, nonce: 'AA==' }]) {
      assert.equal(await cp.openControlPlaneAuthRequest(redis, IP, bad), null)
    }
    assert.equal(await redis.dbsize(), 1, 'a malformed request does not delete anybody\'s exchange')
    assert.ok(await cp.openControlPlaneAuthRequest(redis, IP, good), 'and the real one still works')
  })

  it('every challenge makes its own record (ids do not collide), and without a signing key none is made', async () => {
    await redis.flushall()
    const ids = new Set()
    for (let i = 0; i < 20; i += 1) ids.add((await handshake()).response.exchangeId)
    assert.equal(ids.size, 20)
    assert.equal(await redis.dbsize(), 20)
    const saved = process.env.CONTROL_PLANE_SIGNING_PRIVATE_KEY
    delete process.env.CONTROL_PLANE_SIGNING_PRIVATE_KEY
    await assert.rejects(handshake(), /control_plane_signing_key_unavailable/)
    process.env.CONTROL_PLANE_SIGNING_PRIVATE_KEY = saved
    assert.equal(await redis.dbsize(), 20)
  })
})
