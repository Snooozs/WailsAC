import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ex, whereMod } from './load.mjs'
import { findMany, makeBans, makeLogs, serialize, sqliteTable, rng } from './support.mjs'

const { banWhere, logWhere, BAN_ORDER, LOG_ORDER } = whereMod
const NOW = new Date('2026-10-22T12:00:00Z')
const OWNER = { adminTier: true }
const MEMBER = { adminTier: false }
const parse = (input, viewer = OWNER) => ex.parseExportRequest(input, viewer)
const ok = (input, viewer = OWNER) => { const r = parse(input, viewer); assert.equal(r.ok, true, JSON.stringify(r)); return r.request }
const err = (input, viewer = OWNER) => { const r = parse(input, viewer); assert.equal(r.ok, false, JSON.stringify(input)); return `${r.error}@${r.field}` }

// ------------------------------------------------------------------ the request

test('request: defaults give every column the viewer may see; the reason column needs the admin tier', () => {
  const owner = ok({ dataset: 'bans' }, OWNER)
  const member = ok({ dataset: 'bans' }, MEMBER)
  assert.deepEqual(owner.columns, ex.BAN_COLUMNS.map((c) => c.key))
  assert.deepEqual(member.columns, ex.BAN_COLUMNS.map((c) => c.key).filter((k) => k !== 'reason'))
  assert.deepEqual([owner.format, owner.state, owner.from, owner.to, owner.includeNetworkIdentifiers, owner.bom], ['csv', 'all', null, null, false, false])
  assert.deepEqual(ok({ dataset: 'logs' }, MEMBER).columns, ex.LOG_COLUMNS.map((c) => c.key), 'log messages are redacted per row by the serializer, the column stays')
})

test('request: a column above the viewer is an error, not a silent drop; unknown things are errors', () => {
  assert.equal(err({ dataset: 'bans', columns: ['id', 'reason'] }, MEMBER), 'column_not_allowed@reason')
  assert.deepEqual(ok({ dataset: 'bans', columns: ['reason', 'id'] }, OWNER).columns, ['reason', 'id'], 'the requested order is kept')
  assert.equal(err({ dataset: 'bans', columns: ['id', 'nope'] }), 'unknown_column@nope')
  assert.equal(err({ dataset: 'bans', columns: [] }), 'invalid_columns@columns')
  assert.equal(err({ dataset: 'bans', columns: 'id' }), 'invalid_columns@columns')
  assert.equal(err({ dataset: 'bans', columns: ['id', 'id'] }), 'duplicate_column@columns')
  assert.equal(err({ dataset: 'bans', columns: [1] }), 'invalid_columns@columns')
  assert.equal(err({ dataset: 'bans', extra: 1 }), 'unknown_field@extra')
  assert.equal(err({ dataset: 'players' }), 'invalid_dataset@dataset')
  assert.equal(err({}), 'invalid_dataset@dataset')
  assert.equal(err('bans'), 'invalid_body@body')
  assert.equal(err(null), 'invalid_body@body')
  assert.equal(err([]), 'invalid_body@body')
  assert.equal(err({ dataset: 'bans', format: 'xlsx' }), 'invalid_format@format')
  assert.equal(err({ dataset: 'logs', columns: ['reason'] }), 'unknown_column@reason', 'columns belong to their dataset')
})

