import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyze, render, sources, ts } from './load.mjs'

const run = (files, vocabulary) => sources.analyzeFileSet(ts, { files, entry: 'index.ts' }, vocabulary)
const row = (matrix, id) => {
  const found = matrix.rows.find((r) => r.id === id)
  assert.ok(found, `no row ${id}; have ${matrix.rows.map((r) => r.id).join(', ')}`)
  return found
}
const names = (r, via) => r.chain.filter((c) => !via || c.via === via).map((c) => c.name)
const rules = (matrix, id) => matrix.findings.filter((f) => f.row === id).map((f) => f.rule).sort()

// A small app with every shape the Panel uses. Router files import one helper file ("lib/").
const APP = {
  'index.ts': `import express from "express";
import { earlyRouter } from "./routes/early.js";
import { licRouter } from "./routes/lic.js";
import { adminRouter } from "./routes/admin.js";
import { lateRouter } from "./routes/late.js";
import { apiRouter } from "./routes/api.js";
const app = express();
app.use(securityHeaders);
app.post("/hook", express.raw(), handleHook);
app.use("/api", requireTrustedOrigin);
app.use("/api", discordAuditMiddleware);
app.use("/api", earlyRouter);
app.use("/api", requireAuth);
app.use("/api", licRouter);
app.use("/api", requireAdmin, adminRouter);
app.use("/api", lateRouter);
app.use("/v1", apiAuthMiddleware, apiRouter);
async function handleHook(req, res) { verifyWebhookSignature(req); }
`,
  'routes/early.ts': `import { Router } from "express";
export const earlyRouter = Router();
earlyRouter.get("/early/ping", (req, res) => res.json({}));
earlyRouter.get("/early/things/:id", async (req, res) => { res.json(await db.thing.findMany({ take: 5 })) });
`,
  'routes/lic.ts': `import { Router } from "express";
import { getLicenseForPermission, getLicenseForOwnerOrPlatformAdmin, getOwnedLicense, hasActiveAccessibleLicense } from "../lib/license-access.js";
import { deepHelper } from "../lib/deep.js";
export const licRouter = Router();
async function loadForBans(req) { return getLicenseForPermission(req.params.id, req.user, "MANAGE_BANS"); }
licRouter.get("/licenses/:id/bans", async (req, res) => { const l = await loadForBans(req); if (!l) return res.status(404).end(); res.json(await db.ban.findMany({ where: {} })) });
licRouter.post("/licenses/:id/console", async (req, res) => { const l = await getLicenseForOwnerOrPlatformAdmin(req.params.id, req.user); const b = schemaA.safeParse(req.body); res.json(b) });
licRouter.post("/licenses/:id/loose", async (req, res) => { const l = await getLicenseForPermission(req.params.id, req.user, "VIEW_LOGS"); res.json(req.body) });
licRouter.get("/licenses/:id/entitled", async (req, res) => { if (!(await hasActiveAccessibleLicense(req.user))) return res.status(403).end(); res.json({}) });
licRouter.get("/licenses/:id/member-level", async (req, res) => { const l = await getOwnedLicense(req.params.id, req.user); res.json(l) });
licRouter.get("/licenses/:id/nothing", async (req, res) => { res.json({}) });
licRouter.get("/mine", async (req, res) => { res.json(await db.key.findMany({ where: { userId: req.user.id }, take: 10 })) });
licRouter.get("/session-only", (req, res) => res.json({}));
licRouter.patch("/licenses/:id/owner-ish", async (req, res) => { const l = await getLicenseForPermission(req.params.id, req.user, "CONFIGURATION"); if (req.user.isAdmin !== true && l.ownerId !== req.user.id) return res.status(403).end(); res.json(schemaB.parse(req.body)) });
licRouter.get("/licenses/:id/health", async (req, res) => { if (!req.user.isAdmin) return res.status(404).end(); res.json(await getLicenseForOwnerOrPlatformAdmin(req.params.id, req.user)) });
licRouter.post("/licenses/:id/deep", async (req, res) => { await deepHelper(req); res.json(req.body) });
licRouter.post("/licenses/:id/shared-list", async (req, res) => { await getLicenseForPermission(req.params.id, req.user, "VIEW_LOGS"); res.json(await helperWithList()) });
`,
  'routes/admin.ts': `import { Router } from "express";
export const adminRouter = Router();
adminRouter.get("/admin/users", async (req, res) => { res.json(await db.user.findMany({ orderBy: {} })) });
adminRouter.post("/admin/users", (req, res) => { res.status(410).end() });
adminRouter.post("/admin/users", upload.single("f"), async (req, res) => { res.json(req.body) });
`,
  'routes/late.ts': `import { Router } from "express";
export const lateRouter = Router();
lateRouter.get("/admin/late", (req, res) => res.json({}));
lateRouter.get("/admin/late-gated", (req, res) => { if (!req.user.isAdmin) return res.status(403).end(); res.json({}) });
lateRouter.get("/not-admin-path", (req, res) => res.json({}));
`,
  'routes/api.ts': `import { Router } from "express";
export const apiRouter = Router();
apiRouter.use(extraLimiter);
apiRouter.get("/stats", (req, res) => res.json({}));
apiRouter.post("/verify", (req, res) => res.json({}));
`,
  'lib/license-access.ts': `export async function getLicenseForPermission(id, user, perm) { if (user.isAdmin) return {}; return null }
export async function getLicenseForOwnerOrPlatformAdmin(id, user) { return user.isAdmin ? {} : null }
export async function getOwnedLicense(id, user) { return {} }
export async function hasActiveAccessibleLicense(user) { return user.isAdmin === true }
`,
  'lib/deep.ts': `import { level2 } from "./deeper.js";
export async function deepHelper(req) { await level2(req); }
`,
  'lib/deeper.ts': `import { getLicenseForPermission } from "./license-access.js";
export async function level2(req) { await level3(req); }
async function level3(req) { await level4(req); }
async function level4(req) { await getLicenseForPermission(req.params.id, req.user, "DEEP"); }
`,
}

