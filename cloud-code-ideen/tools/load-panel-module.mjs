// Loads REAL production TypeScript modules read-only, without node_modules, by teaching Node's
// resolver where the workspace package "@wails/types" lives. Works for modules that only use
// erasable TypeScript syntax and import siblings with ".ts" extensions or "@wails/types".
// Nothing is copied or modified; the production file is executed in place.
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const REPO = resolve(new URL('../..', import.meta.url).pathname)
let registered = false

export const repoPath = (...parts) => resolve(REPO, ...parts)

export async function importPanelModule(relativePathFromRepo) {
  if (!registered) {
    const hooks = `
      const target = ${JSON.stringify(pathToFileURL(resolve(REPO, 'Panel/packages/types/src/index.ts')).href)};
      export async function resolve(specifier, context, next) {
        if (specifier === '@wails/types') return { url: target, shortCircuit: true };
        return next(specifier, context);
      }`
    register(`data:text/javascript,${encodeURIComponent(hooks)}`)
    registered = true
  }
  const absolute = relativePathFromRepo.startsWith("/") ? relativePathFromRepo : resolve(REPO, relativePathFromRepo)
  return import(pathToFileURL(absolute).href)
}
