// apps/ingress-api/src/globe-store.ts against a real Redis: what the Globe page leaves in Redis, for how long, and whether an IP
// can be found in it. The GeoIP reader and the VPN lookup are replaced (no database file, no network); everything else is the
// Panel's own code and a real redis-server.
import { createHash } from 'node:crypto'
import { after, before, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { importPanelModule } from '../../../tools/load-panel-module.mjs'
import { load, redisAvailable, snapshot, sleep } from './support.mjs'
import { startTempRedis } from '../src/redis-server.mjs'

const skip = !redisAvailable() && 'no local redis-server'
const IP = '203.0.113.77'
const BERLIN = { country_code: 'DE', latitude: 52.52, longitude: 13.405 }

describe('globe-store.ts against a real Redis', { skip }, () => {
  let server, redis, gs, geo, types
  const realFetch = globalThis.fetch
  let vpnAnswer = 'Y'
  const fetched = []

  before(async () => {
    server = await startTempRedis()
    redis = await server.open()
    gs = await load('globe-store.ts')
    geo = await load('lib/geo.ts')
    types = await importPanelModule('Panel/packages/types/src/index.ts')
    globalThis.fetch = async (url) => {
      fetched.push(String(url))
      if (!String(url).startsWith('https://blackbox.ipinfo.app/lookup/')) throw new Error(`unexpected network call ${url}`)
      return { status: 200, text: async () => vpnAnswer }
    }
  })
  after(() => { globalThis.fetch = realFetch; server.stop() })
  beforeEach(async () => {
    await redis.flushall()
    vpnAnswer = 'Y'
    fetched.length = 0
    geo.setGeoReadersForTests({ v4: { get: () => BERLIN }, v6: { get: () => BERLIN } })
  })

  const roster = (ip = IP) => [{ type: 'IP', value: `ip:${ip}` }, { type: 'steam', value: 'steam:1' }]
  const vpnCacheKey = (ip) => `globe:vpn:${createHash('sha256').update(ip).digest('hex').slice(0, 32)}`

  it('stores country and a blurred point per player with a 24 h lifetime; the point is within the blur radius', async () => {
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster(), 1_700_000_000_000)
    const state = await snapshot(redis)
    const geoEntry = state[types.globeGeoKey('lic-1')]
    assert.equal(geoEntry.type, 'hash')
    assert.ok(geoEntry.pttl > 86_399_000 && geoEntry.pttl <= 86_400_000)
    const record = JSON.parse(geoEntry.value['p-1'])
    assert.deepEqual(Object.keys(record).sort(), ['c', 'la', 'lo', 't'])
    assert.equal(record.c, 'DE')
    assert.equal(record.t, 1_700_000_000_000)
    const km = Math.hypot((record.la - 52.52) * 111.32, (record.lo - 13.405) * 111.32 * Math.cos(52.52 * Math.PI / 180))
    assert.ok(km <= types.GLOBE_BLUR_OFFSET_KM + 0.05, `${km} km from the real point, limit ${types.GLOBE_BLUR_OFFSET_KM}`)
    assert.ok(km > 0, 'and it is not the exact point')
  })

  it('the blurred point is deterministic: re-joining never produces a second sample that could be averaged', async () => {
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster(), 1)
    const first = JSON.parse((await redis.hgetall(types.globeGeoKey('lic-1')))['p-1'])
    await redis.flushall()
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster(), 2)
    const second = JSON.parse((await redis.hgetall(types.globeGeoKey('lic-1')))['p-1'])
    assert.deepEqual([first.la, first.lo], [second.la, second.lo])
  })

  it('no key name, field or value in all of Redis contains the IP (neither plain, nor with the ip: prefix, nor as a number)', async () => {
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster(), 1)
    await sleep(80)
    const all = JSON.stringify(await snapshot(redis))
    for (const needle of [IP, `ip:${IP}`, '203.0.113', '3410899277']) assert.ok(!all.includes(needle), `found ${needle}`)
    assert.ok(await redis.get(vpnCacheKey(IP)), 'the VPN answer is cached under a digest of the address instead')
  })

  it('LEDGER: the digest in the VPN cache key is a truncated SHA-256 of the address, which can be inverted by enumeration', async () => {
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster(), 1)
    await sleep(80)
    const [key] = (await redis.keys('globe:vpn:*'))
    assert.equal(key, vpnCacheKey(IP))
    // Brute force over the /16 that contains the address: 65,536 hashes. The whole IPv4 space is 65,536 times that.
    const target = key.slice('globe:vpn:'.length)
    const started = process.hrtime.bigint()
    let found = null
    for (let c = 0; c < 256 && !found; c += 1) {
      for (let d = 0; d < 256; d += 1) {
        const candidate = `203.0.${c}.${d}`
        if (createHash('sha256').update(candidate).digest('hex').slice(0, 32) === target) { found = candidate; break }
      }
    }
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6
    assert.equal(found, IP)
    process.stdout.write(`# measured: ${Math.round(65_536 / elapsedMs * 1000).toLocaleString('en')} SHA-256/s on one core in Node; full IPv4 space extrapolates to ~${Math.round(2 ** 32 / (65_536 / elapsedMs * 1000) / 60)} min on one core (extrapolation, not measured)\n`)
  })

  it('the VPN verdict is written next to the geo record and cached for 6 h, once per address', async () => {
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster(), 1)
    await sleep(80)
    assert.equal(await redis.hget(types.globeVpnKey('lic-1'), 'p-1'), '1')
    const cache = (await snapshot(redis))[vpnCacheKey(IP)]
    assert.equal(cache.value, '1')
    assert.ok(cache.pttl > 21_590_000 && cache.pttl <= 21_600_000)
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-2', roster(), 2)
    await sleep(80)
    assert.equal(fetched.length, 1, 'the second player behind the same address is answered from the cache')
    assert.equal(await redis.hget(types.globeVpnKey('lic-1'), 'p-2'), '1')
  })

  it('an answer that is neither Y nor N, or a failing lookup, leaves the verdict unknown', async () => {
    vpnAnswer = 'maybe'
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster(), 1)
    await sleep(80)
    assert.equal(await redis.hget(types.globeVpnKey('lic-1'), 'p-1'), null)
    assert.equal(await redis.get(vpnCacheKey(IP)), null)
  })

  it('an address that cannot be placed removes the earlier point and VPN verdict of that player', async () => {
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster(), 1)
    await sleep(80)
    geo.setGeoReadersForTests({ v4: { get: () => null }, v6: { get: () => null } })
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster('198.51.100.5'), 2)
    assert.equal(await redis.hget(types.globeGeoKey('lic-1'), 'p-1'), null)
    assert.equal(await redis.hget(types.globeVpnKey('lic-1'), 'p-1'), null)
  })

  it('a new address whose VPN answer is unknown removes the verdict of the player\'s earlier address', async () => {
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster('198.51.100.1'), 1)
    await sleep(80)
    assert.equal(await redis.hget(types.globeVpnKey('lic-1'), 'p-1'), '1')
    vpnAnswer = 'maybe'
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster('198.51.100.2'), 2)
    await sleep(80)
    assert.equal(await redis.hget(types.globeVpnKey('lic-1'), 'p-1'), null, 'the old verdict does not carry over to the new address')
  })

  it('an address the database knows only by country writes no point and removes the earlier one', async () => {
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster('198.51.100.1'), 1)
    geo.setGeoReadersForTests({ v4: { get: () => ({ country_code: 'DE' }) }, v6: { get: () => ({ country_code: 'DE' }) } })
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', roster('198.51.100.2'), 2)
    assert.equal(await redis.hget(types.globeGeoKey('lic-1'), 'p-1'), null)
  })

  it('a roster without an IP identifier writes nothing at all', async () => {
    await gs.recordPlayerGeo(redis, 'lic-1', 'p-1', [{ type: 'steam', value: 'steam:1' }], 1)
    assert.equal(await redis.dbsize(), 0)
  })

  it('F-035 executed: the 24 h lifetime sits on the whole hash and every write renews it, so the record of a player who left stays as long as anyone keeps joining', async () => {
    const key = types.globeGeoKey('lic-1')
    await gs.recordPlayerGeo(redis, 'lic-1', 'left-long-ago', roster('198.51.100.1'), 1_700_000_000_000)
    // 23 h later, simulated by shortening the lifetime to the hour that would be left:
    await redis.pexpire(key, 3_600_000)
    await gs.recordPlayerGeo(redis, 'lic-1', 'joined-now', roster('198.51.100.2'), 1_700_000_000_000 + 23 * 3_600_000)
    assert.ok((await redis.pttl(key)) > 86_399_000, 'the whole hash is back to a full day')
    assert.ok(await redis.hget(key, 'left-long-ago'), 'and the earlier player is still in it')
    assert.equal(JSON.parse(await redis.hget(key, 'left-long-ago')).t, 1_700_000_000_000, 'with the time it was written, 23 hours before')
  })

  it('the geo hash stops accepting new players at 4096 fields but still updates the ones it has', async () => {
    const key = types.globeGeoKey('lic-1')
    const multi = redis.multi()
    for (let i = 0; i < 4096; i += 1) multi.hset(key, `old-${i}`, '{}')
    await multi.exec()
    await gs.recordPlayerGeo(redis, 'lic-1', 'new', roster(), 1)
    assert.equal(await redis.hexists(key, 'new'), 0)
    await gs.recordPlayerGeo(redis, 'lic-1', 'old-5', roster(), 1)
    assert.equal(JSON.parse(await redis.hget(key, 'old-5')).c, 'DE')
    assert.equal(await redis.hlen(key), 4096)
  })

  describe('recent joins', () => {
    const conn = (epoch = 1, bootId = 'b'.repeat(64)) => ({ epoch, bootId })

    it('adds one member per join with the window as lifetime base, the seen hash with 48 h, and ignores the same connection seen again', async () => {
      const now = 1_700_000_000_000
      await gs.recordGlobeJoin(redis, 'lic-1', 'p-1', 'Alice', conn(), now)
      await gs.recordGlobeJoin(redis, 'lic-1', 'p-1', 'Alice', conn(), now + 5000)
      const state = await snapshot(redis)
      const joins = state[types.globeJoinsKey('lic-1')]
      assert.equal(joins.type, 'zset')
      assert.equal(joins.value.length / 2, 1, 'one member, not two')
      assert.equal(joins.value[1], String(now), 'and it keeps the first join time')
      assert.ok(joins.pttl > types.GLOBE_RECENT_JOIN_WINDOW_MS * 2 - 2000 && joins.pttl <= types.GLOBE_RECENT_JOIN_WINDOW_MS * 2)
      const seen = state[types.globeSeenKey('lic-1')]
      assert.ok(seen.pttl > 172_790_000 && seen.pttl <= 172_800_000)
      assert.equal(Object.keys(seen.value).length, 1)
    })

    it('a new connection of the same player replaces the earlier entry', async () => {
      const now = 1_700_000_000_000
      await gs.recordGlobeJoin(redis, 'lic-1', 'p-1', 'Alice', conn(1), now)
      await gs.recordGlobeJoin(redis, 'lic-1', 'p-1', 'Alice', conn(2), now + 60_000)
      const members = await redis.call('ZRANGE', types.globeJoinsKey('lic-1'), 0, -1)
      assert.equal(members.length, 1)
      assert.equal(JSON.parse(members[0]).e, 2)
    })

    it('entries older than the window are pruned by the next join', async () => {
      const now = 1_700_000_000_000
      await gs.recordGlobeJoin(redis, 'lic-1', 'p-1', 'Alice', conn(), now)
      await gs.recordGlobeJoin(redis, 'lic-1', 'p-2', 'Bob', conn(), now + types.GLOBE_RECENT_JOIN_WINDOW_MS + 1000)
      const members = await redis.call('ZRANGE', types.globeJoinsKey('lic-1'), 0, -1)
      assert.deepEqual(members.map((m) => JSON.parse(m).l), ['p-2'])
    })

    it('keeps the 1024 newest entries when the set grows past that', async () => {
      const now = 1_700_000_000_000
      for (let i = 0; i < 1030; i += 1) await gs.recordGlobeJoin(redis, 'lic-1', `p-${i}`, `n${i}`, conn(i + 1), now + i)
      assert.equal(await redis.call('ZCARD', types.globeJoinsKey('lic-1')), 1024)
      const oldest = await redis.call('ZRANGE', types.globeJoinsKey('lic-1'), 0, 0)
      assert.equal(JSON.parse(oldest[0]).l, 'p-6')
    })

    it('stores the player name cut to 64 characters, and nothing else about the player', async () => {
      await gs.recordGlobeJoin(redis, 'lic-1', 'p-1', 'x'.repeat(200), conn(), 1_700_000_000_000)
      const [member] = await redis.call('ZRANGE', types.globeJoinsKey('lic-1'), 0, -1)
      const entry = JSON.parse(member)
      assert.deepEqual(Object.keys(entry).sort(), ['b', 'e', 'l', 'n'])
      assert.equal(entry.n.length, 64)
    })

    it('the seen hash is emptied only when it grows past 8192, not at 8192', async () => {
      const key = types.globeSeenKey('lic-1')
      const bootId = 'b'.repeat(64)
      const multi = redis.multi()
      for (let i = 0; i < 8191; i += 1) multi.hset(key, `old-${i}|1|${bootId}`, '1')
      await multi.exec()
      await gs.recordGlobeJoin(redis, 'lic-1', 'p-new', 'Zed', conn(), 1_700_000_000_000)
      assert.equal(await redis.hlen(key), 8192, 'exactly at the cap nothing is dropped')
      await gs.recordGlobeJoin(redis, 'lic-1', 'p-newer', 'Yan', conn(), 1_700_000_001_000)
      assert.equal(await redis.hlen(key), 1, 'one more and the set starts over')
    })

    it('when the seen hash reaches 8192 fields it is emptied: every other connection is forgotten and would count as a new join when next seen', async () => {
      const key = types.globeSeenKey('lic-1')
      const bootId = 'b'.repeat(64)
      const multi = redis.multi()
      for (let i = 0; i < 8192; i += 1) multi.hset(key, `old-${i}|1|${bootId}`, '1')
      await multi.exec()
      await gs.recordGlobeJoin(redis, 'lic-1', 'old-7', 'Old', conn(1, bootId), 1_700_000_000_000)
      assert.equal(await redis.call('ZCARD', types.globeJoinsKey('lic-1')), 0, 'a connection that is remembered is not listed again')
      await gs.recordGlobeJoin(redis, 'lic-1', 'p-new', 'Zed', conn(), 1_700_000_001_000)
      assert.equal(await redis.hlen(key), 1, 'only the new connection is left')
      await gs.recordGlobeJoin(redis, 'lic-1', 'old-7', 'Old', conn(1, bootId), 1_700_000_002_000)
      const members = (await redis.call('ZRANGE', types.globeJoinsKey('lic-1'), 0, -1)).map((m) => JSON.parse(m).l).sort()
      assert.deepEqual(members, ['old-7', 'p-new'], 'a player who was online all along now appears as a recent join')
    })
  })
})
