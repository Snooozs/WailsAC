// The two proposal modules, run against fakes. The database fake interprets exactly the operators the query uses (equality,
// gte/lte, in); it is not Prisma, so what stays unverified is that Prisma sends that query to PostgreSQL (see PROPOSAL.md).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DAY, expiry, iso, notices, rng } from './load.mjs'
import { repoPath } from '../../../tools/load-panel-module.mjs'

const base = process.env.EXPIRY_SRC ? pathToFileURL(`${process.env.EXPIRY_SRC}/../proposal/`).href : new URL('../proposal/', import.meta.url).href
const { expiringLicenses, EXPIRY_LOOKAHEAD_DAYS, EXPIRED_LOOKBACK_DAYS } = await import(new URL('expiring-licenses.ts', base).href)
const { runExpiryNotifications, isTransient } = await import(new URL('notifier.ts', base).href)

const NOW = new Date('2026-10-22T12:00:00.000Z')
const HOUR = 3_600_000

function fakeDb({ licenses, accounts, users }) {
  const calls = { license: [], account: [] }
  return {
    calls,
    license: {
      findMany: async (args) => {
        calls.license.push(args)
        const { isBanned, expiresAt } = args.where
        const rows = licenses.filter((l) => l.isBanned === isBanned && l.expiresAt !== null && l.expiresAt >= expiresAt.gte && l.expiresAt <= expiresAt.lte).map((l) => ({ id: l.id, serverName: l.serverName, licenseType: l.licenseType, expiresAt: l.expiresAt, ownerId: l.ownerId }))
        // a database returns rows in no promised order unless it is told one: without orderBy the fake reverses them
        return args.orderBy ? rows.sort((a, b) => a.expiresAt - b.expiresAt) : rows.reverse()
      },
    },
    account: {
      findMany: async (args) => {
        calls.account.push(args)
        const { providerId, userId, user } = args.where
        const rows = accounts.filter((a) => a.providerId === providerId && userId.in.includes(a.userId) && users[a.userId].isBanned === user.isBanned).map((a) => ({ userId: a.userId, accountId: a.accountId, createdAt: a.createdAt }))
        return args.orderBy ? rows.sort((a, b) => a.createdAt - b.createdAt) : rows.reverse()
      },
    },
  }
}

const lic = (id, ms, extra = {}) => ({ id, serverName: `Server ${id}`, licenseType: 'TRIAL', expiresAt: ms === null ? null : new Date(NOW.getTime() + ms), isBanned: false, ownerId: `u_${id}`, ...extra })
const snow = (n) => String(100000000000000000n + BigInt(n))

