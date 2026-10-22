// Ground truth for the extractor: execute the real route modules and record what they register.
// `express` is replaced by a recorder; every other import of the module (packages and Panel files)
// is replaced by a chainable stub, so only the module's own top-level registration code runs.
// Nothing here talks to a database or the network, and the Panel files are loaded read-only.
import { importPanelModule, repoPath } from '../../../tools/load-panel-module.mjs'

const CHAINABLE = `
const P = new Proxy(function () {}, {
  get: (_t, key) => key === Symbol.toPrimitive ? () => '' : key === Symbol.iterator ? function* () {} : key === 'then' ? undefined : P,
  apply: () => P,
  construct: () => P,
});
`
const exportsFor = (names) => `${CHAINABLE}\n${names.map((n) => `export const ${n} = P;`).join('\n')}\nexport default P;`

const RECORDER = `
globalThis.__recorded = globalThis.__recorded ?? [];
export function Router(options) {
  const calls = [];
  const target = { __isRecorder: true, calls, options };
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'all', 'use']) {
    target[method] = (...args) => { calls.push({ method, args }); return target; };
  }
  globalThis.__recorded.push(target);
  return target;
}
export default function express() { return Router(); }
export const json = () => () => {};
`

/** Loads one route module with all its imports stubbed and returns the registrations of every router it created. */
const memo = new Map()
export async function recordRoutes(relativePathFromRepo, importedNames) {
  // A module executes once per process (ESM cache), so its recording is kept for later callers.
  if (memo.has(relativePathFromRepo)) return memo.get(relativePathFromRepo)
  const stubs = { express: RECORDER }
  for (const [spec, names] of Object.entries(importedNames)) if (spec !== 'express') stubs[spec] = exportsFor(names)
  globalThis.__recorded = []
  const before = globalThis.__recorded.length
  await importPanelModule(relativePathFromRepo, { stubs })
  const routers = globalThis.__recorded.slice(before)
  const result = routers.map((r) => r.calls.map((c) => ({
    method: c.method.toUpperCase(),
    path: typeof c.args[0] === 'string' ? c.args[0] : null,
    middleware: c.method === 'use' ? c.args.length : c.args.length - 2,
    args: c.args.length,
  })))
  memo.set(relativePathFromRepo, result)
  return result
}
export { repoPath }

// The entry file: `express()` is a recorder, every import is a tagged callable whose name survives, so the
// order of app.use/app.get/... and the identity of each argument can be compared with the extracted mounts.
const TAGGED = `
const tag = (name) => {
  const base = function () {};
  return new Proxy(base, {
    get: (t, key) => key === '__name' ? name : key === Symbol.toPrimitive ? () => '' : key === Symbol.iterator ? function* () {} : key === 'then' ? undefined : tag(name + '.' + String(key)),
    apply: () => tag(name + '()'),
    construct: () => tag(name + '()'),
  });
};
`
const taggedModule = (spec, names, defaultName = `default:${spec}`) => `${TAGGED}\n${names.map((n) => `export const ${n} = tag(${JSON.stringify(n)});`).join('\n')}\nexport default tag(${JSON.stringify(defaultName)});`

const APP_RECORDER = `${TAGGED}
globalThis.__app = { calls: [] };
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'all', 'use'];
const app = new Proxy({}, {
  get: (_t, key) => METHODS.includes(key)
    ? (...args) => { globalThis.__app.calls.push({ method: key, args }); return app }
    : () => app,
});
export default Object.assign(() => app, { raw: tag('express.raw'), json: tag('express.json'), static: tag('express.static') });
`

export async function recordApp(relativePathFromRepo, summary) {
  const stubs = { express: APP_RECORDER }
  const byspec = {}
  for (const [local, imp] of Object.entries(summary.imports)) (byspec[imp.spec] ??= []).push(local)
  for (const [spec, names] of Object.entries(byspec)) {
    if (spec === 'express') continue
    const defaultLocal = Object.entries(summary.imports).find(([, imp]) => imp.spec === spec && imp.name === 'default')?.[0]
    stubs[spec] = taggedModule(spec, names, defaultLocal)
  }
  for (const spec of summary.sideEffectImports) stubs[spec] = 'export {};'
  stubs['node:http'] = taggedModule('node:http', ['createServer'])
  globalThis.__app = { calls: [] }
  await importPanelModule(relativePathFromRepo, { stubs })
  const name = (arg) => String(typeof arg === 'string' ? arg : arg?.__name ?? '<inline handler>').replace(/\(\)$/, '')
  return globalThis.__app.calls
    .filter((c) => !(c.method === 'get' && c.args.length === 1 && typeof c.args[0] === 'string'))
    .map((c) => {
      const hasPrefix = typeof c.args[0] === 'string'
      const rest = hasPrefix ? c.args.slice(1) : c.args
      return { method: c.method === 'use' ? null : c.method.toUpperCase(), prefix: hasPrefix ? c.args[0] : null, args: rest.map(name) }
    })
}