const matrix = run(APP)

test('route count, ids use the mount prefix, and shared files give no routes of their own', () => {
  assert.equal(matrix.rows.length, 23, 'early 2, lic 12, admin 3, late 3, api 2 (router.use is not a route), plus the direct app route /hook')
  assert.ok(row(matrix, 'POST /hook'))
  assert.ok(row(matrix, 'GET /api/licenses/:id/bans'))
  assert.ok(row(matrix, 'GET /v1/stats'))
})

test('mount order: middleware registered before a mount applies, a router mounted before requireAuth has no session', () => {
  const early = row(matrix, 'GET /api/early/ping')
  assert.deepEqual(names(early), ['securityHeaders', 'requireTrustedOrigin', 'discordAuditMiddleware'])
  assert.equal(early.class, 'public', 'mounted above requireAuth: nobody has checked the session')
  assert.deepEqual(names(row(matrix, 'GET /api/session-only')), ['securityHeaders', 'requireTrustedOrigin', 'discordAuditMiddleware', 'requireAuth'])
})

test('a middleware on an earlier mount also guards every later router (fall-through) and is flagged as positional', () => {
  const late = row(matrix, 'GET /api/admin/late')
  assert.ok(late.chain.some((c) => c.name === 'requireAdmin' && c.via === 'fall-through'))
  assert.equal(late.class, 'admin')
  assert.ok(late.flags.includes('positional-guard'))
  assert.deepEqual(rules(matrix, 'GET /api/admin/late'), ['R3'])
  const own = row(matrix, 'GET /api/admin/users')
  assert.ok(own.chain.some((c) => c.name === 'requireAdmin' && c.via === 'mount'))
  assert.ok(!own.flags.includes('positional-guard'), 'the router carries its own guard through its mount line')
  assert.ok(!row(matrix, 'GET /api/admin/late-gated').flags.includes('positional-guard'), 'an explicit isAdmin gate in the handler is not only positional')
})

