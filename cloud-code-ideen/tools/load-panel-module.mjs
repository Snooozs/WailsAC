// Loads REAL production TypeScript modules read-only, without node_modules, by teaching Node's
// resolver where the workspace package "@wails/types" lives. Works for modules that only use
// erasable TypeScript syntax and import siblings with ".ts" extensions or "@wails/types".
// Nothing is copied or modified; the production file is executed in place.
// Packages that are not installed here (native modules) can be replaced per call with stubs:
//   importPanelModule(path, { stubs: { '@node-rs/argon2': 'export const hash = () => { throw new Error("stub") }' } })
// A stub only exists to satisfy linking; code that calls it fails loudly instead of pretending.
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const REPO = resolve(new URL('../..', import.meta.url).pathname)
let registered = false
const stubSources = new Map()

export const repoPath = (...parts) => resolve(REPO, ...parts)

export async function importPanelModule(relativePathFromRepo, options = {}) {
  const stubs = options.stubs ?? {}
  // Stubs are applied through the same hook; registering again per distinct stub set keeps calls independent.
  const stubKey = JSON.stringify(Object.entries(stubs).sort())
  if (!registered || !stubSources.has(stubKey)) {
    const stubUrls = Object.fromEntries(Object.entries(stubs).map(([name, source]) => [name, `data:text/javascript,${encodeURIComponent(source)}`]))
    const hooks = `
      const target = ${JSON.stringify(pathToFileURL(resolve(REPO, 'Panel/packages/types/src/index.ts')).href)};
      const stubs = ${JSON.stringify(stubUrls)};
      export async function resolve(specifier, context, next) {
        if (specifier === '@wails/types') return { url: target, shortCircuit: true };
        if (Object.prototype.hasOwnProperty.call(stubs, specifier)) return { url: stubs[specifier], shortCircuit: true };
        try {
          return await next(specifier, context);
        } catch (error) {
          // The Panel imports its own TypeScript as "./x.js". Node does not map that to x.ts, so retry once.
          if (error && error.code === 'ERR_MODULE_NOT_FOUND' && /^\\.{1,2}\\/.*\\.js$/.test(specifier)) {
            return next(specifier.slice(0, -3) + '.ts', context);
          }
          throw error;
        }
      }`
    register(`data:text/javascript,${encodeURIComponent(hooks)}`)
    registered = true
    stubSources.set(stubKey, true)
  }
  const absolute = relativePathFromRepo.startsWith("/") ? relativePathFromRepo : resolve(REPO, relativePathFromRepo)
  return import(pathToFileURL(absolute).href)
}