test('request: dates must be ISO, in order, and at most 366 days apart', () => {
  assert.equal(ok({ dataset: 'bans', from: '2026-10-01', to: '2026-10-02T10:00:00Z' }).from, '2026-10-01T00:00:00.000Z')
  assert.equal(err({ dataset: 'bans', from: 'yesterday' }), 'invalid_date@from')
  assert.equal(err({ dataset: 'bans', to: 5 }), 'invalid_date@to')
  assert.equal(err({ dataset: 'bans', from: '2026-02-30' }), 'invalid_date@from')
  for (const loose of ['Oct 5 2026', '10/05/2026', '2026-10-05 10:00', '5 October 2026', '2026']) assert.equal(err({ dataset: 'bans', from: loose }), 'invalid_date@from', loose)
  assert.equal(err({ dataset: 'bans', from: '2026-10-02', to: '2026-10-01' }), 'range_reversed@to')
  assert.equal(err({ dataset: 'bans', from: '2025-01-01', to: '2026-10-01' }), 'range_too_long@to')
  assert.equal(ok({ dataset: 'bans', from: '2025-10-01T00:00:00Z', to: '2026-10-02T00:00:00Z' }).to, '2026-10-02T00:00:00.000Z', 'exactly 366 days is allowed')
  assert.equal(ok({ dataset: 'bans', from: null, to: '' }).from, null)
  assert.equal(ok({ dataset: 'bans', from: '2020-01-01' }).to, null, 'an open end has no length limit')
})

test('request: state is a bans filter, severities a logs filter; network identifiers need the admin tier and bans', () => {
  assert.equal(ok({ dataset: 'bans', state: 'revoked' }).state, 'revoked')
  assert.equal(err({ dataset: 'bans', state: 'gone' }), 'invalid_state@state')
  assert.equal(err({ dataset: 'logs', state: 'active' }), 'unknown_field@state')
  assert.deepEqual(ok({ dataset: 'logs', severities: ['info', 'info', 'critical'] }).severities, ['info', 'critical'])
  assert.equal(err({ dataset: 'logs', severities: ['loud'] }), 'invalid_severities@severities')
  assert.equal(err({ dataset: 'bans', severities: ['info'] }), 'unknown_field@severities')
  assert.equal(ok({ dataset: 'bans', includeNetworkIdentifiers: true }, OWNER).includeNetworkIdentifiers, true)
  assert.equal(err({ dataset: 'bans', includeNetworkIdentifiers: true }, MEMBER), 'network_identifiers_need_admin@includeNetworkIdentifiers')
  assert.equal(err({ dataset: 'logs', includeNetworkIdentifiers: true }), 'unknown_field@includeNetworkIdentifiers')
  assert.equal(err({ dataset: 'bans', includeNetworkIdentifiers: 'yes' }), 'invalid_flag@includeNetworkIdentifiers')
  assert.equal(err({ dataset: 'bans', bom: 1 }), 'invalid_flag@bom')
  assert.equal(ok({ dataset: 'bans', includeNetworkIdentifiers: false }, MEMBER).includeNetworkIdentifiers, false)
})

// ------------------------------------------------------------------ rows built from the real serializers

const serializedBans = (rows, adminTier) => rows.map((b) => serialize.serializeBan(b, adminTier))

test('a ban row is flattened from the serializer output: state, identifiers without IP/HWID by default, evidence as a flag', () => {
  const rows = makeBans(60, 3)
  const bans = serializedBans(rows, true)
  for (const [i, ban] of bans.entries()) {
    const flat = ex.flattenBan(ban, { includeNetworkIdentifiers: false }, NOW)
    assert.equal(flat.state, rows[i].revokedAt ? 'revoked' : rows[i].expiresAt && rows[i].expiresAt <= NOW ? 'expired' : 'active')
    assert.ok(!/(^| )(ip|hwid):/.test(flat.identifiers), flat.identifiers)
    assert.equal(flat.hasEvidence, rows[i].evidenceHash !== null)
    assert.equal(flat.reason, rows[i].reason)
    const withNetwork = ex.flattenBan(ban, { includeNetworkIdentifiers: true }, NOW).identifiers.split(' ').filter(Boolean)
    assert.equal(withNetwork.length, rows[i].identifiers.length)
    assert.ok(withNetwork.every((v) => /^[a-z0-9]+:/.test(v)))
  }
  assert.equal(ex.flattenBan({ ...bans[0], reason: null }, { includeNetworkIdentifiers: false }, NOW).reason, null, 'an absent reason stays absent, it is not replaced by text')
  assert.equal(ex.banState({ revokedAt: null, expiresAt: '2026-10-22T12:00:00.000Z' }, NOW), 'expired', 'expiring exactly now is expired')
  assert.equal(ex.banState({ revokedAt: '2026-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z' }, NOW), 'revoked', 'revoked wins over a future expiry')
  assert.equal(ex.banState({ revokedAt: null, expiresAt: null }, NOW), 'active')
  assert.equal(ex.flattenBan({ ...bans[0], identifiers: [{ type: 'STEAM', value: 'steam:ABC' }, { type: 'DISCORD', value: '111' }] }, { includeNetworkIdentifiers: false }, NOW).identifiers, 'steam:ABC discord:111', 'a value without its prefix gets one, one with it keeps it')
})

