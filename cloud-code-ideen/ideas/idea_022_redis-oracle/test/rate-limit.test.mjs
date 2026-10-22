// apps/ingress-api/src/redis-rate-limit.ts: the fixed-window script that guards POST /auth, run by a real Redis.
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { load, redisAvailable, sleep } from './support.mjs'
import { startTempRedis } from '../src/redis-server.mjs'

const skip = !redisAvailable() && 'no local redis-server'

describe('redis-rate-limit.ts against a real Redis', { skip }, () => {
  let server, redis, rl
  before(async () => { server = await startTempRedis(); redis = await server.open(); rl = await load('redis-rate-limit.ts') })
  after(() => server.stop())

  it('counts hits, allows up to the limit and reports what is left', async () => {
    await redis.flushall()
    const seen = []
    for (let i = 0; i < 7; i += 1) seen.push(await rl.consumeRedisFixedWindow(redis, 'k', 5, 60_000))
    assert.deepEqual(seen.map((r) => r.allowed), [true, true, true, true, true, false, false])
    assert.deepEqual(seen.map((r) => r.remaining), [4, 3, 2, 1, 0, 0, 0])
  })

  it('the window starts at the first hit and later hits do not extend it', async () => {
    await redis.flushall()
    await rl.consumeRedisFixedWindow(redis, 'k', 5, 10_000)
    const first = await redis.pttl('k')
    assert.ok(first > 9_000 && first <= 10_000)
    await sleep(300)
    await rl.consumeRedisFixedWindow(redis, 'k', 5, 10_000)
    const second = await redis.pttl('k')
    assert.ok(second < first - 200, `not renewed: ${first} then ${second}`)
  })

  it('retryAfter is the remaining life of the window, at least 1 s and at most the window', async () => {
    await redis.flushall()
    for (let i = 0; i < 3; i += 1) await rl.consumeRedisFixedWindow(redis, 'k', 2, 20_000)
    const blocked = await rl.consumeRedisFixedWindow(redis, 'k', 2, 20_000)
    assert.equal(blocked.allowed, false)
    assert.ok(blocked.retryAfterMs > 18_000 && blocked.retryAfterMs <= 20_000)
    await redis.pexpire('k', 100)
    assert.equal((await rl.consumeRedisFixedWindow(redis, 'k', 2, 20_000)).retryAfterMs, 1000, 'a nearly finished window still says 1 s')
  })

  it('the window really ends: the key is gone and the counter starts over', async () => {
    await redis.flushall()
    for (let i = 0; i < 3; i += 1) await rl.consumeRedisFixedWindow(redis, 'k', 2, 1000)
    await sleep(1100)
    assert.equal(await redis.get('k'), null)
    assert.deepEqual(await rl.consumeRedisFixedWindow(redis, 'k', 2, 1000), { allowed: true, remaining: 1, retryAfterMs: 1000 })
  })

  it('100 parallel hits on one key with limit 10 allow exactly 10', async () => {
    await redis.flushall()
    const clients = await Promise.all(Array.from({ length: 10 }, () => server.open()))
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) => rl.consumeRedisFixedWindow(clients[i % 10], 'k', 10, 60_000)))
    assert.equal(results.filter((r) => r.allowed).length, 10)
    assert.equal(await redis.get('k'), '100')
  })

  it('keys are independent, and every key it creates has a lifetime', async () => {
    await redis.flushall()
    for (const key of ['a', 'b', 'c']) await rl.consumeRedisFixedWindow(redis, key, 1, 30_000)
    for (const key of ['a', 'b', 'c']) assert.ok(await redis.pttl(key) > 0)
    assert.equal((await rl.consumeRedisFixedWindow(redis, 'd', 1, 30_000)).allowed, true)
  })

  it('refuses a malformed request before Redis sees it', async () => {
    await redis.flushall()
    for (const [key, limit, windowMs] of [['', 5, 60_000], ['k', 0, 60_000], ['k', 1.5, 60_000], ['k', 5, 999], ['k', 5, Number.NaN]]) {
      await assert.rejects(rl.consumeRedisFixedWindow(redis, key, limit, windowMs), /invalid_redis_rate_limit_request/)
    }
    assert.equal(await redis.dbsize(), 0)
  })

  it('LATENT: a counter key that has lost its lifetime is never reset, the caller stays limited for good (unreachable through the script itself; it needs an outside write)', async () => {
    await redis.flushall()
    await redis.set('k', '1') // what a stray SET or a PERSIST would leave behind
    for (let i = 0; i < 4; i += 1) await rl.consumeRedisFixedWindow(redis, 'k', 3, 1000)
    assert.equal(await redis.pttl('k'), -1)
    await sleep(1100)
    const blocked = await rl.consumeRedisFixedWindow(redis, 'k', 3, 1000)
    assert.equal(blocked.allowed, false, 'the window never ends')
    assert.equal(blocked.retryAfterMs, 1000, 'and the answer still claims retry in one window')
  })
})