test('prefix scoping: a guard on /api does not apply to /v1 or to a direct app route above it', () => {
  assert.ok(!row(matrix, 'GET /v1/stats').chain.some((c) => c.name === 'requireAuth' || c.name === 'requireAdmin'))
  assert.deepEqual(names(row(matrix, 'POST /hook')), ['securityHeaders', 'express.raw'])
  assert.equal(row(matrix, 'POST /hook').class, 'public')
  assert.deepEqual(row(matrix, 'POST /hook').verifies, ['verifyWebhookSignature'], 'a public route shows its signature check')
  const a = run({ ...APP, 'index.ts': APP['index.ts'].replace('app.use("/api", requireAdmin, adminRouter);', 'app.use("/api/other", requireAdmin, adminRouter);') })
  assert.ok(!row(a, 'GET /api/other/admin/users').chain.some((c) => c.name === 'requireAdmin' && c.via === 'fall-through'))
  assert.equal(a.rows.find((r) => r.id === 'GET /api/admin/late').class, 'session-only', 'a guard on another prefix does not leak onto this one')
})

test('a guard prefix matches whole path segments: /api/a does not guard /api/abc', () => {
  const app = {
    ...APP,
    'index.ts': APP['index.ts'].replace('app.use("/api", requireAdmin, adminRouter);', 'app.use("/api/a", requireAdmin, adminRouter);').replace('app.use("/api", lateRouter);', 'app.use("/api", lateRouter);\napp.use("/api/abc", abcRouter);').replace('import { apiRouter }', 'import { abcRouter } from "./routes/abc.js";\nimport { apiRouter }'),
    'routes/abc.ts': 'import { Router } from "express";\nexport const abcRouter = Router();\nabcRouter.get("/x", (req, res) => res.json({}));\nabcRouter.get("/", (req, res) => res.json({}));\n',
  }
  const m = run(app)
  assert.ok(m.rows.find((r) => r.id === 'GET /api/a/admin/users').chain.some((c) => c.name === 'requireAdmin' && c.via === 'mount'))
  assert.ok(!m.rows.find((r) => r.id === 'GET /api/abc/x').chain.some((c) => c.name === 'requireAdmin'), 'a segment-wise prefix: /api/a is not a parent of /api/abc')
  assert.ok(m.rows.find((r) => r.id === 'GET /api/abc/'), 'a router root path joins to a trailing slash')
})

test('any parameter ending in Id counts as an id parameter (R1), not only :id', () => {
  const m = run({ ...APP, 'routes/lic.ts': APP['routes/lic.ts'] + 'licRouter.get("/things/:licenseId/x", (req, res) => res.json({}));\nlicRouter.get("/things/:valid/y", (req, res) => res.json({}));\n' })
  assert.ok(m.rows.find((r) => r.id === 'GET /api/things/:licenseId/x').flags.includes('no-access-evidence'))
  assert.ok(!m.rows.find((r) => r.id === 'GET /api/things/:valid/y').flags.includes('no-access-evidence'), ':valid is not an id parameter')
})

test('api-key and shared-secret classes come from the chain; router-level use() is a router guard', () => {
  const stats = row(matrix, 'GET /v1/stats')
  assert.equal(stats.class, 'api-key')
  assert.ok(stats.chain.some((c) => c.name === 'extraLimiter' && c.via === 'router'))
  const secret = run({ ...APP, 'routes/api.ts': APP['routes/api.ts'].replace('apiRouter.get("/stats", ', 'apiRouter.get("/stats", requireTrialBotSecret, ') })
  assert.ok(secret.rows.find((r) => r.id === 'GET /v1/stats').chain.some((c) => c.name === 'requireTrialBotSecret' && c.via === 'route'))
  const onlySecret = run({ ...APP, 'index.ts': APP['index.ts'].replace('app.use("/v1", apiAuthMiddleware, apiRouter);', 'app.use("/v1", apiRouter);'), 'routes/api.ts': APP['routes/api.ts'].replace('apiRouter.get("/stats", ', 'apiRouter.get("/stats", requireTrialBotSecret, ') })
  assert.equal(onlySecret.rows.find((r) => r.id === 'GET /v1/stats').class, 'shared-secret')
})

test('access evidence: permission string, owner, entitlement, through a local helper, and the class names them', () => {
  const bans = row(matrix, 'GET /api/licenses/:id/bans')
  assert.equal(bans.class, 'license:MANAGE_BANS')
  assert.deepEqual(bans.evidence.filter((e) => e.kind === 'perm').map((e) => [e.name, e.detail, e.via]), [['getLicenseForPermission', '"MANAGE_BANS"', ['loadForBans']]])
  assert.equal(row(matrix, 'POST /api/licenses/:id/console').class, 'license:owner')
  assert.equal(row(matrix, 'GET /api/licenses/:id/entitled').class, 'entitlement')
})

