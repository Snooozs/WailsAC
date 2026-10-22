// The real Lua scripts of apps/ingress-api/src/socket-ownership.ts (the lease that decides which ingress instance owns a
// license's FiveM socket), executed by a real redis-server. The Panel's unit test uses a JavaScript fake that matches on
// the script text.
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { load, redisAvailable, snapshot, sleep, hex } from './support.mjs'
import { startTempRedis } from '../src/redis-server.mjs'

const skip = !redisAvailable() && 'no local redis-server'

describe('socket-ownership.ts against a real Redis', { skip }, () => {
  let server, redis, so, types
  const bootA = hex('a'), bootB = hex('b')
  const token = (n) => String(n).padStart(64, '0')

  before(async () => {
    server = await startTempRedis()
    redis = await server.open()
    so = await load('socket-ownership.ts')
    types = await import('../../../tools/load-panel-module.mjs').then((m) => m.importPanelModule('Panel/packages/types/src/index.ts'))
  })
  after(() => server.stop())

  it('acquire: lease, boot id and generation counter; the owner value is "<generation>:<token>"', async () => {
    await redis.flushall()
    const owned = await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1), 5000)
    assert.equal(owned.generation, '1')
    assert.equal(owned.ownerToken, token(1))
    assert.equal(owned.value, `1:${token(1)}`)
    const state = await snapshot(redis)
    assert.deepEqual(Object.keys(state).sort(), [types.ingressSocketOwnerGenerationKey('lic-1'), types.ingressSocketOwnerKey('lic-1'), so.ingressSocketBootKey('lic-1')].sort())
    const lease = state[types.ingressSocketOwnerKey('lic-1')], boot = state[so.ingressSocketBootKey('lic-1')], generation = state[types.ingressSocketOwnerGenerationKey('lic-1')]
    assert.equal(lease.value, owned.value)
    assert.equal(boot.value, bootA)
    assert.ok(lease.pttl > 4000 && lease.pttl <= 5000 && boot.pttl > 4000 && boot.pttl <= 5000, 'both expire with the lease')
    assert.equal(generation.value, '1')
    assert.equal(generation.pttl, -1, 'LEDGER: the generation counter never expires (one key per license that ever connected)')
  })

  it('without an explicit lifetime a lease lasts the module default of 15 s', async () => {
    await redis.flushall()
    await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1))
    assert.equal(so.SOCKET_OWNERSHIP_LEASE_TTL_MS, 15_000)
    const lease = await redis.pttl(types.ingressSocketOwnerKey('lic-1'))
    assert.ok(lease > 14_000 && lease <= 15_000)
    assert.equal(await redis.get(so.ingressSocketBootKey('lic-1')), bootA)
  })

  it('the same boot may take over its own lease: the generation grows and the takeover is published', async () => {
    await redis.flushall()
    const subscriber = await server.open()
    const seen = []
    await subscriber.subscribe([types.ingressSocketOwnerTakeoverChannel('lic-1')], (channel, message) => seen.push([channel, message]))
    const first = await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1), 5000)
    const second = await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(2), 5000)
    assert.equal(first.generation, '1')
    assert.equal(second.generation, '2')
    await sleep(50)
    assert.deepEqual(seen, [[types.ingressSocketOwnerTakeoverChannel('lic-1'), first.value], [types.ingressSocketOwnerTakeoverChannel('lic-1'), second.value]])
    assert.equal(await so.isSocketOwnershipCurrent(redis, first), false)
    assert.equal(await so.isSocketOwnershipCurrent(redis, second), true)
    subscriber.close()
  })

  it('another boot cannot take a live lease; after the lease expired it can, and the generation continues', async () => {
    await redis.flushall()
    await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1), 5000)
    await assert.rejects(so.acquireSocketOwnership(redis, 'lic-1', bootB, token(2), 5000), /concurrent_boot_active/)
    assert.equal(await redis.get(types.ingressSocketOwnerKey('lic-1')), `1:${token(1)}`, 'the refused attempt changed nothing')
    assert.equal(await redis.get(types.ingressSocketOwnerGenerationKey('lic-1')), '1', 'and did not burn a generation')
    await redis.pexpire(types.ingressSocketOwnerKey('lic-1'), 1)
    await redis.pexpire(so.ingressSocketBootKey('lic-1'), 1)
    await sleep(20)
    const next = await so.acquireSocketOwnership(redis, 'lic-1', bootB, token(3), 5000)
    assert.equal(next.generation, '2')
  })

  it('a lease whose boot key is gone is not taken over by the same boot either (it counts as another boot)', async () => {
    await redis.flushall()
    await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1), 5000)
    await redis.del(so.ingressSocketBootKey('lic-1'))
    await assert.rejects(so.acquireSocketOwnership(redis, 'lic-1', bootA, token(2), 5000), /concurrent_boot_active/)
  })

  it('renew extends lease and boot key for the current owner only', async () => {
    await redis.flushall()
    const owned = await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1), 2000)
    await redis.pexpire(types.ingressSocketOwnerKey('lic-1'), 500)
    await redis.pexpire(so.ingressSocketBootKey('lic-1'), 500)
    assert.equal(await so.renewSocketOwnership(redis, owned, 9000), true)
    assert.ok((await redis.pttl(types.ingressSocketOwnerKey('lic-1'))) > 8000)
    assert.ok((await redis.pttl(so.ingressSocketBootKey('lic-1'))) > 8000)
    const newer = await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(2), 5000)
    assert.equal(await so.renewSocketOwnership(redis, owned, 9000), false, 'a replaced owner cannot renew')
    assert.equal(await so.renewSocketOwnership(redis, { ...newer, bootId: bootB }, 9000), false, 'nor the right token with the wrong boot')
    assert.ok((await redis.pttl(types.ingressSocketOwnerKey('lic-1'))) <= 5000, 'the refused renewals extended nothing')
  })

  it('renew after the lease expired fails and creates no key', async () => {
    await redis.flushall()
    const owned = await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1), 1000)
    await redis.pexpire(types.ingressSocketOwnerKey('lic-1'), 1)
    await redis.pexpire(so.ingressSocketBootKey('lic-1'), 1)
    await sleep(20)
    assert.equal(await so.renewSocketOwnership(redis, owned, 9000), false)
    assert.deepEqual(Object.keys(await snapshot(redis)), [types.ingressSocketOwnerGenerationKey('lic-1')])
  })

  it('release removes lease and boot key for the current owner; a stale owner releases nothing', async () => {
    await redis.flushall()
    const old = await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1), 5000)
    const current = await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(2), 5000)
    assert.equal(await so.releaseSocketOwnership(redis, old), false)
    assert.equal(await so.releaseSocketOwnership(redis, { ...current, bootId: bootB }), false, 'the right owner value with the wrong boot releases nothing')
    assert.equal(await redis.dbsize() >= 3, true, 'lease, boot key and generation are all still there')
    assert.equal(await so.isSocketOwnershipCurrent(redis, current), true, 'the stale release left the new owner alone')
    assert.equal(await so.releaseSocketOwnership(redis, current), true)
    assert.deepEqual(Object.keys(await snapshot(redis)), [types.ingressSocketOwnerGenerationKey('lic-1')])
    assert.equal(await so.releaseSocketOwnership(redis, current), false, 'releasing twice is a no-op')
  })

  it('publishIfSocketOwnerCurrent reaches subscribers for the current owner and nobody for a stale one', async () => {
    await redis.flushall()
    const subscriber = await server.open()
    const got = []
    await subscriber.subscribe(['downstream-test'], (channel, message) => got.push(message))
    const old = await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1), 5000)
    const current = await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(2), 5000)
    assert.equal(await so.publishIfSocketOwnerCurrent(redis, current, 'downstream-test', 'hello'), 1, 'the number of subscribers that received it')
    assert.equal(await so.publishIfSocketOwnerCurrent(redis, old, 'downstream-test', 'stale'), 0)
    await sleep(50)
    assert.deepEqual(got, ['hello'])
    subscriber.close()
  })

  it('20 parallel acquires by one boot end with 20 distinct generations and the last writer as owner', async () => {
    await redis.flushall()
    const clients = await Promise.all(Array.from({ length: 5 }, () => server.open()))
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => so.acquireSocketOwnership(clients[i % 5], 'lic-1', bootA, token(i + 1), 5000)))
    assert.deepEqual(results.map((r) => Number(r.generation)).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1))
    const currentValue = await redis.get(types.ingressSocketOwnerKey('lic-1'))
    assert.equal(results.filter((r) => r.value === currentValue).length, 1, 'exactly one of them is still the owner')
    assert.equal(Number(currentValue.split(':')[0]), 20, 'and it is the one with the highest generation')
  })

  it('20 parallel acquires by two different boots: exactly the first boot to arrive wins every time, the other boot gets only refusals', async () => {
    await redis.flushall()
    const clients = await Promise.all(Array.from({ length: 5 }, () => server.open()))
    const outcomes = await Promise.all(Array.from({ length: 20 }, (_, i) => so.acquireSocketOwnership(clients[i % 5], 'lic-1', i % 2 ? bootA : bootB, token(i + 1), 5000).then(() => (i % 2 ? 'A' : 'B'), () => 'refused')))
    const winners = new Set(outcomes.filter((o) => o !== 'refused'))
    assert.equal(winners.size, 1, `only one boot ever holds the lease, saw ${[...winners]}`)
    assert.ok(outcomes.filter((o) => o === 'refused').length >= 1)
    const boot = await redis.get(so.ingressSocketBootKey('lic-1'))
    assert.equal(boot, winners.has('A') ? bootA : bootB)
  })

  it('license ids are isolated from each other', async () => {
    await redis.flushall()
    const a = await so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1), 5000)
    const b = await so.acquireSocketOwnership(redis, 'lic-2', bootB, token(2), 5000)
    assert.equal(a.generation, '1'); assert.equal(b.generation, '1')
    assert.equal(await so.releaseSocketOwnership(redis, a), true)
    assert.equal(await so.isSocketOwnershipCurrent(redis, b), true)
  })

  it('invalid requests are refused before Redis is touched', async () => {
    await redis.flushall()
    await assert.rejects(so.acquireSocketOwnership(redis, 'bad id!', bootA, token(1), 5000), /invalid_socket_ownership_request|invalid_downstream_license_id/)
    await assert.rejects(so.acquireSocketOwnership(redis, 'lic-1', 'xyz', token(1), 5000), /invalid_socket_ownership_request/)
    await assert.rejects(so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1), 999), /invalid_socket_ownership_request/)
    await assert.rejects(so.acquireSocketOwnership(redis, 'lic-1', bootA, token(1), 120_001), /invalid_socket_ownership_request/)
    assert.equal(await redis.dbsize(), 0)
  })

  it('cluster: the lease and generation keys share a hash slot, the boot key does not, so acquire fails with CROSSSLOT in a cluster', async () => {
    const cluster = await startTempRedis({ extraArgs: ['--cluster-enabled', 'yes', '--cluster-config-file', 'nodes.conf'] })
    try {
      const c = await cluster.open()
      await c.call('CLUSTER', 'ADDSLOTSRANGE', 0, 16383)
      for (let i = 0; i < 50 && !/cluster_state:ok/.test(await c.call('CLUSTER', 'INFO')); i += 1) await sleep(100)
      const slot = (key) => c.call('CLUSTER', 'KEYSLOT', key)
      assert.equal(await slot(types.ingressSocketOwnerKey('lic-1')), await slot(types.ingressSocketOwnerGenerationKey('lic-1')), 'the {licenseId} hash tag was meant to keep the keys of one license together')
      assert.notEqual(await slot(so.ingressSocketBootKey('lic-1')), await slot(types.ingressSocketOwnerKey('lic-1')), 'the boot key has no hash tag')
      assert.equal(await c.eval('return 1', 2, '{x}a', '{x}b'), 1, 'control: a script over keys of one slot runs in this cluster')
      await assert.rejects(so.acquireSocketOwnership(c, 'lic-1', bootA, token(1), 5000), /CROSSSLOT/)
    } finally { cluster.stop() }
  })
})
