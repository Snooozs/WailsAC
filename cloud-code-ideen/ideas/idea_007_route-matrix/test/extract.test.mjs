import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extract, ts } from './load.mjs'

const summarize = (text, tracked = []) => extract.summarizeFile(ts, text, 'x.ts', { trackedCalls: tracked })

test('router declarations, route registrations with line numbers, path, middleware and handler kind', () => {
  const s = summarize(`import { Router } from "express";
export const aRouter = Router({ caseSensitive: true });
const other = Router();
aRouter.get("/a", async (req, res) => { res.json({}) });
aRouter.post("/b/:id", guard, parseBody, handleB);
other.delete(\`/c\`, (req, res) => res.status(204).end());
aRouter.use(limiter, "str");
function notARoute() { return mapOfThings.get("/x", 1, 2) }
`)
  assert.deepEqual(s.routers, ['aRouter', 'other'])
  assert.deepEqual(s.routes.map((r) => [r.router, r.method, r.path, r.line, r.middleware, r.handlerIsRef, r.unit]), [
    ['aRouter', 'GET', '/a', 4, [], false, 'route:4'],
    ['aRouter', 'POST', '/b/:id', 5, ['guard', 'parseBody'], true, 'handleB'],
    ['other', 'DELETE', '/c', 6, [], false, 'route:6'],
  ])
  assert.deepEqual(s.routerUses, [{ router: 'aRouter', line: 7, args: ['limiter', '"str"'] }], 'non-identifier arguments stay as source text')
})

test('an inline function argument is named <inline handler>, not its source', () => {
  const s = summarize(`const app = express(); app.get("/h", (_req, res) => res.json({ ok: true })); app.use(function (req, res, next) { next() });`)
  assert.deepEqual(s.mounts.map((m) => m.args), [['<inline handler>'], ['<inline handler>']])
})

test('a call on something that is not a declared router or app is not a route', () => {
  const s = summarize(`const cache = new Map(); cache.get("/x", () => 1); const r = makeRouter(); r.get("/y", () => 1);`)
  assert.deepEqual(s.routes, [])
})

test('middleware written as calls is reduced to the callee text', () => {
  const s = summarize(`const r = Router(); r.post("/up", upload.array("files", 4), express.raw({ type: "*/*" }), (req, res) => {})`)
  assert.deepEqual(s.routes[0].middleware, ['upload.array', 'express.raw'])
})

test('mounts are read at top level only, in order, with prefix, middleware and the handler of direct routes', () => {
  const s = summarize(`import express from "express";
const app = express();
app.use(securityHeaders);
app.use("/api", requireAuth);
app.use("/api", requireAdmin, adminRouter);
app.post("/hook", express.raw(), handleHook);
app.all("/auth/*splat", toNodeHandler(auth));
if (process.env.X) { app.use("/never", nested) }
`)
  assert.deepEqual(s.appNames, ['app'])
  assert.deepEqual(s.mounts.map((m) => [m.line, m.kind, m.method, m.prefix, m.args, m.handler]), [
    [3, 'use', null, null, ['securityHeaders'], null],
    [4, 'use', null, '/api', ['requireAuth'], null],
    [5, 'use', null, '/api', ['requireAdmin', 'adminRouter'], null],
    [6, 'route', 'POST', '/hook', ['express.raw', 'handleHook'], 'handleHook'],
    [7, 'route', 'ALL', '/auth/*splat', ['toNodeHandler'], 'toNodeHandler'],
  ])
})

test('imports: named, renamed, default and namespace; type-only imports are not runtime imports', () => {
  const s = summarize(`import def, { a, b as c, type T } from "./m.js";
import * as ns from "pkg";
import type { OnlyType } from "./t.js";
import multer from "multer";`)
  assert.deepEqual(s.imports, {
    def: { spec: './m.js', name: 'default' },
    a: { spec: './m.js', name: 'a' },
    c: { spec: './m.js', name: 'b' },
    ns: { spec: 'pkg', name: '*' },
    multer: { spec: 'multer', name: 'default' },
  })
})

test('units: function declarations and function-valued constants are units, with their callees', () => {
  const s = summarize(`async function one(req) { two(); db.ban.count(); }
const two = () => { three() };
export const three = function () { return other.method(1) };
const notAUnit = 5;`)
  assert.deepEqual(Object.keys(s.units).sort(), ['one', 'three', 'two'])
  assert.deepEqual(s.units.one.calls, ['two', 'count'])
  assert.deepEqual(s.units.three.calls, ['method'])
})