test('membership-level access (any member, even without granted permissions) is its own class, weaker than owner or a permission', () => {
  assert.equal(row(matrix, 'GET /api/licenses/:id/member-level').class, 'license:member')
  assert.equal(row(matrix, 'GET /api/licenses/:id/member-level').evidence[0].kind, 'member')
  const both = run({ ...APP, 'routes/lic.ts': APP['routes/lic.ts'].replace('const l = await getOwnedLicense(req.params.id, req.user); res.json(l)', 'await getOwnedLicense(req.params.id, req.user); await getLicenseForPermission(req.params.id, req.user, "VIEW_LOGS"); res.json({})') })
  assert.equal(both.rows.find((r) => r.id === 'GET /api/licenses/:id/member-level').class, 'license:VIEW_LOGS', 'the strongest evidence present names the class, all evidence stays listed')
  assert.equal(both.rows.find((r) => r.id === 'GET /api/licenses/:id/member-level').evidence.filter((e) => e.kind !== 'user').length, 2)
})

test('traversal does not descend into the access primitives: their isAdmin reads are not the route\'s', () => {
  assert.equal(row(matrix, 'GET /api/licenses/:id/bans').class, 'license:MANAGE_BANS', 'no +admin-aware although getLicenseForPermission reads isAdmin')
  assert.ok(!row(matrix, 'GET /api/licenses/:id/bans').evidence.some((e) => e.kind === 'admin-check'))
})

test('admin gate versus admin-aware: an early isAdmin return is a gate, a conjunction is only aware', () => {
  assert.equal(row(matrix, 'GET /api/licenses/:id/health').class, 'license:owner+admin-gate')
  assert.equal(row(matrix, 'PATCH /api/licenses/:id/owner-ish').class, 'license:CONFIGURATION+admin-aware')
})

test('a route with an id parameter and no access evidence is a violation (R1); user-scoped and session-only are not', () => {
  const nothing = row(matrix, 'GET /api/licenses/:id/nothing')
  assert.equal(nothing.class, 'session-only')
  assert.ok(nothing.flags.includes('no-access-evidence'))
  assert.deepEqual(rules(matrix, 'GET /api/licenses/:id/nothing'), ['R1'])
  assert.equal(row(matrix, 'GET /api/mine').class, 'user-scoped')
  assert.ok(!row(matrix, 'GET /api/mine').flags.includes('no-access-evidence'))
  const early = row(matrix, 'GET /api/early/things/:id')
  assert.equal(early.class, 'public')
  assert.ok(early.flags.includes('no-access-evidence'), 'a public route with an id is flagged too')
})

test('evidence found by following helpers across files up to the depth limit, and not beyond', () => {
  const deep = row(matrix, 'POST /api/licenses/:id/deep')
  assert.equal(deep.class, 'license:DEEP', 'handler → deepHelper → level2 → level3 → level4 is depth 4')
  assert.deepEqual(deep.evidence.find((e) => e.kind === 'perm').via, ['deepHelper', 'level2', 'level3', 'level4'])
  const chain = `import { getLicenseForPermission } from "./license-access.js";
export async function a1(req) { await a2(req) }
async function a2(req) { await a3(req) }
async function a3(req) { await a4(req) }
async function a4(req) { await a5(req) }
async function a5(req) { await getLicenseForPermission(req.params.id, req.user, "FIVE") }
export async function b1(req) { await b2(req) }
async function b2(req) { await b3(req) }
async function b3(req) { await b4(req) }
async function b4(req) { await getLicenseForPermission(req.params.id, req.user, "FOUR") }
`
  const limits = run({
    ...APP,
    'lib/chain.ts': chain,
    'routes/lic.ts': `import { a1, b1 } from "../lib/chain.js";\n${APP['routes/lic.ts']}licRouter.get("/licenses/:id/four", async (req, res) => { await b1(req); res.json({}) });\nlicRouter.get("/licenses/:id/five", async (req, res) => { await a1(req); res.json({}) });\n`,
  })
  assert.equal(limits.rows.find((r) => r.id === 'GET /api/licenses/:id/four').class, 'license:FOUR', 'the guard in the fourth helper is found')
  assert.equal(limits.rows.find((r) => r.id === 'GET /api/licenses/:id/five').class, 'session-only', 'the guard in the fifth helper is out of reach, and R1 says so')
  assert.ok(limits.rows.find((r) => r.id === 'GET /api/licenses/:id/five').flags.includes('no-access-evidence'))
})

