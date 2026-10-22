import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildTimeline, timelineScope, type TimelineInput, type Viewer } from '../src/timeline.ts'
// @ts-expect-error plain .mjs helper
import { importPanelModule, repoPath } from '../../../tools/load-panel-module.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const load = (name: string): TimelineInput => JSON.parse(readFileSync(join(here, '..', 'fixtures', name), 'utf8')).input
const admin = () => load('player-admin.json')
const member = () => load('player-member.json')

test('admin view: sessions, bans, unban, logs and panel action are merged newest first', () => {
  const t = buildTimeline(admin())
  assert.deepEqual(t.summary.bans, { total: 2, active: 1, revoked: 1, expired: 0 })
  assert.equal(t.summary.sessions, 6)
  assert.equal(t.summary.identifiers, 5)
  const times = t.events.map((e) => Date.parse(e.at))
  assert.deepEqual(times, [...times].sort((a, b) => b - a), 'events are sorted newest first')
  const kinds = new Set(t.events.map((e) => e.kind))
  for (const kind of ['ban', 'unban', 'log', 'identifier', 'audit']) assert.ok(kinds.has(kind as never), kind)
  assert.deepEqual(t.warnings, [], t.warnings.join('; '))
})

test('a ban is tied to the session it happened in, with the findings that led to it', () => {
  const t = buildTimeline(admin())
  const ban = t.events.find((e) => e.id === 'ban:ban_2')!
  assert.equal(ban.sessionId, 's5')
  assert.equal(ban.context?.minutesIntoSession, 31)
  assert.deepEqual(ban.context?.precedingFindings, ['NoClip: vertical-rate 29.8 m/s (sample 2/3)', 'NoClip: vertical-rate 31.2 m/s (sample 1/3)'])
  assert.equal(ban.context?.hasEvidence, true)
  assert.deepEqual(ban.context?.cautions, [])
  const warning = t.events.find((e) => e.id === 'log:log_3')!
  assert.equal(warning.severity, 'warning')
  assert.ok(!ban.context?.precedingFindings.some((f) => f.includes('ping spike')), 'only detection/critical findings are listed as leading up to a ban')
})

test('the first ban came from a Beta detection, had no evidence and was revoked: all three are visible', () => {
  const t = buildTimeline(admin())
  const ban = t.events.find((e) => e.id === 'ban:ban_1')!
  assert.deepEqual(ban.context?.cautions, ['beta-detection'])
  assert.equal(ban.context?.hasEvidence, false)
  const unban = t.events.find((e) => e.id === 'unban:ban_1')!
  assert.equal(unban.title, 'Unbanned by ServerOwner')
  assert.equal(t.events.find((e) => e.id === 'audit:a1')?.banId, 'ban_1')
  assert.equal(ban.context?.precedingFindings.length, 1, 'the critical log shortly before the ban is attached')
})

test('an identifier first seen after a ban and not covered by it is flagged as a possible evasion hint', () => {
  const t = buildTimeline(admin())
  const first = t.events.find((e) => e.id === 'ban:ban_1')!
  assert.deepEqual(first.context?.newIdentifiersSinceBan, ['HWID: hwid:SYNTHHW-B'])
  const second = t.events.find((e) => e.id === 'ban:ban_2')!
  assert.deepEqual(second.context?.newIdentifiersSinceBan, [])
})

test('member view: nothing the production serializers redacted comes back out of the timeline', () => {
  const input = member()
  const t = buildTimeline(input)
  const json = JSON.stringify(t)
  for (const secret of ['bullet proof active', 'vertical rate 31 m/s', 'vertical-rate 31.2', 'proof flags changed']) assert.ok(!json.includes(secret), `leaked: ${secret}`)
  const ban = t.events.find((e) => e.id === 'ban:ban_2')!
  assert.equal(ban.detail, undefined)
  assert.ok(ban.context?.cautions.includes('reason-hidden'))
  assert.equal(t.events.find((e) => e.id === 'log:log_1')!.detail, 'Details nur für Panel-Admins sichtbar')
  assert.equal(t.events.find((e) => e.id === 'log:log_5')!.detail, 'connected', 'info logs are never redacted')
  assert.equal(t.events.some((e) => e.kind === 'audit'), false, 'panel actions are staff data')
})

test('logs are matched by name only: ambiguity is stated, never hidden', () => {
  const input = admin()
  const t = buildTimeline({ ...input, namesakes: 2 })
  assert.ok(t.events.filter((e) => e.kind === 'log').every((e) => e.attribution === 'by-name-ambiguous'))
  assert.ok(t.warnings.some((w) => /2 other player\(s\).*share the name/.test(w)))
  assert.ok(buildTimeline(input).events.filter((e) => e.kind === 'log').every((e) => e.attribution === 'by-name'))
})

