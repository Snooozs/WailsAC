import { readFileSync, existsSync } from 'node:fs'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildLedger, renderLedger, scanScripts, scanSource } from '../src/ledger.mjs'
import { repoPath } from '../../../tools/load-panel-module.mjs'

const DOC = new URL('../REDIS-LEDGER.md', import.meta.url)

describe('the scanner (synthetic sources)', () => {
  it('flags a SET without a lifetime and accepts one with EX, PX and the setex form', () => {
    const rows = scanSource('x.ts', 'await redis.set("a", 1);\nawait redis.set("b", 1, "EX", 5);\nawait redis.set(`c:${id}`, 1, "PX", 5, "NX");\nawait redis.setex("d", 5, 1);\n')
    assert.deepEqual(rows.map((r) => [r.key, r.lifetime]), [['"a"', null], ['"b"', 'inline'], ['`c:${id}`', 'inline'], ['"d"', 'inline']])
  })
  it('accepts a hash write only when an expire on the same key follows', () => {
    const rows = scanSource('x.ts', 'await redis.hset(k1, f, v);\nawait redis.expire(k1, 60);\nawait redis.hset(k2, f, v);\nawait redis.expire(other, 60);\n')
    assert.deepEqual(rows.map((r) => [r.key, r.lifetime]), [['k1', 'followed'], ['k2', null]])
  })
  it('does not mistake the expire of one key for the lifetime of another that merely starts the same', () => {
    const rows = scanSource('x.ts', 'await redis.hset(key, f, v);\nawait redis.expire(keyOther, 60);\n')
    assert.deepEqual(rows.map((r) => r.lifetime), [null])
  })
  it('sees calls chained onto multi() and ignores Map.set and other receivers', () => {
    const rows = scanSource('x.ts', 'const cache = new Map();\ncache.set("m", 1);\nawait redis\n  .multi()\n  .set(k, v, "EX", 5)\n  .hset(idx, f, v)\n  .expire(idx, 5)\n  .exec();\n')
    assert.deepEqual(rows.map((r) => [r.command, r.key, r.lifetime]), [['set', 'k', 'inline'], ['hset', 'idx', 'followed']])
  })
  it('reads a Lua script and says whether it sets a lifetime', () => {
    const rows = scanScripts('x.ts', 'const A = `\nredis.call("SET", KEYS[1], ARGV[1])\n`;\nconst B = `\nredis.call("INCR", KEYS[1])\nredis.call("PEXPIRE", KEYS[1], ARGV[1])\n`;\nconst C = `\nreturn redis.call("GET", KEYS[1])\n`;\n')
    assert.deepEqual(rows.map((r) => [r.name, r.bounded]), [['A', false], ['B', true]])
  })
})

describe('key templates that two apps must spell the same', () => {
  // The live roster is written by ingress-api (handlers.ts, its own livePlayersKey) and read by three files of apps/server that repeat the template
  // by hand; the Globe and screenshot keys went through shared builders in @wails/types for exactly this reason.
  const normalized = (template) => template.replace(/\$\{[^}]+\}/g, '${id}')
  const templates = (file, pattern) => [...readFileSync(repoPath(file), 'utf8').matchAll(pattern)].map((m) => normalized(m[1]))
  it('the writer and the three readers of the live roster use one template', () => {
    const writer = templates('Panel/apps/ingress-api/src/handlers.ts', /function livePlayersKey\([^)]*\)[^{]*\{\s*return `([^`]+)`/g)
    assert.deepEqual(writer, ['license:${id}:live-players'])
    for (const file of ['Panel/apps/server/src/lib/live-player-target.ts', 'Panel/apps/server/src/routes/globe.ts', 'Panel/apps/server/src/routes/live-players.ts']) {
      assert.deepEqual(templates(file, /redis\.get\(`([^`]*live-players)`\)/g), writer, file)
    }
  })
  it('the matcher finds what it is meant to find (a renamed key in one reader would make the test above fail)', () => {
    assert.deepEqual([...'redis.get(`license:${license.id}:live-players`)'.matchAll(/redis\.get\(`([^`]*live-players)`\)/g)].map((m) => normalized(m[1])), ['license:${id}:live-players'])
    assert.deepEqual([...'redis.get(`license:${license.id}:liveplayers`)'.matchAll(/redis\.get\(`([^`]*live-players)`\)/g)], [])
  })
})

describe('the Panel as checked out', () => {
  const ledger = buildLedger(repoPath(''))

  it('every Redis write in ingress-api and server ends by itself', () => {
    const unbounded = ledger.calls.filter((c) => !c.lifetime).map((c) => `${c.file}:${c.line} ${c.receiver}.${c.command} ${c.key}`)
    assert.deepEqual(unbounded, [])
    assert.deepEqual(ledger.scripts.filter((s) => !s.bounded).map((s) => `${s.file}:${s.line} ${s.name}`), [])
  })
  it('finds the writes it is known to find (a scanner that finds nothing would also pass the test above)', () => {
    assert.ok(ledger.calls.length >= 17, `${ledger.calls.length} write calls`)
    assert.ok(ledger.scripts.length >= 4, `${ledger.scripts.length} scripts`)
    for (const needle of ['session-token.ts', 'socket-ownership.ts', 'redis-rate-limit.ts']) assert.ok(ledger.scripts.some((s) => s.file.endsWith(needle)), needle)
    for (const needle of ['globe-store.ts', 'handlers.ts', 'maintenance.ts', 'control-plane-crypto.ts', 'screenshots.ts', 'webrtc.ts']) assert.ok(ledger.calls.some((c) => c.file.endsWith(needle)), needle)
  })
  it('REDIS-LEDGER.md is the current output of the scanner (regenerate with `node bin/redis-ledger.mjs --write`)', () => {
    assert.ok(existsSync(DOC), 'the ledger document exists')
    assert.equal(readFileSync(DOC, 'utf8'), renderLedger(ledger))
  })
})