async function collect(request, rows, viewer, { pageSize } = {}) {  // the reader honours `take`; the page size is the exporter's setting
  const adminTier = viewer.adminTier
  const read = async (cursor, take) => {
    const where = request.dataset === 'bans' ? banWhere('lic_a', request, NOW, cursor) : logWhere('lic_a', request, cursor)
    const order = request.dataset === 'bans' ? BAN_ORDER : LOG_ORDER
    const found = findMany(rows, { where, orderBy: order, take })
    return found.map((r) => (request.dataset === 'bans' ? serialize.serializeBan(r, adminTier) : serialize.serializeLog(r, adminTier)))
  }
  let out = ''
  for await (const chunk of ex.exportChunks({ request, now: NOW, read, pageSize })) out += chunk
  return out
}

test('tier: a member without the admin tier gets no reason text in any column or format; the owner does (leak check on the file text)', async () => {
  const bans = makeBans(80, 5)
  for (const format of ['csv', 'jsonl']) {
    const member = await collect(ok({ dataset: 'bans', format }, MEMBER), bans, MEMBER)
    assert.ok(!member.includes('SECRET-REASON'), `${format}: reason text reached a member`)
    assert.ok(!/Reason/.test(member.split(/\r?\n/)[0]) && !member.includes('"reason"'), `${format}: no reason column for a member`)
    const owner = await collect(ok({ dataset: 'bans', format }, OWNER), bans, OWNER)
    assert.ok(owner.includes('SECRET-REASON-0'), `${format}: the owner gets the reason`)
  }
  const logs = makeLogs(120, 6)
  const memberLogs = await collect(ok({ dataset: 'logs' }, MEMBER), logs, MEMBER)
  for (const log of logs) {
    const needle = `SECRET-DETAIL-${Number(log.id.slice(4))} `
    const present = memberLogs.includes(needle)
    assert.equal(present, !['detection', 'critical'].includes(log.severity), `${log.severity} ${log.id}`)
  }
  assert.ok(memberLogs.includes('Details nur für Panel-Admins sichtbar'))
  const ownerLogs = await collect(ok({ dataset: 'logs' }, OWNER), logs, OWNER)
  for (const log of logs) assert.ok(ownerLogs.includes(`SECRET-DETAIL-${Number(log.id.slice(4))} `), log.id)
})

test('network identifiers: IP and hardware ids stay out of the file unless an admin asks for them', async () => {
  const bans = makeBans(80, 8)
  const plain = await collect(ok({ dataset: 'bans' }, OWNER), bans, OWNER)
  assert.ok(!/ip:SYNTH|hwid:SYNTH/i.test(plain))
  const withNetwork = await collect(ok({ dataset: 'bans', includeNetworkIdentifiers: true }, OWNER), bans, OWNER)
  assert.ok(/ip:SYNTH-IP/.test(withNetwork) && /hwid:SYNTH-HWID/.test(withNetwork))
})