test('sessions: ongoing, unclosed after 12 h, overlap and bad data are reported', () => {
  const base = admin()
  const live = buildTimeline(base).sessions.find((s) => s.id === 's6')!
  assert.deepEqual([live.ongoing, live.unclosed], [true, false])
  const gone = buildTimeline({ ...base, liveNow: false, now: '2026-10-20T08:00:00Z' }).sessions.find((s) => s.id === 's6')!
  assert.deepEqual([gone.ongoing, gone.unclosed], [false, true])
  const recentlyLeft = buildTimeline({ ...base, liveNow: false, now: `${'2026-10-18'}T22:30:00Z` }).sessions.find((s) => s.id === 's6')!
  assert.deepEqual([recentlyLeft.ongoing, recentlyLeft.unclosed], [false, false], 'a recent open record is not called unclosed yet')

  const overlap = buildTimeline({ ...base, sessions: [...base.sessions, { id: 'sx', joinedAt: '2026-10-12T20:00:00Z', leftAt: '2026-10-12T20:10:00Z', durationSeconds: 600, dropReason: null }] })
  assert.ok(overlap.warnings.some((w) => /overlap/.test(w)))
  const broken = buildTimeline({ ...base, sessions: [{ id: 'bad', joinedAt: 'nonsense', leftAt: null, durationSeconds: null, dropReason: null }, { id: 'rev', joinedAt: '2026-10-02T10:00:00Z', leftAt: '2026-10-02T09:00:00Z', durationSeconds: null, dropReason: null }] })
  assert.ok(broken.warnings.some((w) => /unreadable join time/.test(w)))
  assert.ok(broken.warnings.some((w) => /ends before it starts/.test(w)))
})

test('events at a session boundary count for that session; others fall outside', () => {
  const base = admin()
  const t = buildTimeline({
    ...base,
    sessions: [{ id: 'only', joinedAt: '2026-10-05T10:00:00Z', leftAt: '2026-10-05T11:00:00Z', durationSeconds: 3600, dropReason: null }],
    bans: [],
    audit: [],
    logs: [
      { id: 'in', severity: 'info', category: 'c', message: 'm', playerName: 'Alex Example', createdAt: '2026-10-05T11:00:01Z' },
      { id: 'out', severity: 'info', category: 'c', message: 'm', playerName: 'Alex Example', createdAt: '2026-10-05T11:00:03Z' },
    ],
  })
  assert.equal(t.events.find((e) => e.id === 'log:in')!.sessionId, 'only')
  assert.equal(t.events.find((e) => e.id === 'log:out')!.sessionId, null)
  assert.deepEqual(t.outsideSessionIds, ['log:out'])
})

test('expired and manual bans', () => {
  const base = admin()
  const t = buildTimeline({
    ...base,
    bans: [
      { ...base.bans[1], id: 'exp', detectionType: 'Manuell', bannedAt: '2026-10-02T10:00:00Z', expiresAt: '2026-10-03T10:00:00Z', evidenceUrl: null, revokedAt: null, revokedBy: null },
    ],
    audit: [],
  })
  assert.deepEqual(t.summary.bans, { total: 1, active: 0, revoked: 0, expired: 1 })
  const ban = t.events.find((e) => e.id === 'ban:exp')!
  assert.deepEqual(ban.context?.cautions, ['manual', 'expired'])
  assert.ok(t.events.some((e) => e.kind === 'ban-expired'))
})

test('the initial identifiers collapse into one event; later ones stay separate', () => {
  const t = buildTimeline(admin())
  const initial = t.events.find((e) => e.id === 'identifier:initial')!
  assert.match(initial.title, /First join: 4 identifiers/)
  assert.equal(t.events.filter((e) => e.kind === 'identifier').length, 2)
})

test('property: random inputs keep the structural invariants', () => {
  let s = 99
  const rand = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  for (let round = 0; round < 200; round++) {
    const base = admin()
    const start = Date.parse('2026-09-01T00:00:00Z')
    const at = () => new Date(start + Math.floor(rand() * 40 * 86_400_000)).toISOString()
    const sessions = Array.from({ length: Math.floor(rand() * 8) }, (_, i) => {
      const joined = Date.parse(at())
      return { id: `s${i}`, joinedAt: new Date(joined).toISOString(), leftAt: rand() < 0.2 ? null : new Date(joined + Math.floor(rand() * 4 * 3_600_000)).toISOString(), durationSeconds: null, dropReason: null }
    })
    const logs = Array.from({ length: Math.floor(rand() * 30) }, (_, i) => ({ id: `l${i}`, severity: ['info', 'warning', 'detection', 'critical'][Math.floor(rand() * 4)], category: 'c', message: 'm', playerName: base.player.playerName, createdAt: at() }))
    const bans = Array.from({ length: Math.floor(rand() * 4) }, (_, i) => ({ ...base.bans[1], id: `b${i}`, bannedAt: at(), revokedAt: rand() < 0.4 ? at() : null, revokedBy: 'x', expiresAt: null }))
    const t = buildTimeline({ ...base, sessions, logs, bans, audit: [] })
    const times = t.events.map((e) => Date.parse(e.at))
    assert.deepEqual(times, [...times].sort((a, b) => b - a))
    const ids = t.events.map((e) => e.id)
    assert.equal(new Set(ids).size, ids.length, 'event ids are unique')
    for (const session of t.sessions) for (const id of session.eventIds) assert.equal(t.events.find((e) => e.id === id)?.sessionId, session.id)
    assert.equal(t.events.filter((e) => e.kind === 'log').length, logs.length)
    assert.equal(t.summary.bans.total, bans.length)
    assert.equal(t.summary.bans.active + t.summary.bans.revoked + t.summary.bans.expired, bans.length)
  }
})

