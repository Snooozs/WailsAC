// Differential test: what the extractor reads from the text equals what the real modules register when executed.
// Needs the Panel sources (read-only) and TypeScript; skipped, never faked, when they are absent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { sources, ts } from './load.mjs'
import { recordApp, recordRoutes } from './runtime.mjs'

const PANEL_SRC = new URL('../../../../Panel/apps/server/src', import.meta.url).pathname
const present = existsSync(`${PANEL_SRC}/index.ts`)
const matrix = present ? sources.analyzeFileSet(ts, sources.readSourceTree(PANEL_SRC)) : null

/** Differences between the extracted registrations of a file and the executed ones; empty means equal. */
function diffRegistrations(file, summary, recorded) {
  const problems = []
  if (recorded.length !== summary.routers.length) return [`${file}: router count ${summary.routers.length} vs ${recorded.length}`]
  summary.routers.forEach((router, i) => {
    const extracted = [
      ...summary.routes.filter((r) => r.router === router).map((r) => ({ line: r.line, method: r.method, path: r.path, middleware: r.middleware.length })),
      ...summary.routerUses.filter((u) => u.router === router).map((u) => ({ line: u.line, method: 'USE', path: null, middleware: u.args.length })),
    ].sort((a, b) => a.line - b.line)
    const executed = recorded[i]
    if (extracted.length !== executed.length) { problems.push(`${file} ${router}: ${extracted.length} extracted vs ${executed.length} executed`); return }
    extracted.forEach((e, k) => {
      const x = executed[k]
      const where = `${file}:${e.line}`
      if (e.method !== x.method) problems.push(`${where}: method ${e.method} vs ${x.method}`)
      if (e.path !== null && e.path !== x.path) problems.push(`${where}: path ${e.path} vs ${x.path}`)
      if (e.middleware !== x.middleware) problems.push(`${where}: middleware ${e.middleware} vs ${x.middleware}`)
    })
  })
  return problems
}

const importsOf = (summary) => {
  const imported = {}
  for (const [local, imp] of Object.entries(summary.imports)) (imported[imp.spec] ??= []).push(local)
  return imported
}

test('every route module: the extracted registrations equal the executed ones, router by router and in order', { skip: !present && 'Panel sources not found' }, async () => {
  let routers = 0
  let registrations = 0
  for (const [file, summary] of Object.entries(matrix.summaries)) {
    if (!file.startsWith('routes/') || summary.routers.length === 0) continue
    const recorded = await recordRoutes(`Panel/apps/server/src/${file}`, importsOf(summary))
    assert.deepEqual(diffRegistrations(file, summary, recorded), [])
    routers += summary.routers.length
    registrations += recorded.flat().length
  }
  assert.ok(routers >= 20 && registrations >= 90, `${routers} routers, ${registrations} registrations`)
})

test('the entry file: the executed app.use/app.post/app.all sequence equals the extracted mounts, argument by argument', { skip: !present && 'Panel sources not found' }, async () => {
  const mounts = matrix.summaries['index.ts'].mounts
  const executed = await recordApp('Panel/apps/server/src/index.ts', matrix.summaries['index.ts'])
  assert.equal(executed.length, mounts.length)
  mounts.forEach((m, i) => {
    const x = executed[i]
    const where = `index.ts:${m.line}`
    assert.equal(m.method, x.method, `${where}: method`)
    assert.equal(m.prefix, x.prefix, `${where}: prefix`)
    assert.deepEqual(m.args, x.args, `${where}: arguments in order`)
  })
  assert.ok(mounts.length >= 30)
})

test('the comparison is not vacuous: altered extractions are reported as differences', { skip: !present && 'Panel sources not found' }, async () => {
  const file = 'routes/bans.ts'
  const summary = matrix.summaries[file]
  const recorded = await recordRoutes(`Panel/apps/server/src/${file}`, importsOf(summary))
  assert.deepEqual(diffRegistrations(file, summary, recorded), [])
  const swapped = structuredClone(summary)
  swapped.routes[0].method = 'POST'
  assert.equal(diffRegistrations(file, swapped, recorded).length, 1)
  const renamed = structuredClone(summary)
  renamed.routes[1].path = '/licenses/:id/other'
  assert.equal(diffRegistrations(file, renamed, recorded).length, 1)
  const dropped = structuredClone(summary)
  dropped.routes.pop()
  assert.equal(diffRegistrations(file, dropped, recorded).length, 1)
  const moreMiddleware = structuredClone(summary)
  moreMiddleware.routes[0].middleware.push('x')
  assert.equal(diffRegistrations(file, moreMiddleware, recorded).length, 1)
})