test('the file: header labels, one chunk per page, the same bytes whatever the page size', async () => {
  const bans = makeBans(130, 9)
  const request = ok({ dataset: 'bans', columns: ['id', 'playerName', 'bannedAt'] }, OWNER)
  const small = await collect(request, bans, OWNER, { pageSize: 7 })
  const big = await collect(request, bans, OWNER)
  assert.equal(small, big)
  const lines = big.split('\r\n')
  assert.equal(lines[0], 'Ban id,Player,Banned at')
  assert.equal(lines.length, 130 + 2, 'header, 130 rows, trailing empty after the last CRLF')
  const jsonl = await collect(ok({ dataset: 'bans', columns: ['id', 'state'], format: 'jsonl' }, OWNER), bans, OWNER, { pageSize: 11 })
  assert.equal(jsonl.trim().split('\n').length, 130)
  assert.deepEqual(Object.keys(JSON.parse(jsonl.split('\n')[0])), ['id', 'state'])
  const chunks = []
  const read = async (c, take) => findMany(bans, { where: banWhere('lic_a', request, NOW, c), orderBy: BAN_ORDER, take }).map((r) => serialize.serializeBan(r, true))
  for await (const chunk of ex.exportChunks({ request, now: NOW, read, pageSize: 50 })) chunks.push(chunk)
  assert.equal(chunks.length, 1 + 3, 'header plus three pages of 50, 50, 30')
  assert.equal((await collect(ok({ dataset: 'bans', bom: true, columns: ['id'] }, OWNER), bans, OWNER)).charCodeAt(0), 0xfeff)
})

test('file name and content type', () => {
  const r = ok({ dataset: 'bans', from: '2026-10-01', to: '2026-10-05' })
  assert.equal(ex.exportFileName('Cool Server!', r, NOW), 'wails_bans_Cool-Server_2026-10-01_to_2026-10-05.csv')
  assert.equal(ex.exportFileName('x', ok({ dataset: 'logs', format: 'jsonl' }), NOW), 'wails_logs_x_2026-10-22.jsonl')
  assert.equal(ex.exportFileName('a\r\nX-Evil: 1', r, NOW).includes('\n'), false)
  assert.equal(ex.contentType('csv'), 'text/csv; charset=utf-8')
  assert.equal(ex.contentType('jsonl'), 'application/x-ndjson; charset=utf-8')
})

// ------------------------------------------------------------------ reading in pages

test('pages: keyset reading equals sorting everything, ties on the timestamp included (200 random worlds, every page size)', async () => {
  const r = rng(11)
  let ties = 0
  for (let world = 0; world < 200; world++) {
    const rows = makeBans(Math.floor(r() * 90), 100 + world)
    const all = findMany(rows, { where: { licenseId: 'lic_a' }, orderBy: BAN_ORDER }).map((x) => x.id)
    const pageSize = 1 + Math.floor(r() * 25)
    const got = []
    const calls = []
    const read = async (cursor, take) => { calls.push(take); return findMany(rows, { where: banWhere('lic_a', ok({ dataset: 'bans' }), NOW, cursor), orderBy: BAN_ORDER, take }) }
    for await (const page of ex.pages(read, (x) => x.bannedAt.toISOString(), { pageSize })) got.push(...page.map((x) => x.id))
    assert.deepEqual(got, all, `world ${world}, page size ${pageSize}`)
    assert.equal(new Set(got).size, got.length, 'no row twice')
    assert.ok(calls.every((c) => c === pageSize))
    ties += all.length - new Set(findMany(rows, { where: { licenseId: 'lic_a' } }).map((x) => x.bannedAt.toISOString())).size
  }
  assert.ok(ties > 500, `${ties} rows shared a timestamp with another row: the tie-break is exercised`)
})