test('expiringLicenses: who is inside the window, and whom to tell', async () => {
  const licenses = [
    lic('edge_in', 14 * DAY), lic('edge_out', 14 * DAY + 1), lic('past_in', -7 * DAY), lic('past_out', -7 * DAY - 1),
    lic('near', 2 * DAY), lic('banned', 2 * DAY, { isBanned: true }), lic('life', null), lic('noacct', 3 * DAY), lic('userbanned', 3 * DAY), lic('badid', 3 * DAY), lic('two', 3 * DAY),
  ]
  const accounts = [
    { userId: 'u_near', providerId: 'discord', accountId: snow(1), createdAt: new Date(1) },
    { userId: 'u_edge_in', providerId: 'discord', accountId: snow(2), createdAt: new Date(1) },
    { userId: 'u_past_in', providerId: 'discord', accountId: snow(3), createdAt: new Date(1) },
    { userId: 'u_userbanned', providerId: 'discord', accountId: snow(4), createdAt: new Date(1) },
    { userId: 'u_badid', providerId: 'discord', accountId: 'not-a-snowflake', createdAt: new Date(1) },
    { userId: 'u_two', providerId: 'discord', accountId: snow(6), createdAt: new Date(20) },
    { userId: 'u_two', providerId: 'discord', accountId: snow(5), createdAt: new Date(10) },
    { userId: 'u_noacct', providerId: 'github', accountId: snow(7), createdAt: new Date(1) },
  ]
  const extra = [['short', '123456789012345'], ['long', '1234567890123456789012'.padEnd(23, '1')], ['letters', '10000000000000a1'], ['min', '1'.repeat(16)], ['max', '2'.repeat(22)]]
  for (const [id, accountId] of extra) { licenses.push(lic(`id_${id}`, 4 * DAY)); accounts.push({ userId: `u_id_${id}`, providerId: 'discord', accountId, createdAt: new Date(1) }) }
  const users = Object.fromEntries(licenses.map((l) => [l.ownerId, { isBanned: l.id === 'userbanned' }]))
  const db = fakeDb({ licenses, accounts, users })
  const out = await expiringLicenses(db, NOW)
  assert.deepEqual(out.map((o) => o.licenseId), ['past_in', 'near', 'noacct', 'userbanned', 'badid', 'two', 'id_short', 'id_long', 'id_letters', 'id_min', 'id_max', 'edge_in'])
  const byId = Object.fromEntries(out.map((o) => [o.licenseId, o.discordId]))
  assert.deepEqual(byId, { past_in: snow(3), near: snow(1), noacct: null, userbanned: null, badid: null, two: snow(5), id_short: null, id_long: null, id_letters: null, id_min: '1'.repeat(16), id_max: '2'.repeat(22), edge_in: snow(2) }, 'a Discord id is 16 to 22 digits, nothing else')
  assert.equal(out[1].expiresAt, iso(NOW.getTime() + 2 * DAY))
  assert.deepEqual(Object.keys(out[0]).sort(), ['discordId', 'expiresAt', 'licenseId', 'licenseType', 'serverName'])
  assert.deepEqual(db.calls.license[0].orderBy, { expiresAt: 'asc' })
  assert.deepEqual(db.calls.account[0].orderBy, { createdAt: 'asc' })
  assert.equal(EXPIRY_LOOKAHEAD_DAYS, 14)
  assert.equal(EXPIRED_LOOKBACK_DAYS, 7)
})

test('expiringLicenses asks for no secret and makes no second query when nothing is due', async () => {
  const db = fakeDb({ licenses: [lic('far', 90 * DAY)], accounts: [], users: { u_far: { isBanned: false } } })
  assert.deepEqual(await expiringLicenses(db, NOW), [])
  assert.equal(db.calls.account.length, 0)
  const db2 = fakeDb({ licenses: [lic('a', DAY), lic('b', DAY, { ownerId: 'u_a' })], accounts: [], users: { u_a: { isBanned: false } } })
  await expiringLicenses(db2, NOW)
  const selected = [...Object.keys(db2.calls.license[0].select), ...Object.keys(db2.calls.account[0].select)]
  assert.deepEqual(selected.sort(), ['accountId', 'createdAt', 'expiresAt', 'id', 'licenseType', 'ownerId', 'serverName', 'userId'])
  for (const secret of ['licenseKey', 'serverIp', 'banReason', 'settings', 'configuration', 'accessToken', 'refreshToken', 'idToken', 'password']) assert.ok(!selected.includes(secret), secret)
  assert.deepEqual(db2.calls.account[0].where.userId.in, ['u_a'], 'one owner is asked about once')
})

test('the database prefilter loses nothing the planner would use (random licenses, random clocks)', async () => {
  const r = rng(21)
  for (let round = 0; round < 60; round++) {
    const licenses = Array.from({ length: 40 }, (_, i) => lic(`l${round}_${i}`, r() < 0.1 ? null : Math.floor((r() - 0.3) * 40 * DAY), { isBanned: r() < 0.1 }))
    const now = new Date(NOW.getTime() + Math.floor((r() - 0.5) * 20 * DAY))
    const db = fakeDb({ licenses, accounts: [], users: Object.fromEntries(licenses.map((l) => [l.ownerId, { isBanned: false }])) })
    const prefiltered = await expiringLicenses(db, now)
    const asLike = (rows) => rows.map((x) => ({ id: x.id ?? x.licenseId, serverName: x.serverName, licenseType: x.licenseType, expiresAt: typeof x.expiresAt === 'string' ? x.expiresAt : x.expiresAt === null ? null : x.expiresAt.toISOString(), isBanned: x.isBanned ?? false }))
    const all = notices.planNotices(asLike(licenses), now, new Set())
    const some = notices.planNotices(asLike(prefiltered), now, new Set())
    assert.deepEqual(some.map((n) => n.key), all.map((n) => n.key), `round ${round}`)
  }
})

