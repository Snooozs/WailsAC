import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DAY, expiry, iso, rng } from './load.mjs'

const { parseInstant, isExpired, stageOf, expiryState, describeSpan, formatInstant, formatEnd, endingAround, DAY_MS, HOUR_MS, STAGE_DAYS } = expiry
const END = Date.parse('2026-10-31T22:59:59.000Z')

test('constants', () => {
  assert.equal(DAY_MS, 86_400_000)
  assert.equal(HOUR_MS, 3_600_000)
  assert.deepEqual([...STAGE_DAYS], [14, 7, 3, 1])
})

test('parseInstant takes ISO instants with a zone and nothing looser', () => {
  assert.equal(parseInstant('2026-10-31T22:59:59.000Z'), END)
  assert.equal(parseInstant('2026-10-31T22:59:59Z'), END)
  assert.equal(parseInstant('2026-10-31T23:59:59+01:00'), END)
  assert.equal(parseInstant('2026-10-31T17:59:59-05:00'), END)
  assert.equal(parseInstant('2026-10-31T22:59:59.123456Z'), END + 123)
  for (const bad of ['2026-10-31', '2026-10-31T22:59:59', '2026-10-31 22:59:59Z', 'Oct 31 2026', '2026-02-30T00:00:00Z', '2026-13-01T00:00:00Z', '2026-10-31T24:00:00Z', '2026-10-31T22:60:00Z', '2026-10-31T22:59:60Z', '', 'tomorrow', '1790000000']) assert.equal(parseInstant(bad), null, bad)
  for (const bad of [null, undefined, 12345, {}]) assert.equal(parseInstant(bad), null)
  // only a real string counts: an object or array that prints as a valid instant is not one
  assert.equal(parseInstant({ toString: () => '2026-10-31T22:59:59.000Z' }), null)
  assert.equal(parseInstant(['2026-10-31T22:59:59.000Z']), null)
  assert.equal(parseInstant('2026-10-31T23:59:59+0100'), null, 'an offset needs its colon, although V8 would take it')
  assert.equal(parseInstant('2026-10-31T22:59:59.1234567890Z'), null, 'more than nine fraction digits is not something the Panel writes')
  assert.equal(parseInstant('2026-10-31T22:59:59.123456789Z'), END + 123, 'nine is')
  assert.equal(parseInstant('2026-10-31T22:59:59.Z'), null, 'a point without digits')
})

test('parseInstant agrees with a plain calendar on 4000 random fields, valid and not', () => {
  const r = rng(9)
  const pad = (n, w) => String(n).padStart(w, '0')
  const dim = (y, m) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
  let valid = 0
  let invalid = 0
  for (let i = 0; i < 4000; i++) {
    const y = 2020 + Math.floor(r() * 12)
    const m = Math.floor(r() * 14)
    const d = Math.floor(r() * 34)
    const h = Math.floor(r() * 27)
    const mi = Math.floor(r() * 63)
    const s = Math.floor(r() * 63)
    const text = `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}T${pad(h, 2)}:${pad(mi, 2)}:${pad(s, 2)}Z`
    const ok = m >= 1 && m <= 12 && d >= 1 && d <= dim(y, m) && h <= 23 && mi <= 59 && s <= 59
    const got = parseInstant(text)
    if (ok) { valid++; assert.equal(got, Date.UTC(y, m - 1, d, h, mi, s), text) } else { invalid++; assert.equal(got, null, text) }
  }
  assert.ok(valid > 500 && invalid > 500, `${valid} valid, ${invalid} invalid`)
  for (const [text, want] of [['2024-02-29T12:00:00Z', true], ['2026-02-29T12:00:00Z', false], ['2100-02-29T12:00:00Z', false], ['2000-02-29T12:00:00Z', true], ['2026-04-31T00:00:00Z', false], ['2026-12-31T23:59:59Z', true], ['2026-12-31T24:00:00Z', false], ['2026-01-31T24:00:00Z', false]]) assert.equal(parseInstant(text) !== null, want, text)
})

test('a license is expired only when its end is strictly in the past (the ingress rule)', () => {
  const end = iso(END)
  assert.equal(isExpired(end, new Date(END - 1)), false)
  assert.equal(isExpired(end, new Date(END)), false, 'at the exact millisecond it still counts')
  assert.equal(isExpired(end, new Date(END + 1)), true)
  assert.equal(isExpired(null, new Date(END + 10 * DAY)), false)
  assert.equal(isExpired('garbage', new Date(END)), false)
})

test('stageOf: the smallest stage whose window still contains the time left', () => {
  const at = (ms) => stageOf(ms)
  assert.equal(at(14 * DAY + 1), null)
  assert.equal(at(14 * DAY), 14)
  assert.equal(at(7 * DAY + 1), 14)
  assert.equal(at(7 * DAY), 7)
  assert.equal(at(3 * DAY + 1), 7)
  assert.equal(at(3 * DAY), 3)
  assert.equal(at(1 * DAY + 1), 3)
  assert.equal(at(DAY), 1)
  assert.equal(at(1), 1)
  assert.equal(at(0), 1, 'the end itself is still the last day')
  assert.equal(at(-1), 0)
  assert.equal(at(-100 * DAY), 0)
  assert.equal(at(Number.MAX_SAFE_INTEGER), null)
})

