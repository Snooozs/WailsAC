// A small RESP2 client over a unix socket, with the part of the ioredis surface the Panel's Redis code calls
// (eval, get, set with EX/PX, del, hset/hget/hgetall, expire/pexpire/ttl/pttl, zadd/zrangebyscore/zremrangebyscore,
// multi().exec(), publish, keys). ioredis is not installed here; the point is that the Panel's own Lua scripts and
// commands reach a REAL redis-server. Replies: simple string -> string, integer -> number, bulk -> string (null stays
// null), array -> array, error -> rejected promise, like ioredis.
import { connect } from 'node:net'

class Parser {
  constructor() { this.buffer = Buffer.alloc(0) }
  push(chunk) { this.buffer = Buffer.concat([this.buffer, chunk]) }
  // Returns { value } or null when the buffer holds no complete reply yet.
  next() {
    const parsed = this.#read(0)
    if (!parsed) return null
    this.buffer = this.buffer.subarray(parsed.end)
    return { value: parsed.value }
  }
  #line(at) {
    const end = this.buffer.indexOf('\r\n', at)
    return end === -1 ? null : { text: this.buffer.toString('utf8', at, end), end: end + 2 }
  }
  #read(at) {
    if (at >= this.buffer.length) return null
    const type = String.fromCharCode(this.buffer[at])
    const line = this.#line(at + 1)
    if (!line) return null
    if (type === '+') return { value: line.text, end: line.end }
    if (type === '-') return { value: new Error(line.text), end: line.end }
    if (type === ':') return { value: Number(line.text), end: line.end }
    if (type === '$') {
      const length = Number(line.text)
      if (length === -1) return { value: null, end: line.end }
      if (this.buffer.length < line.end + length + 2) return null
      return { value: this.buffer.toString('utf8', line.end, line.end + length), end: line.end + length + 2 }
    }
    if (type === '*') {
      const count = Number(line.text)
      if (count === -1) return { value: null, end: line.end }
      const items = []
      let cursor = line.end
      for (let i = 0; i < count; i += 1) {
        const item = this.#read(cursor)
        if (!item) return null
        items.push(item.value)
        cursor = item.end
      }
      return { value: items, end: cursor }
    }
    throw new Error(`unexpected RESP type ${JSON.stringify(type)}`)
  }
}

const encode = (args) => {
  const parts = [`*${args.length}\r\n`]
  for (const arg of args) {
    const buffer = Buffer.isBuffer(arg) ? arg : Buffer.from(String(arg), 'utf8')
    parts.push(`$${buffer.length}\r\n`, buffer, '\r\n')
  }
  return Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))))
}

export class Resp {
  constructor(socketPath) {
    this.socketPath = socketPath
    this.parser = new Parser()
    this.waiting = []
    this.onPush = null
    this.commandLog = null
  }

  async open() {
    this.socket = connect({ path: this.socketPath })
    await new Promise((resolve, reject) => { this.socket.once('connect', resolve); this.socket.once('error', reject) })
    this.socket.on('data', (chunk) => {
      this.parser.push(chunk)
      for (let reply = this.parser.next(); reply; reply = this.parser.next()) this.#deliver(reply.value)
    })
    this.socket.on('error', (error) => { for (const w of this.waiting.splice(0)) w.reject(error) })
    // Any other ioredis method name (hdel, hlen, hexists, hsetnx, zrem, zremrangebyrank, ...) is the same command.
    return new Proxy(this, {
      get: (target, name, receiver) => (name in target || typeof name !== 'string' || name === 'then'
        ? Reflect.get(target, name, receiver)
        : (...args) => target.call(name.toUpperCase(), ...args)),
    })
  }

  #deliver(value) {
    if (this.onPush && Array.isArray(value) && ['message', 'subscribe', 'unsubscribe'].includes(value[0])) {
      this.onPush(value)
      return
    }
    const waiter = this.waiting.shift()
    if (!waiter) throw new Error(`unsolicited reply ${JSON.stringify(value)}`)
    if (value instanceof Error) waiter.reject(value)
    else waiter.resolve(value)
  }

  call(...args) {
    this.commandLog?.push(args.map(String))
    return new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject })
      this.socket.write(encode(args))
    })
  }

  // ioredis-shaped calls (only those the Panel's modules make).
  eval(script, keyCount, ...args) { return this.call('EVAL', script, keyCount, ...args) }
  get(key) { return this.call('GET', key) }
  set(key, value, ...options) { return this.call('SET', key, value, ...options) }
  del(...keys) { return this.call('DEL', ...keys) }
  hset(key, field, value) { return this.call('HSET', key, field, value) }
  hget(key, field) { return this.call('HGET', key, field) }
  async hgetall(key) {
    const flat = await this.call('HGETALL', key)
    const out = {}
    for (let i = 0; i < flat.length; i += 2) out[flat[i]] = flat[i + 1]
    return out
  }
  expire(key, seconds) { return this.call('EXPIRE', key, seconds) }
  pexpire(key, millis) { return this.call('PEXPIRE', key, millis) }
  ttl(key) { return this.call('TTL', key) }
  pttl(key) { return this.call('PTTL', key) }
  zadd(key, score, member) { return this.call('ZADD', key, score, member) }
  zrangebyscore(key, min, max) { return this.call('ZRANGEBYSCORE', key, min, max) }
  zremrangebyscore(key, min, max) { return this.call('ZREMRANGEBYSCORE', key, min, max) }
  publish(channel, message) { return this.call('PUBLISH', channel, message) }
  keys(pattern = '*') { return this.call('KEYS', pattern) }
  type(key) { return this.call('TYPE', key) }
  dbsize() { return this.call('DBSIZE') }
  flushall() { return this.call('FLUSHALL') }

  multi() {
    const queued = []
    const client = this
    const chain = new Proxy({}, {
      get(_, name) {
        if (name === 'exec') {
          return async () => {
            await client.call('MULTI')
            const replies = []
            for (const args of queued) replies.push(client.call(...args).then((r) => [null, r], (e) => [e, null]))
            const results = await client.call('EXEC')
            for (const r of replies) await r
            return results.map((r) => (r instanceof Error ? [r, null] : [null, r]))
          }
        }
        return (...args) => { queued.push([String(name).toUpperCase(), ...args]); return chain }
      },
    })
    return chain
  }

  // A connection in subscriber mode: every message is passed to onMessage(channel, message).
  async subscribe(channels, onMessage) {
    this.onPush = (value) => { if (value[0] === 'message') onMessage(value[1], value[2]) }
    let confirmed = 0
    const done = new Promise((resolve) => {
      const previous = this.onPush
      this.onPush = (value) => {
        if (value[0] === 'subscribe' && ++confirmed === channels.length) resolve()
        previous(value)
      }
    })
    this.socket.write(encode(['SUBSCRIBE', ...channels]))
    await done
  }

  close() { this.socket?.destroy() }
}