test('unit facts: req.user, req.body/query, schema parses, rate limit, verification, statuses, admin reads', () => {
  const s = summarize(`function h(req, res) {
  const u = req.user.id;
  const ok = bodySchema.safeParse(req.body);
  const q = req.query.limit; other.parse(q);
  consumeRateLimit(u); verifyWebhookSignature(req); checkRate(); allowRequest();
  if (!ok.success) return res.status(400).json({});
  res.status(201).json({}); res.status(code).json({});
  return req.user.isAdmin;
}
function g(_req) { return _req.body }
function notReq(request2) { return request2.body }`)
  const h = s.units.h
  assert.equal(h.refsUser, true)
  assert.equal(h.readsBody, true)
  assert.equal(h.readsQuery, true)
  assert.deepEqual(h.parses.sort(), ['bodySchema', 'other'])
  assert.deepEqual(h.rateLimit.sort(), ['allowRequest', 'checkRate', 'consumeRateLimit'])
  assert.deepEqual(h.verifies, ['verifyWebhookSignature'])
  assert.deepEqual(h.statuses, [201, 400], 'only numeric literals, sorted')
  assert.equal(h.checksAdmin, true)
  assert.equal(s.units.g.readsBody, true, '_req counts as the request')
  assert.equal(s.units.notReq.readsBody, false, 'only req/_req/request names are the request')
})

test('JSON.parse is not a schema parse', () => {
  const s = summarize(`function h(req) { const a = JSON.parse(req.body); const b = schema.parse(a); const c = JSON.parse("{}"); }`)
  assert.deepEqual(s.units.h.parses, ['schema'])
})

test('tracked calls keep their string-literal arguments only', () => {
  const s = summarize(`async function h(req) {
  await getLicenseForPermission(req.params.id, req.user, "MANAGE_BANS");
  await getLicenseForPermission(id, user, PERM);
  await untracked("x");
}`, ['getLicenseForPermission'])
  assert.deepEqual(s.units.h.tracked.map((t) => [t.name, t.line, t.strings]), [
    ['getLicenseForPermission', 2, ['MANAGE_BANS']],
    ['getLicenseForPermission', 3, []],
  ])
})

test('findMany: capped only when the argument is an object literal with a take property', () => {
  const s = summarize(`async function h() {
  await db.a.findMany({ where: {}, take: 50 });
  await db.b.findMany({ where: {} });
  await db.c.findMany();
  await db.d.findMany(opts);
  await db.e.findMany({ ...base });
  await db.f.findMany({ "take": 3 });
}`)
  assert.equal(s.units.h.cappedFindMany, 2)
  assert.deepEqual(s.units.h.uncappedFindMany.map((u) => [u.line, u.model]), [[3, 'b'], [4, 'c'], [5, 'd'], [6, 'e']])
})

test('admin gate: only an early return whose whole condition negates isAdmin and answers 401/403/404', () => {
  const s = summarize(`function a(req, res) { if (!req.user!.isAdmin) return res.status(403).json({}) }
function b(req, res) { if (req.user.isAdmin !== true) { res.status(404).end(); return } }
function c(req, res) { if (req.user.isAdmin === false) return res.sendStatus(1) || res.status(401).end() }
function d(req, res) { if (!req.user.isAdmin && owner !== req.user.id) return res.status(403).json({}) }
function e(req, res) { if (!req.user.isAdmin) return res.status(429).json({}) }
function f(req, res) { if (req.user.isAdmin) return res.status(403).json({}) }
function g(req, res) { return req.user.isAdmin ? 1 : 2 }`)
  const gates = Object.fromEntries(Object.entries(s.units).map(([k, u]) => [k, u.adminReturns]))
  assert.deepEqual(gates, { a: 1, b: 1, c: 1, d: 0, e: 0, f: 0, g: 0 })
  assert.equal(s.units.d.checksAdmin, true, 'a conjunction still counts as admin-aware')
})

test('a callee that is also an Object.prototype name is an ordinary name', () => {
  const s = summarize(`function h(x) { x.toString(); x.constructor(); x.hasOwnProperty("a"); }`)
  assert.deepEqual(s.units.h.calls, ['toString', 'constructor', 'hasOwnProperty'])
})