test('stageOf agrees with a plain reference on 5000 random times', () => {
  const r = rng(3)
  for (let i = 0; i < 5000; i++) {
    const ms = Math.floor((r() - 0.15) * 20 * DAY)
    const reference = ms < 0 ? 0 : [1, 3, 7, 14].find((d) => ms <= d * DAY) ?? null
    assert.equal(stageOf(ms), reference, String(ms))
  }
})

test('describeSpan: days from 48 hours, hours from 2, then "1 hour", then "less than an hour"', () => {
  assert.equal(describeSpan(14 * DAY), '14 days')
  assert.equal(describeSpan(2 * DAY), '2 days')
  assert.equal(describeSpan(2 * DAY - 1), '47 hours')
  assert.equal(describeSpan(5 * HOUR_MS + 59 * 60_000), '5 hours')
  assert.equal(describeSpan(2 * HOUR_MS), '2 hours')
  assert.equal(describeSpan(2 * HOUR_MS - 1), '1 hour')
  assert.equal(describeSpan(HOUR_MS), '1 hour')
  assert.equal(describeSpan(HOUR_MS - 1), 'less than an hour')
  assert.equal(describeSpan(0), 'less than an hour')
  assert.equal(describeSpan(-3 * DAY), '3 days', 'the sign does not matter, the wording does')
  assert.equal(describeSpan(2.5 * DAY), '2 days', 'days are cut, not rounded up')
  assert.equal(describeSpan(9.99 * DAY), '9 days')
  assert.equal(describeSpan(2.99 * HOUR_MS), '2 hours', 'and so are hours')
  assert.equal(describeSpan(47.99 * HOUR_MS), '47 hours')
})

test('expiryState: level, headline and detail along the way to the end and past it', () => {
  const iso0 = iso(END)
  const at = (msLeft) => expiryState(iso0, new Date(END - msLeft))
  assert.deepEqual(['ok', at(30 * DAY).level], ['ok', 'ok'])
  assert.equal(at(30 * DAY).headline, 'Expires in 30 days')
  assert.equal(at(30 * DAY).detail, '')
  assert.deepEqual([at(14 * DAY).level, at(14 * DAY).stage], ['notice', 14])
  assert.deepEqual([at(7 * DAY).level, at(7 * DAY).stage], ['warning', 7])
  assert.deepEqual([at(3 * DAY).level, at(3 * DAY).stage], ['urgent', 3])
  assert.deepEqual([at(DAY).level, at(DAY).stage], ['urgent', 1])
  assert.equal(at(10 * HOUR_MS).headline, 'Expires in 10 hours')
  assert.equal(at(0).headline, 'Expires now')
  assert.equal(at(0).level, 'urgent')
  assert.match(at(7 * DAY).detail, /stops protecting this server and connected players are disconnected/)
  const gone = at(-5 * DAY)
  assert.deepEqual([gone.level, gone.stage, gone.headline], ['expired', 0, 'Expired 5 days ago'])
  assert.match(gone.detail, /Protection for this server has stopped\. Open a ticket in our Discord/)
  assert.equal(at(-1).headline, 'Expired just now')
  assert.equal(at(-30 * 60_000).headline, 'Expired just now')
  assert.equal(at(-3 * HOUR_MS).headline, 'Expired 3 hours ago')
})

test('expiryState: lifetime and unreadable values', () => {
  assert.deepEqual(expiryState(null, new Date()), { level: 'lifetime', stage: null, msLeft: null, headline: 'Never expires', detail: 'This license has no end date.' })
  const bad = expiryState('someday', new Date())
  assert.equal(bad.level, 'unknown')
  assert.equal(bad.msLeft, null)
})

test('formatting: UTC always, the viewer zone when it differs, DST handled by the zone', () => {
  assert.equal(formatInstant('2026-10-31T22:59:59.000Z', 'UTC'), 'Oct 31, 2026, 22:59 UTC')
  assert.equal(formatInstant('2026-10-31T22:59:59.000Z', 'Europe/Berlin'), 'Oct 31, 2026, 23:59 GMT+1')
  assert.equal(formatInstant('2026-10-20T10:00:00.000Z', 'Europe/Berlin'), 'Oct 20, 2026, 12:00 GMT+2')
  assert.equal(formatInstant('2026-10-31T22:59:59.000Z', 'America/Los_Angeles'), 'Oct 31, 2026, 15:59 PDT')
  assert.equal(formatInstant('2026-11-02T22:59:59.000Z', 'America/Los_Angeles'), 'Nov 2, 2026, 14:59 PST')
  assert.equal(formatInstant('nonsense', 'UTC'), 'nonsense')
  assert.equal(formatEnd('2026-10-31T22:59:59.000Z', 'UTC'), 'Oct 31, 2026, 22:59 UTC')
  assert.equal(formatEnd('2026-10-31T22:59:59.000Z', 'Etc/UTC'), 'Oct 31, 2026, 22:59 UTC', 'another name for UTC is not repeated either')
  assert.equal(formatEnd('2026-10-31T22:59:59.000Z', 'Europe/Berlin'), 'Oct 31, 2026, 22:59 UTC (Oct 31, 2026, 23:59 GMT+1)')
  assert.equal(formatEnd('2026-10-31T22:59:59.000Z', 'Europe/London'), 'Oct 31, 2026, 22:59 UTC (Oct 31, 2026, 22:59 GMT)')
})

