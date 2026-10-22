// The matrix of the real Panel, checked against independent evidence: text counts, the source lines
// themselves, structural invariants of the result, and classes I confirmed by reading each handler.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { render, sources, ts } from './load.mjs'

const SRC = new URL('../../../../Panel/apps/server/src', import.meta.url).pathname
const present = existsSync(`${SRC}/index.ts`)
const skip = !present && 'Panel sources not found'
const set = present ? sources.readSourceTree(SRC) : null
const matrix = present ? sources.analyzeFileSet(ts, set) : null
const row = (id) => {
  const found = matrix.rows.find((r) => r.id === id)
  assert.ok(found, `no row ${id}`)
  return found
}

test('route count equals an independent text count (router calls in route files plus direct app routes)', { skip }, () => {
  let routerCalls = 0
  for (const [file, text] of Object.entries(set.files)) {
    if (!file.startsWith('routes/')) continue
    routerCalls += (text.match(/^\w+Router\.(get|post|put|patch|delete|all)\(/gm) ?? []).length
  }
  const direct = (set.files['index.ts'].match(/^app\.(get|post|put|patch|delete|all)\(/gm) ?? []).length
  // app.get("/healthz", ...) is a direct route; `app.get("trust proxy fn")` sits inside an expression, not at line start
  assert.equal(matrix.rows.length, routerCalls + direct)
  assert.ok(matrix.rows.length >= 100, `${matrix.rows.length} routes`)
})

test('every router declared in a route file is mounted exactly once in index.ts (independent text check)', { skip }, () => {
  const index = set.files['index.ts']
  for (const [file, text] of Object.entries(set.files)) {
    if (!file.startsWith('routes/')) continue
    for (const m of text.matchAll(/export const (\w+Router) = Router\(/g)) {
      const mounts = (index.match(new RegExp(`app\\.use\\([^)]*\\b${m[1]}\\b`, 'g')) ?? []).length
      assert.equal(mounts, 1, `${m[1]} (${file}) is mounted ${mounts} times`)
    }
  }
  assert.ok(!matrix.findings.some((f) => f.rule === 'R9'))
})

test('every row points at the source line that registers it: method, path and file are in the text', { skip }, () => {
  for (const r of matrix.rows) {
    if (r.router === 'app') continue
    // a registration may break after the opening parenthesis, so read the call's first two lines
    const lines = set.files[r.file].split('\n')
    const text = `${lines[r.line - 1]}\n${lines[r.line] ?? ''}`
    assert.ok(lines[r.line - 1].includes(`.${r.method.toLowerCase()}(`), `${r.file}:${r.line} ${r.id}: ${lines[r.line - 1].trim().slice(0, 80)}`)
    assert.ok(text.includes(`"${r.path.replace(/^\/(api|v1|internal)/, '')}"`), `${r.file}:${r.line} ${r.id}: path`)
  }
})

test('the guard classes follow the mount structure of the whole app', { skip }, () => {
  for (const r of matrix.rows) {
    if (r.path.startsWith('/v1/')) assert.equal(r.class, 'api-key', r.id)
    if (r.path.startsWith('/internal/')) assert.equal(r.class, 'shared-secret', r.id)
    if (r.path.startsWith('/api/admin/')) assert.equal(r.class, 'admin', r.id)
    if (r.class === 'admin') assert.ok(r.path.startsWith('/api/admin/'), `${r.id} is admin but not under /api/admin`)
    if (r.path.startsWith('/api/') && r.class !== 'public') {
      const order = ['requireTrustedOrigin', 'discordAuditMiddleware', 'requireAuth'].map((n) => r.chain.findIndex((c) => c.name === n))
      assert.ok(order.every((i) => i >= 0) && order[0] < order[1] && order[1] < order[2], `${r.id}: origin, audit, session in this order`)
    }
  }
  assert.deepEqual(matrix.rows.filter((r) => r.class === 'public').map((r) => r.id).sort(), ['ALL /api/auth/*splat', 'GET /healthz', 'POST /api/payments/webhook/heleket'])
})

test('classes of routes whose handlers I read (access call and permission string checked in the source)', { skip }, () => {
  const expected = {
    'GET /api/licenses/:id/bans': 'license:MANAGE_BANS',
    'POST /api/licenses/:id/bans': 'license:MANAGE_BANS',
    'DELETE /api/bans/:id': 'license:MANAGE_BANS',
    'GET /api/licenses/:id/logs': 'license:VIEW_LOGS',
    'GET /api/licenses/:id/evidence/:captureId': 'license:MANAGE_BANS',
    'GET /api/licenses/:id/evidence/:captureId/:fileName': 'license:MANAGE_BANS',
    'POST /api/licenses/:id/console/execute': 'license:owner',
    'POST /api/licenses/:id/live-players/:serverId/ban': 'license:MANAGE_BANS',
    'POST /api/licenses/:id/webrtc/offer': 'license:PLAYERS_LOOKUP',
    'PUT /api/licenses/:id/globe/allowed-countries': 'license:CONFIGURATION+admin-aware',
    'PATCH /api/licenses/:id/policy': 'license:CONFIGURATION+admin-aware',
    'GET /api/licenses/:id/health': 'license:member+admin-gate',
    'GET /api/licenses/:id/info': 'license:member',
    'POST /api/licenses/:id/members': 'license:owner+admin-aware',
    'POST /api/api-keys': 'license:member',
    'DELETE /api/api-keys/:id': 'user-scoped',
    'GET /api/versions': 'entitlement',
    'GET /api/versions/download': 'entitlement',
    'GET /api/stats/global': 'session-only',
    'GET /api/licenses': 'scoped-list',
    'GET /api/admin/users': 'admin',
    'GET /api/admin/servers/:id/devlogs': 'admin',
    'POST /internal/trial-keys': 'shared-secret',
    'GET /v1/bans/recent': 'api-key',
  }
  for (const [id, klass] of Object.entries(expected)) assert.equal(row(id).class, klass, id)
})

test('the evidence route reaches its permission through a local helper, and says so', { skip }, () => {
  const perm = row('GET /api/licenses/:id/evidence/:captureId').evidence.find((e) => e.kind === 'perm')
  assert.deepEqual([perm.name, perm.detail, perm.via], ['getLicenseForPermission', '"MANAGE_BANS"', ['getAuthorizedEvidence']])
  const members = row('POST /api/licenses/:id/members').evidence.filter((e) => e.kind === 'owner').map((e) => e.name).sort()
  assert.deepEqual(members, ['getLicenseForExplicitPlatformAdminMembership', 'getLicenseForOwnerOrPlatformAdmin'], 'both branches of the membership-management helper')
})

test('findings on the current source: one shadowed route, no violation, no stale vocabulary', { skip }, () => {
  const serious = matrix.findings.filter((f) => f.severity !== 'info')
  assert.deepEqual(serious.map((f) => [f.rule, f.row, f.where]), [['R2', 'POST /api/admin/versions/bundle', 'routes/admin.ts:738']])
  const first = matrix.rows.find((r) => r.id === 'POST /api/admin/versions/bundle')
  assert.equal(first.line, 729)
  // Confirmed by reading routes/admin.ts: the first handler answers 410 and never calls next(), so the second one is unreachable.
  assert.deepEqual(first.statuses, [410])
})

test('state-changing routes outside the audit middleware are exactly the three I confirmed by reading index.ts', { skip }, () => {
  assert.deepEqual(matrix.rows.filter((r) => r.flags.includes('unaudited-mutation')).map((r) => r.id).sort(),
    ['POST /api/payments/webhook/heleket', 'POST /internal/trial-keys', 'POST /v1/auth/verify'])
})

test('uncapped lists: the ban list is among them (bans.ts:19 reads the whole active ban set with identifiers), logs are capped', { skip }, () => {
  const bans = row('GET /api/licenses/:id/bans')
  assert.deepEqual(bans.list.uncapped.map((u) => [u.model, u.line]), [['ban', 19]])
  assert.equal(row('GET /api/licenses/:id/logs').list.capped, 1)
  assert.ok(!row('GET /api/licenses/:id/logs').flags.includes('uncapped-list'))
  assert.match(set.files['routes/bans.ts'].split('\n')[18], /db\.ban\.findMany\(\{/)
})

test('the snapshot keeps the route-level and mount-level guards, so a baseline notices their removal', { skip }, () => {
  const snap = render.snapshot(matrix)
  const find = (id) => snap.rows.find((r) => r.id === id)
  assert.ok(find('POST /internal/trial-keys').chain.includes('requireTrialBotSecret@route'))
  assert.ok(find('GET /api/admin/users').chain.includes('requireAdmin@mount'))
  assert.ok(find('GET /api/admin/servers/:id/devlogs').chain.includes('requireAdmin@fall-through'))
  assert.ok(find('POST /api/admin/versions/hotfix/files').chain.includes('releaseFileUpload.array@route'))
})

test('markdown and snapshot render the same rows; the snapshot carries no line numbers', { skip }, () => {
  const md = render.renderMarkdown(matrix, {})
  for (const r of matrix.rows) assert.ok(md.includes(`\`${r.id}\``), r.id)
  const snap = render.snapshot(matrix)
  assert.equal(snap.rows.length, matrix.rows.length)
  assert.ok(!JSON.stringify(snap).match(/"line"/))
})