test('body validation: a schema parse reachable from the handler counts; req.body without one is R4', () => {
  assert.equal(row(matrix, 'POST /api/licenses/:id/console').validation.body, 'schema:schemaA')
  assert.equal(row(matrix, 'PATCH /api/licenses/:id/owner-ish').validation.body, 'schema:schemaB')
  const loose = row(matrix, 'POST /api/licenses/:id/loose')
  assert.equal(loose.validation.body, 'none')
  assert.deepEqual(rules(matrix, 'POST /api/licenses/:id/loose'), ['R4'])
  assert.deepEqual(rules(matrix, 'POST /api/licenses/:id/deep'), ['R4'], 'a route that reads the body in the handler and parses nowhere')
  assert.equal(row(matrix, 'GET /api/session-only').validation.body, 'n/a')
})

test('a signature check substitutes for a schema on a raw webhook body; JSON.parse alone is not validation', () => {
  const m = run({ ...APP, 'index.ts': APP['index.ts'].replace('async function handleHook(req, res) { verifyWebhookSignature(req); }', 'async function handleHook(req, res) { const p = JSON.parse(req.body.toString()); verifyWebhookSignature(p); }') })
  const hook = m.rows.find((r) => r.id === 'POST /hook')
  assert.equal(hook.validation.body, 'signature:verifyWebhookSignature')
  assert.ok(!hook.flags.includes('unvalidated-body'))
  const bare = run({ ...APP, 'index.ts': APP['index.ts'].replace('async function handleHook(req, res) { verifyWebhookSignature(req); }', 'async function handleHook(req, res) { const p = JSON.parse(req.body.toString()); }') })
  const raw = bare.rows.find((r) => r.id === 'POST /hook')
  assert.equal(raw.validation.body, 'none')
  assert.ok(raw.flags.includes('unvalidated-body'))
})

test('lists: take caps, uncapped findMany is attributed to the route\'s own file only', () => {
  assert.equal(row(matrix, 'GET /api/mine').list.capped, 1)
  assert.ok(!row(matrix, 'GET /api/mine').flags.includes('uncapped-list'))
  const bans = row(matrix, 'GET /api/licenses/:id/bans')
  assert.deepEqual(bans.list.uncapped.map((u) => u.model), ['ban'])
  assert.ok(bans.flags.includes('uncapped-list'))
  const lib = run({ ...APP, 'lib/license-access.ts': APP['lib/license-access.ts'] + 'export async function helperWithList() { return db.x.findMany({}) }\n', 'routes/lic.ts': APP['routes/lic.ts'].replace('import { deepHelper }', 'import { helperWithList } from "../lib/license-access.js";\nimport { deepHelper }') })
  assert.ok(!lib.rows.find((r) => r.id === 'POST /api/licenses/:id/shared-list').flags.includes('uncapped-list'), 'a shared helper is not blamed on every caller')
})

test('duplicate method and path in one router: the later one is shadowed (R2)', () => {
  const second = matrix.rows.filter((r) => r.id === 'POST /api/admin/users')
  assert.equal(second.length, 2)
  assert.deepEqual(second[0].flags.filter((f) => f.startsWith('shadowed')), [])
  assert.deepEqual(second[1].flags.filter((f) => f.startsWith('shadowed')), [`shadowed-by-line-${second[0].line}`])
  assert.ok(matrix.findings.some((f) => f.rule === 'R2' && f.row === 'POST /api/admin/users'))
})