test('endingAround: licenses ending soon or ended recently, nearest end first', () => {
  const now = new Date('2026-10-22T12:00:00.000Z')
  const mk = (id, ms, extra = {}) => ({ id, serverName: id, licenseType: 'TRIAL', expiresAt: ms === null ? null : iso(now.getTime() + ms), ...extra })
  const rows = endingAround([mk('far', 40 * DAY), mk('b', 5 * DAY), mk('a', 2 * DAY), mk('life', null), mk('banned', 3 * DAY, { isBanned: true }), mk('old', -3 * DAY), mk('ancient', -30 * DAY), mk('bad', 0, { expiresAt: 'x' }), mk('tie1', 4 * DAY), mk('tie0', 4 * DAY)], now, 14)
  assert.deepEqual(rows.map((r) => r.id), ['old', 'a', 'tie0', 'tie1', 'b'])
  assert.deepEqual(rows.map((r) => r.stage), [0, 3, 7, 7, 7])
  assert.equal(endingAround([mk('x', 20 * DAY)], now, 30)[0].stage, null, 'beyond the first stage there is no stage')
  assert.deepEqual(endingAround([mk('edge', 14 * DAY), mk('edge2', -14 * DAY), mk('over', 14 * DAY + 1), mk('over2', -14 * DAY - 1)], now, 14).map((r) => r.id).sort(), ['edge', 'edge2'])
})

test('bannerFor: the one license the owner hears about first', () => {
  const { bannerFor } = expiry
  const now = new Date('2026-10-22T12:00:00.000Z')
  const mk = (id, ms, extra = {}) => ({ id, serverName: `Server ${id}`, licenseType: 'BASIC', expiresAt: ms === null ? null : iso(now.getTime() + ms), ...extra })
  assert.equal(bannerFor([], now), null)
  assert.equal(bannerFor([mk('life', null), mk('far', 30 * DAY), mk('banned', DAY, { isBanned: true }), mk('bad', 0, { expiresAt: 'x' }), mk('old', -8 * DAY)], now), null, 'nothing due, nothing shown')
  const only = bannerFor([mk('a', 10 * DAY)], now)
  assert.deepEqual([only.licenseId, only.level, only.stage, only.others], ['a', 'notice', 14, 0])
  const levels = [[10 * DAY, 'notice'], [5 * DAY, 'warning'], [2 * DAY, 'urgent'], [5 * HOUR_MS, 'urgent'], [-HOUR_MS, 'expired']]
  for (const [ms, want] of levels) assert.equal(bannerFor([mk('x', ms)], now).level, want, `${ms / DAY} days`)
  // an expired license outranks one that is about to end; an urgent one outranks a warning; ties go to the nearer end
  assert.equal(bannerFor([mk('soon', 2 * HOUR_MS), mk('gone', -3 * DAY)], now).licenseId, 'gone')
  assert.equal(bannerFor([mk('warn', 5 * DAY), mk('urgent', 2 * DAY)], now).licenseId, 'urgent')
  assert.equal(bannerFor([mk('d3', 2 * DAY), mk('d1', 5 * HOUR_MS)], now).licenseId, 'd1')
  assert.equal(bannerFor([mk('old', -2 * DAY), mk('newer', -1 * HOUR_MS)], now).licenseId, 'newer', 'two expired: the more recent one')
  assert.equal(bannerFor([mk('b', 2 * DAY), mk('a', 2 * DAY)], now).licenseId, 'a', 'a full tie goes to the smaller id')
  const many = bannerFor([mk('a', 2 * DAY), mk('b', 5 * DAY), mk('c', 10 * DAY), mk('x', 60 * DAY), mk('gone', -9 * DAY)], now)
  assert.equal(many.others, 2, 'the other due licenses, not the far one and not the long-expired one')
  assert.equal(bannerFor([mk('e', -7 * DAY), mk('f', 3 * DAY)], now).licenseId, 'e', 'exactly at the window edge it is still news')
  assert.equal(bannerFor([mk('e', -7 * DAY - 1), mk('f', 3 * DAY)], now).licenseId, 'f')
  assert.equal(bannerFor([mk('e', -9 * DAY)], now, 14).licenseId, 'e', 'the window is a parameter')
})