test('the query uses columns that exist in the Panel schema, with the types it assumes', { skip: !tryRead('Panel/packages/database/prisma/schema.prisma') && 'schema.prisma not found' }, () => {
  const schema = tryRead('Panel/packages/database/prisma/schema.prisma')
  const model = (name) => new RegExp(`^model ${name} \\{([\\s\\S]*?)^\\}`, 'm').exec(schema)?.[1]
  const field = (body, name) => new RegExp(`^\\s+${name}\\s+(\\S+)`, 'm').exec(body)?.[1]
  const License = model('License'), Account = model('Account'), User = model('User')
  assert.ok(License && Account && User)
  assert.deepEqual(['expiresAt', 'isBanned', 'ownerId', 'serverName', 'licenseType', 'id'].map((f) => field(License, f)), ['DateTime?', 'Boolean', 'String', 'String', 'LicenseType', 'String'])
  assert.deepEqual(['providerId', 'accountId', 'userId', 'createdAt'].map((f) => field(Account, f)), ['String', 'String', 'String', 'DateTime'])
  assert.equal(field(User, 'isBanned'), 'Boolean')
  assert.match(Account, /@@unique\(\[providerId, accountId\]\)/, 'the Discord account id is unique per provider, so one id never belongs to two owners')
  assert.match(Account, /user\s+User\s+@relation\(fields: \[userId\]/, 'the relation the user.isBanned filter goes through')
})

function tryRead(relative) { try { return readFileSync(repoPath(relative), 'utf8') } catch { return null } }

// ---- the notifier

const target = (id, ms, discordId, extra = {}) => ({ id, serverName: `Server ${id}`, licenseType: 'TRIAL', expiresAt: ms === null ? null : iso(NOW.getTime() + ms), isBanned: false, discordId, ...extra })
function memoryStore(options = {}) {
  const keys = new Map()
  return { keys, records: [], has: (k) => keys.has(k), record(list, outcome) { if (options.failRecord?.()) throw new Error('disk full'); this.records.push([...list]); for (const k of list) keys.set(k, outcome) } }
}
const collector = (behave = () => 'sent') => { const out = []; const c = { out, attempts: 0, send: async (id, message) => { c.attempts++; const r = behave(id, message, out.length); out.push({ id, message }); return r } }; return c }
const transientError = () => Object.assign(new Error('429'), { transient: true })

test('notifier: a person with three licenses ending together gets one message, and not a second one next run', async () => {
  const store = memoryStore()
  const c = collector()
  const fetchTargets = async () => [target('a', 2 * DAY, snow(1)), target('b', 2 * DAY, snow(1)), target('c', 2 * DAY, snow(1)), target('d', 2 * DAY, snow(2))]
  const report = await runExpiryNotifications({ now: NOW, fetchTargets, store, send: c.send })
  assert.deepEqual(report, { fetched: 4, sent: 4, undeliverable: 0, unreachable: 0, failed: 0, deferred: 0, stoppedBy: null })
  assert.deepEqual(c.out.map((o) => o.id).sort(), [snow(1), snow(2)])
  const three = c.out.find((o) => o.id === snow(1)).message
  assert.match(three.title, /^3 of your Wails licenses/)
  for (const name of ['Server a', 'Server b', 'Server c']) assert.ok(three.description.includes(name))
  assert.equal(c.out.find((o) => o.id === snow(2)).message.title, 'The Wails license for Server d ends within 3 days')
  assert.equal(store.keys.size, 4)
  const again = await runExpiryNotifications({ now: new Date(NOW.getTime() + 30 * 60_000), fetchTargets, store, send: c.send })
  assert.equal(c.out.length, 2)
  assert.equal(again.sent, 0)
})

test('notifier: people without a Discord account are counted and left alone, and are told once they link one', async () => {
  const store = memoryStore()
  const c = collector()
  const targets = [target('a', 2 * DAY, null)]
  const r1 = await runExpiryNotifications({ now: NOW, fetchTargets: async () => targets, store, send: c.send })
  assert.deepEqual([r1.unreachable, r1.sent, c.out.length, store.keys.size], [1, 0, 0, 0])
  const r2 = await runExpiryNotifications({ now: new Date(NOW.getTime() + HOUR), fetchTargets: async () => [target('a', 2 * DAY - HOUR, snow(9))], store, send: c.send })
  assert.deepEqual([r2.unreachable, r2.sent, c.out.length], [0, 1, 1])
})

test('notifier: a rate limit stops the run, nothing is recorded for what did not go out, the next run goes on', async () => {
  const store = memoryStore()
  let limited = true
  const c = collector((id, _m, index) => { if (limited && index >= 1) throw transientError(); return 'sent' })
  const fetchTargets = async () => [target('a', 2 * DAY, snow(1)), target('b', 2 * DAY, snow(2)), target('c', 2 * DAY, snow(3))]
  const r1 = await runExpiryNotifications({ now: NOW, fetchTargets, store, send: c.send })
  assert.deepEqual([r1.sent, r1.deferred, r1.stoppedBy, store.keys.size], [1, 2, 'rate_limit', 1])
  assert.equal(c.attempts, 2, 'the limit hit on the second attempt, and nothing more is attempted in this run')
  limited = false
  const r2 = await runExpiryNotifications({ now: new Date(NOW.getTime() + 5 * 60_000), fetchTargets, store, send: c.send })
  assert.deepEqual([r2.sent, r2.deferred, r2.stoppedBy, store.keys.size], [2, 0, null, 3])
  assert.equal(isTransient(transientError()), true)
  assert.equal(isTransient(new Error('x')), false)
  assert.equal(isTransient(null), false)
  assert.equal(isTransient('transient'), false)
  assert.equal(isTransient(Object.assign(new Error('x'), { transient: false })), false)
  assert.equal(isTransient(Object.assign(new Error('x'), { transient: 'true' })), false, 'only the boolean true')
  assert.equal(isTransient(Object.assign(new Error('x'), { transient: 1 })), false)
})

test('notifier: one failing person does not stop the others and is retried next run; undeliverable is final', async () => {
  const store = memoryStore()
  let mode = 'fail'
  const c = collector((id) => { if (id === snow(2)) { if (mode === 'fail') throw new Error('50001 missing access'); } if (id === snow(3)) return 'undeliverable'; return 'sent' })
  const fetchTargets = async () => [target('a', 2 * DAY, snow(1)), target('b', 2 * DAY, snow(2)), target('c', 2 * DAY, snow(3))]
  const r1 = await runExpiryNotifications({ now: NOW, fetchTargets, store, send: c.send })
  assert.deepEqual([r1.sent, r1.failed, r1.undeliverable, r1.stoppedBy], [1, 1, 1, null])
  assert.deepEqual([...store.keys.entries()].map(([k, v]) => [k.split('|')[0], v]).sort(), [['a', 'sent'], ['c', 'undeliverable']])
  mode = 'ok'
  const r2 = await runExpiryNotifications({ now: new Date(NOW.getTime() + 5 * 60_000), fetchTargets, store, send: c.send })
  assert.deepEqual([r2.sent, r2.failed, r2.undeliverable], [1, 0, 0], 'only the one that failed is tried again; a closed DM is not retried every run')
})

test('notifier: the cap per run defers the rest; a failed fetch sends nothing', async () => {
  const store = memoryStore()
  const c = collector()
  const fetchTargets = async () => Array.from({ length: 5 }, (_, i) => target(`s${i}`, 2 * DAY, snow(i + 1)))
  const r = await runExpiryNotifications({ now: NOW, fetchTargets, store, send: c.send }, { maxMessages: 2 })
  assert.deepEqual([r.sent, r.deferred, c.out.length], [2, 3, 2])
  const failing = await runExpiryNotifications({ now: NOW, fetchTargets: async () => { throw new Error('panel down') }, store, send: c.send })
  assert.deepEqual(failing, { fetched: 0, sent: 0, undeliverable: 0, unreachable: 0, failed: 0, deferred: 0, stoppedBy: 'fetch_failed' })
  assert.equal(c.out.length, 2)
})

test('notifier: an owner with more licenses than one message can name gets several, and every license is named exactly once', async () => {
  const store = memoryStore()
  const c = collector()
  const targets = Array.from({ length: 20 }, (_, i) => target(`s${String(i).padStart(2, '0')}`, 2 * DAY, snow(1)))
  const r = await runExpiryNotifications({ now: NOW, fetchTargets: async () => targets, store, send: c.send })
  assert.deepEqual([r.sent, c.out.length, store.keys.size], [20, 2, 20])
  const lines = c.out.flatMap((o) => o.message.description.split('\n').filter((l) => l.startsWith('• ')))
  assert.equal(lines.length, 20)
  assert.equal(new Set(lines).size, 20)
  assert.ok(c.out.every((o) => !/more\./.test(o.message.description)), 'no "and N more": nothing is recorded without being named')
  // sixteen licenses: 15 and 1, the last one as a plain message
  const c2 = collector()
  await runExpiryNotifications({ now: NOW, fetchTargets: async () => targets.slice(0, 16), store: memoryStore(), send: c2.send })
  assert.deepEqual(c2.out.map((o) => o.message.title), ['15 of your Wails licenses need attention', 'The Wails license for Server s15 ends within 3 days'])
})

test('notifier: if the record fails after the message went out, the message is repeated once (at-least-once)', async () => {
  let failing = true
  const store = memoryStore({ failRecord: () => failing })
  const c = collector()
  const fetchTargets = async () => [target('a', 2 * DAY, snow(1))]
  const r1 = await runExpiryNotifications({ now: NOW, fetchTargets, store, send: c.send })
  assert.deepEqual([r1.sent, r1.failed, c.out.length, store.keys.size], [0, 1, 1, 0])
  failing = false
  await runExpiryNotifications({ now: NOW, fetchTargets, store, send: c.send })
  await runExpiryNotifications({ now: NOW, fetchTargets, store, send: c.send })
  assert.equal(c.out.length, 2, 'one repeat, then silence')
})

test('notifier: what leaves the Panel and what is sent contains no key, address or id of a license', async () => {
  const c = collector()
  await runExpiryNotifications({ now: NOW, fetchTargets: async () => [target('lic_secretid', 2 * DAY, snow(1), { serverIp: '203.0.113.9', licenseKey: 'SECRET-KEY' })], store: memoryStore(), send: c.send })
  const text = JSON.stringify(c.out[0].message)
  for (const leak of ['lic_secretid', '203.0.113.9', 'SECRET-KEY']) assert.ok(!text.includes(leak), leak)
})

test('notifier simulation: 60 days, a job every 20 minutes, flaky Discord; stages come once, in order, never early, and every message names what it records', async () => {
  const r = rng(77)
  const START = NOW.getTime()
  const targets = Array.from({ length: 40 }, (_, i) => target(`s${i}`, Math.floor((r() * 50 - 5) * DAY), r() < 0.8 ? snow(1 + Math.floor(r() * 12)) : null, { isBanned: r() < 0.05 }))
  let clock = START
  let lastMessage = null
  const timeline = new Map()
  const store = {
    keys: new Set(),
    has(key) { return this.keys.has(key) },
    record(list) {
      for (const key of list) {
        const [id, end, stage] = key.split('|')
        const name = new RegExp(`\\*\\*Server ${id}\\*\\*|Server ${id} (ends|has)`)
        assert.match(`${lastMessage.title}\n${lastMessage.description}`, name, `a record for ${id} without the message naming it`)
        assert.ok(!this.keys.has(key), `${key} recorded twice`)
        this.keys.add(key)
        timeline.set(id, [...(timeline.get(id) ?? []), { stage: Number(stage), at: clock, end: Number(end) }])
      }
    },
  }
  const send = async (_discordId, message) => {
    const roll = r()
    if (roll < 0.1) throw transientError()
    if (roll < 0.2) throw new Error('boom')
    lastMessage = message
    return roll < 0.25 ? 'undeliverable' : 'sent'
  }
  for (let step = 0; step < 60 * 24 * 3; step++) {
    clock = START + step * 20 * 60_000
    await runExpiryNotifications({ now: new Date(clock), fetchTargets: async () => targets, store, send })
  }
  let recorded = 0
  for (const t of targets) {
    const events = timeline.get(t.id) ?? []
    if (t.isBanned || t.discordId === null) { assert.equal(events.length, 0, `${t.id} must not be told`); continue }
    recorded += events.length
    const stages = events.map((e) => e.stage)
    assert.deepEqual(stages, [...stages].sort((a, b) => b - a), `${t.id}: stages must only get more urgent, got ${stages}`)
    assert.equal(new Set(stages).size, stages.length)
    for (const e of events) {
      if (e.stage > 0) assert.ok(e.end - e.at <= e.stage * DAY && e.end >= e.at, `${t.id} stage ${e.stage} told with ${(e.end - e.at) / DAY} days left`)
      else assert.ok(e.at > e.end && e.at - e.end <= 7 * DAY, `${t.id} expired notice outside its window`)
    }
    const end = Date.parse(t.expiresAt)
    if (end - 14 * DAY > START && end + 7 * DAY < START + 60 * DAY) assert.ok(events.length >= 1, `${t.id} lived through the whole run and was never told`)
  }
  assert.ok(recorded > 40, `the simulation recorded only ${recorded} stages`)
})

test('notifier: the default cap is 25 messages per run, the rest waits', async () => {
  const store = memoryStore()
  const c = collector()
  const fetchTargets = async () => Array.from({ length: 30 }, (_, i) => target(`s${i}`, 2 * DAY, snow(i + 1)))
  const r = await runExpiryNotifications({ now: NOW, fetchTargets, store, send: c.send })
  assert.deepEqual([r.sent, r.deferred, c.attempts], [25, 5, 25])
  const r2 = await runExpiryNotifications({ now: NOW, fetchTargets, store, send: c.send })
  assert.deepEqual([r2.sent, r2.deferred], [5, 0])
})

test('notifier: the link and the zone given to the run reach the message', async () => {
  const c = collector()
  await runExpiryNotifications({ now: NOW, fetchTargets: async () => [target('a', 2 * DAY, snow(1)), target('b', 2 * DAY, snow(1))], store: memoryStore(), send: c.send }, { discordUrl: 'https://discord.gg/example', viewerZone: 'Europe/Berlin' })
  assert.match(c.out[0].message.description, /open a ticket in our Discord \(https:\/\/discord\.gg\/example\)/)
  assert.match(c.out[0].message.description, /\(Oct 24, 2026, \d\d:\d\d GMT\+2\)/)
})

test('notifier: an asynchronous store is waited for before the next message goes out, and a failing one is a failure, not a crash', async () => {
  const events = []
  const slow = { keys: new Set(), has(k) { return this.keys.has(k) }, async record(list) { events.push('record-start'); await new Promise((r) => setTimeout(r, 15)); for (const k of list) this.keys.add(k); events.push('record-end') } }
  const send = async () => { events.push('send'); return 'sent' }
  const fetchTargets = async () => [target('a', 2 * DAY, snow(1)), target('b', 2 * DAY, snow(2))]
  const r = await runExpiryNotifications({ now: NOW, fetchTargets, store: slow, send })
  assert.deepEqual(events, ['send', 'record-start', 'record-end', 'send', 'record-start', 'record-end'])
  assert.equal(r.sent, 2)
  const failing = { keys: new Set(), has() { return false }, async record() { await new Promise((r) => setTimeout(r, 5)); throw new Error('disk full') } }
  const r2 = await runExpiryNotifications({ now: NOW, fetchTargets, store: failing, send })
  assert.deepEqual([r2.sent, r2.failed], [0, 2])
})
