// The other half of the downstream push protocol: apps/server's PUBLISH_REQUIRED_TO_OWNER_SCRIPT (realtime/hub.ts) reads the owner lease that
// apps/ingress-api's ACQUIRE script wrote, checks its format in Lua, builds the delivery envelope in Lua and publishes it. Two scripts in two
// apps, one format. hub.ts cannot be imported here (it opens Redis clients, a WebSocket server and Prisma at load), so the script text is read
// out of the source file in place, never retyped, and run by a real Redis. The envelope pieces mirror hub.ts (a test below checks the source
// still has them).
import { readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { importPanelModule, repoPath } from '../../../tools/load-panel-module.mjs'
import { load, redisAvailable, sleep, hex } from './support.mjs'
import { startTempRedis } from '../src/redis-server.mjs'

const skip = !redisAvailable() && 'no local redis-server'
// HUB_SRC lets the mutation harness point this test at a changed copy of hub.ts.
const HUB = process.env.HUB_SRC ?? repoPath('Panel/apps/server/src/realtime/hub.ts')

function scriptFromHub() {
  const source = readFileSync(HUB, 'utf8')
  const found = [...source.matchAll(/const PUBLISH_REQUIRED_TO_OWNER_SCRIPT = `([^`]*)`;/g)]
  assert.equal(found.length, 1, 'exactly one PUBLISH_REQUIRED_TO_OWNER_SCRIPT in hub.ts')
  assert.ok(!found[0][1].includes('${'), 'a script with interpolation could not be read out as plain text')
  return { source, script: found[0][1] }
}

describe('hub.ts PUBLISH_REQUIRED_TO_OWNER_SCRIPT against the ingress lease, on a real Redis', { skip }, () => {
  let server, redis, so, types, script, source
  const CHANNEL = 'license:lic-1:downstream'
  const prefix = (id) => `{"protocol":"wails-downstream-delivery-v2","delivery":{"id":"${id}","ackChannel":"wails:downstream:ack:${'c'.repeat(32)}"},"target":{"generation":"`
  const middle = '","ownerToken":"'
  const suffix = '"},"event":{"type":"console:execute"}}'
  const run = (key = types.ingressSocketOwnerKey('lic-1'), channel = CHANNEL) => redis.eval(script, 1, key, channel, prefix('d'.repeat(32)), middle, suffix)

  before(async () => {
    ({ script, source } = scriptFromHub())
    server = await startTempRedis()
    redis = await server.open()
    so = await load('socket-ownership.ts')
    types = await importPanelModule('Panel/packages/types/src/index.ts')
  })
  after(() => server.stop())

  it('hub.ts still builds the envelope from these pieces and passes them in this order (the pieces above are a mirror)', () => {
    assert.match(source, /"target":\{"generation":"`;/)
    assert.match(source, /const envelopeMiddle = `","ownerToken":"`;/)
    assert.match(source, /PUBLISH_REQUIRED_TO_OWNER_SCRIPT,\n\s+1,\n\s+ingressSocketOwnerKey\(licenseId\),\n\s+`\$\{CHANNEL_PREFIX\}\$\{licenseId\}\$\{DOWNSTREAM_CHANNEL_SUFFIX\}`,/)
    assert.match(source, /envelopePrefix,\n\s+envelopeMiddle,\n\s+envelopeSuffix\n/)
  })

  it('no owner: nothing is published', async () => {
    await redis.flushall()
    assert.deepEqual(await run(), [0, ''])
  })

  it('an owner written by the ingress acquire script: the envelope reaches a subscriber and the Panel\'s own parser accepts it with the same target', async () => {
    await redis.flushall()
    const subscriber = await server.open()
    const received = []
    await subscriber.subscribe([CHANNEL], (_, message) => received.push(message))
    const owned = await so.acquireSocketOwnership(redis, 'lic-1', hex('a'), hex('7'), 5000)
    const [subscribers, owner] = await run()
    assert.equal(subscribers, 1)
    assert.equal(owner, owned.value)
    await sleep(50)
    assert.equal(received.length, 1)
    const envelope = types.parseDownstreamDeliveryEnvelope(JSON.parse(received[0]))
    assert.ok(envelope, 'the receiving side parses what the Lua built')
    assert.deepEqual(envelope.target, { generation: owned.generation, ownerToken: owned.ownerToken })
    assert.equal(so.socketOwnershipMatchesTarget(owned, envelope.target), true)
    assert.deepEqual(envelope.event, { type: 'console:execute' })
    subscriber.close()
  })

  it('an owner with nobody listening: the owner is reported and the subscriber count is 0', async () => {
    await redis.flushall()
    const owned = await so.acquireSocketOwnership(redis, 'lic-1', hex('a'), hex('7'), 5000)
    assert.deepEqual(await run(), [0, owned.value])
  })

  it('an expired lease is "no owner" again', async () => {
    await redis.flushall()
    await so.acquireSocketOwnership(redis, 'lic-1', hex('a'), hex('7'), 5000)
    await redis.pexpire(types.ingressSocketOwnerKey('lic-1'), 1)
    await sleep(20)
    assert.deepEqual(await run(), [0, ''])
  })

  it('a 19-digit generation (the longest the parser accepts) goes through', async () => {
    await redis.flushall()
    const owner = `${'9'.repeat(19)}:${hex('e')}`
    await redis.set(types.ingressSocketOwnerKey('lic-1'), owner)
    const subscriber = await server.open()
    const received = []
    await subscriber.subscribe([CHANNEL], (_, message) => received.push(message))
    assert.deepEqual(await run(), [1, owner])
    await sleep(50)
    assert.deepEqual(types.parseDownstreamDeliveryEnvelope(JSON.parse(received[0])).target, { generation: '9'.repeat(19), ownerToken: hex('e') })
    subscriber.close()
  })

  it('differential: for 6000 owner strings, near-valid and random, the Lua check accepts exactly what parseIngressSocketOwner accepts, and publishes only those', async () => {
    await redis.flushall()
    let seed = 12345
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n }
    const token = hex('a')
    const generations = ['1', '9', '10', '123', '9'.repeat(19), '9'.repeat(20), '0', '01', '00', '', ' 1', '1 ', 'a', '-1', '1.5', '１']
    const tokens = [token, token.toUpperCase(), token.slice(1), `${token}a`, token.replace(/a$/, 'g'), `${token}\n`, `\n${token.slice(1)}`, '', 'a'.repeat(63), 'a'.repeat(65), `${token.slice(0, 63)}:`, `:${token.slice(1)}`, 'é'.repeat(32)]
    const seps = [':', '::', ':1:', ';', '', ' : ']
    const owners = []
    for (const g of generations) for (const s of seps) for (const t of tokens) owners.push(`${g}${s}${t}`)
    owners.push('', ':', 'x', '1', ':'.repeat(64), `1:${'a'.repeat(32)}:${'a'.repeat(31)}`)
    const alphabet = '0123456789abcdefABCDEF:g \n-é'
    while (owners.length < 6000) owners.push(Array.from({ length: rnd(80) }, () => alphabet[rnd(alphabet.length)]).join(''))
    let accepted = 0
    const disagreements = []
    for (const owner of owners) {
      await redis.set(types.ingressSocketOwnerKey('lic-1'), owner)
      const [n] = await run()
      const luaAccepts = n >= 0
      const jsAccepts = types.parseIngressSocketOwner(owner) !== null
      if (jsAccepts) accepted += 1
      if (luaAccepts !== jsAccepts) disagreements.push(JSON.stringify(owner))
    }
    assert.deepEqual(disagreements.slice(0, 5), [])
    assert.ok(accepted >= 5, `the sample contains valid owners (${accepted})`)
    assert.ok(owners.length - accepted >= 5000, 'and mostly invalid ones')
  })
})