test('pages: an empty source, an exact multiple of the page size, the row cap, and a closed connection', async () => {
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ id: `id${String(1000 - i)}`, at: `2026-01-01T00:00:${String(59 - (i % 60)).padStart(2, '0')}.000Z` }))
  const reader = (rows, log) => async (cursor, take) => {
    log.push(take)
    const start = cursor ? rows.findIndex((r) => r.id === cursor.id) + 1 : 0
    return rows.slice(start, start + take)
  }
  const collectAll = async (rows, options) => { const log = []; const out = []; for await (const p of ex.pages(reader(rows, log), (r) => r.at, options)) out.push(...p); return { out, log } }
  assert.deepEqual((await collectAll([], { pageSize: 5 })).out, [])
  const exact = await collectAll(mk(10), { pageSize: 5 })
  assert.equal(exact.out.length, 10)
  assert.deepEqual(exact.log, [5, 5, 5], 'an exact multiple needs one more (empty) read to know it is over')
  const odd = await collectAll(mk(7), { pageSize: 5 })
  assert.deepEqual(odd.log, [5, 5], 'a short page ends the walk without another read')
  const capped = await collectAll(mk(100), { pageSize: 30, maxRows: 75 })
  assert.equal(capped.out.length, 75)
  assert.deepEqual(capped.log, [30, 30, 15], 'the last read asks only for what is left')
  const signal = { aborted: false }
  const log = []
  const seen = []
  for await (const p of ex.pages(reader(mk(100), log), (r) => r.at, { pageSize: 10, signal })) { seen.push(p.length); if (seen.length === 2) signal.aborted = true }
  assert.deepEqual(seen, [10, 10])
  assert.equal(log.length, 2, 'no read after the connection closed')
  const before = { aborted: true }
  const none = []
  for await (const p of ex.pages(reader(mk(5), []), (r) => r.at, { signal: before })) none.push(p)
  assert.deepEqual(none, [], 'aborted before the first read')
  assert.equal(ex.PAGE_SIZE, 500)
  assert.equal(ex.MAX_ROWS, 100_000)
})

// ------------------------------------------------------------------ the where objects against SQLite

const BAN_COLUMNS = ['id', 'licenseId', 'bannedAt', 'expiresAt', 'revokedAt']
test('oracle: the in-memory evaluator and SQLite return the same ids, in the same order, for every request shape and cursor', () => {
  const bans = [...makeBans(150, 21, 'lic_a'), ...makeBans(60, 22, 'lic_b').map((b) => ({ ...b, id: `x${b.id}` }))]
  const sql = sqliteTable('bans', bans, BAN_COLUMNS)
  const r = rng(5)
  const states = ['all', 'active', 'revoked', 'expired']
  const hours = (n) => new Date(Date.parse('2026-09-01T00:00:00Z') + n * 3_600_000).toISOString()
  let compared = 0
  let nonEmpty = 0
  for (let k = 0; k < 400; k++) {
    const request = { ...ok({ dataset: 'bans' }), state: states[k % 4], from: r() < 0.5 ? hours(Math.floor(r() * 30)) : null, to: r() < 0.5 ? hours(30 + Math.floor(r() * 10)) : null }
    if (request.from && request.to && request.from > request.to) continue
    const cursor = r() < 0.7 ? { at: hours(Math.floor(r() * 40)), id: `ban_${String(Math.floor(r() * 150)).padStart(4, '0')}` } : null
    const where = banWhere('lic_a', request, NOW, cursor)
    const mine = findMany(bans, { where, orderBy: BAN_ORDER, take: 25 }).map((x) => x.id)
    const theirs = sql.findMany({ where, orderBy: BAN_ORDER, take: 25 })
    assert.deepEqual(mine, theirs, JSON.stringify({ request, cursor }))
    compared++
    if (mine.length) nonEmpty++
    assert.ok(mine.every((id) => id.startsWith('ban_')), 'never another license')
  }
  assert.ok(compared > 300 && nonEmpty > 150, `${compared} compared, ${nonEmpty} non-empty`)
})