test('audit coverage: a mutating route without the audit middleware in its chain is R6; GET never is', () => {
  assert.equal(row(matrix, 'POST /api/licenses/:id/console').audited, true)
  assert.equal(row(matrix, 'POST /v1/verify').audited, false)
  assert.ok(row(matrix, 'POST /v1/verify').flags.includes('unaudited-mutation'))
  assert.ok(!row(matrix, 'GET /v1/stats').flags.includes('unaudited-mutation'))
  assert.ok(row(matrix, 'POST /hook').flags.includes('unaudited-mutation'))
})

test('an /api/admin path without an admin guard is a violation (R7)', () => {
  const moved = run({ ...APP, 'index.ts': APP['index.ts'].replace('app.use("/api", earlyRouter);\n', '').replace('app.use("/api", lateRouter);', 'app.use("/api", lateRouter);\napp.use("/api", earlyRouter);') .replace('app.use("/api", requireAdmin, adminRouter);', 'app.use("/api", adminRouter);') })
  assert.ok(moved.rows.find((r) => r.id === 'GET /api/admin/users').flags.includes('admin-path-not-admin'))
  assert.ok(moved.findings.some((f) => f.rule === 'R7' && f.row === 'GET /api/admin/users' && f.severity === 'violation'))
  assert.ok(!matrix.findings.some((f) => f.rule === 'R7'), 'the intact app has none')
})

test('vocabulary names that appear nowhere in the source are reported as blind (R8), so a rename cannot hide a guard', () => {
  const vocabulary = analyze.PANEL_VOCABULARY
  const all = [...Object.values(vocabulary.chain).flat(), ...vocabulary.perm, ...vocabulary.owner, ...vocabulary.entitlement, ...vocabulary.scope]
  // independent oracle: a plain word search over the file texts
  const absent = all.filter((n) => !Object.values(APP).some((t) => new RegExp(`\\b${n}\\b`).test(t))).sort()
  assert.ok(absent.length > 3, 'the fixture really lacks several names')
  const reported = matrix.findings.filter((f) => f.rule === 'R8').map((f) => f.message.match(/"([^"]+)"/)[1]).sort()
  assert.deepEqual(reported, absent)
  assert.ok(matrix.findings.filter((f) => f.rule === 'R8').every((f) => f.severity === 'blind'))
  const renamed = run({ ...APP, 'index.ts': APP['index.ts'].replaceAll('requireAuth', 'requireSession') })
  assert.ok(renamed.findings.some((f) => f.rule === 'R8' && f.message.includes('"requireAuth"')))
  assert.equal(renamed.rows.find((r) => r.id === 'GET /api/session-only').class, 'public', 'without the vocabulary the route looks public, and R8 says why')
})

test('a router that declares routes but is never mounted is reported (R9)', () => {
  const m = run({ ...APP, 'routes/orphan.ts': `import { Router } from "express";\nexport const orphanRouter = Router();\norphanRouter.get("/orphan", (req, res) => res.json({}));\nconst emptyRouter = Router();\n` })
  assert.deepEqual(m.findings.filter((f) => f.rule === 'R9').map((f) => [f.severity, f.where, f.message.includes('orphanRouter')]), [['warn', 'routes/orphan.ts', true]])
  assert.ok(!matrix.findings.some((f) => f.rule === 'R9'), 'every router of the intact app is mounted')
  assert.ok(!m.rows.some((r) => r.path.includes('orphan')), 'an unmounted router yields no rows')
})

test('Object.prototype names in calls do not break traversal', () => {
  const m = run({ ...APP, 'routes/lic.ts': APP['routes/lic.ts'].replace('licRouter.get("/session-only", (req, res) => res.json({}));', 'licRouter.get("/session-only", (req, res) => { String(req).toString(); req.hasOwnProperty("x"); res.json({}) });') })
  assert.equal(m.rows.find((r) => r.id === 'GET /api/session-only').class, 'session-only')
})

test('the snapshot is stable for a route moving down the file and changes when a guard changes', () => {
  const snap = (m) => JSON.stringify(render.snapshot(m))
  const base = snap(matrix)
  assert.equal(snap(run({ ...APP, 'routes/early.ts': `\n\n\n${APP['routes/early.ts']}` })), base, 'line numbers are not part of the baseline')
  assert.notEqual(snap(run({ ...APP, 'index.ts': APP['index.ts'].replace('app.use("/api", requireAdmin, adminRouter);', 'app.use("/api", adminRouter);') })), base)
})
