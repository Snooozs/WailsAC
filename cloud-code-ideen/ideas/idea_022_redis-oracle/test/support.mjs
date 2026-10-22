import { importPanelModule } from '../../../tools/load-panel-module.mjs'
import { startTempRedis, redisAvailable } from '../src/redis-server.mjs'

export { redisAvailable }
// INGRESS_SRC lets the mutation harness point the same tests at a changed copy of the ingress-api sources.
export const INGRESS = process.env.INGRESS_SRC ?? 'Panel/apps/ingress-api/src'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const hex = (ch, n = 64) => ch.repeat(n)

// 'maxmind' is not installed here; the geo readers are replaced by test readers, so the stub is never asked for data.
const STUBS = { maxmind: 'export class Reader { constructor() { throw new Error("maxmind stub: the readers are replaced in the tests") } }' }
export const load = (file) => importPanelModule(`${INGRESS}/${file}`, { stubs: STUBS })

export async function withRedis(fn, options) {
  const server = await startTempRedis(options)
  try { return await fn(server) } finally { server.stop() }
}

// Every key with its type, PTTL and (for strings) value, as one object: the ledger of what a scenario left behind.
export async function snapshot(redis) {
  const out = {}
  for (const key of (await redis.keys('*')).sort()) {
    const type = await redis.type(key)
    const pttl = await redis.pttl(key)
    let value
    if (type === 'string') value = await redis.get(key)
    else if (type === 'hash') value = await redis.hgetall(key)
    else if (type === 'zset') value = await redis.call('ZRANGE', key, 0, -1, 'WITHSCORES')
    out[key] = { type, pttl, value }
  }
  return out
}