test('the ban states mean what the Bans page means by active: the same rows as GET /licenses/:id/bans, and the three states partition the set', () => {
  const bans = makeBans(300, 31)
  const idsOf = (where) => findMany(bans, { where, orderBy: BAN_ORDER }).map((b) => b.id)
  const page = idsOf({ licenseId: 'lic_a', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: NOW.toISOString() } }] })
  const req = (state) => ({ ...ok({ dataset: 'bans' }), state })
  const active = idsOf(banWhere('lic_a', req('active'), NOW))
  assert.deepEqual(active, page)
  const revoked = idsOf(banWhere('lic_a', req('revoked'), NOW))
  const expired = idsOf(banWhere('lic_a', req('expired'), NOW))
  assert.equal(active.length + revoked.length + expired.length, 300)
  assert.equal(new Set([...active, ...revoked, ...expired]).size, 300, 'disjoint')
  assert.equal(idsOf(banWhere('lic_a', req('all'), NOW)).length, 300)
  assert.ok(active.length > 20 && revoked.length > 20 && expired.length > 5, [active.length, revoked.length, expired.length].join(' '))
  const flat = serializedBans(bans, true).map((b) => [b.id, ex.banState(b, NOW)])
  for (const [id, state] of flat) assert.ok({ active, revoked, expired }[state].includes(id), `${id} is ${state}`)
})

test('boundaries: a ban that expires exactly now is expired, a ban exactly at the start or end of the range is inside it', () => {
  const at = (iso) => new Date(iso)
  const mk = (id, bannedAt, expiresAt = null) => ({ id, licenseId: 'lic_a', bannedAt: at(bannedAt), expiresAt: expiresAt ? at(expiresAt) : null, revokedAt: null })
  const rows = [
    mk('b1', '2026-10-01T00:00:00.000Z'), mk('b2', '2026-10-02T00:00:00.000Z'), mk('b3', '2026-10-03T00:00:00.000Z'),
    mk('now', '2026-10-05T00:00:00.000Z', NOW.toISOString()), mk('later', '2026-10-05T00:00:00.000Z', '2026-10-22T12:00:00.001Z'), mk('before', '2026-10-05T00:00:00.000Z', '2026-10-22T11:59:59.999Z'),
  ]
  const ids = (request) => findMany(rows, { where: banWhere('lic_a', request, NOW), orderBy: BAN_ORDER }).map((r) => r.id)
  const req = (extra) => ({ ...ok({ dataset: 'bans' }), ...extra })
  assert.deepEqual(ids(req({ from: '2026-10-02T00:00:00.000Z', to: '2026-10-03T00:00:00.000Z' })), ['b3', 'b2'], 'both ends are inclusive')
  assert.deepEqual(ids(req({ from: '2026-10-03T00:00:00.000Z' })), ['now', 'later', 'before', 'b3'], 'the start is inclusive; the same instant is ordered by id, newest id first')
  assert.deepEqual(ids(req({ to: '2026-10-01T00:00:00.000Z' })), ['b1'])
  assert.deepEqual(ids(req({ state: 'active' })).sort(), ['b1', 'b2', 'b3', 'later'], 'a ban that expires exactly now is no longer active')
  assert.deepEqual(ids(req({ state: 'expired' })).sort(), ['before', 'now'])
})

test('logs: newest first, complete and without repeats for every page size, equal to sorting everything', async () => {
  const r = rng(404)
  for (let world = 0; world < 60; world++) {
    const logs = makeLogs(Math.floor(r() * 80), 700 + world)
    const request = ok({ dataset: 'logs', format: 'jsonl', columns: ['id', 'createdAt'] }, OWNER)
    const expectedIds = findMany(logs, { where: { licenseId: 'lic_a' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }).map((l) => l.id)
    const text = await collect(request, logs, OWNER, { pageSize: 1 + Math.floor(r() * 20) })
    const got = text.trim() ? text.trim().split('\n').map((l) => JSON.parse(l)) : []
    assert.deepEqual(got.map((l) => l.id), expectedIds, `world ${world}`)
    for (let i = 1; i < got.length; i++) assert.ok(got[i - 1].createdAt >= got[i].createdAt, 'newest first')
  }
})