test('performance: 20,000 events build in well under a second', () => {
  const base = admin()
  const logs = Array.from({ length: 20_000 }, (_, i) => ({ id: `l${i}`, severity: 'info', category: 'c', message: 'm', playerName: base.player.playerName, createdAt: new Date(Date.parse('2026-10-01T00:00:00Z') + i * 60_000).toISOString() }))
  const started = performance.now()
  const t = buildTimeline({ ...base, logs })
  const elapsed = performance.now() - started
  assert.equal(t.events.filter((e) => e.kind === 'log').length, 20_000)
  assert.ok(elapsed < 1000, `took ${Math.round(elapsed)} ms`)
})

// ---- who may receive which part: compared with the production permission helpers ------------------------

test('scope: every permission combination agrees with the production hasPermission and the tier formula', async () => {
  const types = await importPanelModule('Panel/packages/types/src/index.ts')
  const all = ['ALL', 'MANAGE_ADMINS', 'MANAGE_BANS', 'PLAYERS_LOOKUP', 'VIEW_LOGS', 'RUN_COMMANDS', 'CONFIGURATION']
  // The formula from isLicenseAdminTier (Panel/apps/server/src/lib/license-access.ts), re-checked below against the source text.
  const tierOf = (v: Viewer) => v.isLicenseOwner || v.hasTemporaryAdminAccess || types.hasPermission(v.permissions, 'MANAGE_ADMINS')
  let checked = 0
  for (let mask = 0; mask < 1 << all.length; mask++) {
    const permissions = all.filter((_, i) => mask & (1 << i))
    for (const isLicenseOwner of [false, true]) for (const hasTemporaryAdminAccess of [false, true]) for (const isPlatformAdmin of [false, true]) {
      const viewer: Viewer = { permissions, isLicenseOwner, hasTemporaryAdminAccess, isPlatformAdmin }
      const scope = timelineScope(viewer)
      const has = (p: string) => types.hasPermission(permissions, p)
      assert.deepEqual(scope, {
        player: has('PLAYERS_LOOKUP'),
        sessions: has('PLAYERS_LOOKUP'),
        bans: has('MANAGE_BANS'),
        logs: has('VIEW_LOGS'),
        banReasons: has('MANAGE_BANS') && tierOf(viewer),
        logDetails: has('VIEW_LOGS') && tierOf(viewer),
        audit: isPlatformAdmin && has('PLAYERS_LOOKUP'),
      }, JSON.stringify(viewer))
      checked++
    }
  }
  assert.equal(checked, 128 * 8)
  const source = readFileSync(repoPath('Panel/apps/server/src/lib/license-access.ts'), 'utf8')
  const fn = /export function isLicenseAdminTier\([\s\S]*?\n}\n/.exec(source)?.[0] ?? ''
  assert.match(fn, /license\.ownerId === userId/)
  assert.match(fn, /temporaryServerAccesses\?\.length \?\? 0\) > 0/)
  assert.match(fn, /hasPermission\(license\.members\[0\]\?\.permissions \?\? \[\], "MANAGE_ADMINS"\)/, 'the tier formula changed in production; update timelineScope')
})

test('scope: a member with only VIEW_LOGS gets log lines but never ban reasons or player data', () => {
  const scope = timelineScope({ permissions: ['VIEW_LOGS'], isLicenseOwner: false, hasTemporaryAdminAccess: false, isPlatformAdmin: false })
  assert.deepEqual(scope, { player: false, sessions: false, bans: false, logs: true, banReasons: false, logDetails: false, audit: false })
})

test('the unverified list used for the Beta caution is the production list', async () => {
  const types = await importPanelModule('Panel/packages/types/src/index.ts')
  assert.deepEqual(admin().unverifiedDetections, [...types.UNVERIFIED_DETECTIONS])
  assert.ok(types.UNVERIFIED_DETECTIONS.includes('AntiNoCombatDamages'))
})

test('a stored play time that disagrees with the sessions is reported, a matching one is not', () => {
  const base = admin()
  assert.deepEqual(buildTimeline(base).warnings, [])
  const off = buildTimeline({ ...base, player: { ...base.player, playTimeMinutes: 9999 } })
  assert.ok(off.warnings.some((w) => /differs from the stored play time/.test(w)))
  assert.deepEqual(buildTimeline({ ...base, sessions: [] }).warnings, [], 'no sessions recorded: nothing to compare')
})
