// SCANNER_SRC points the tests at a deliberately broken copy of src/ (see mutations.test.mjs).
import { pathToFileURL } from 'node:url'
import { loadTypeScript } from '../../idea_007_route-matrix/src/sources.ts'

const base = process.env.SCANNER_SRC ? pathToFileURL(`${process.env.SCANNER_SRC}/`).href : new URL('../src/', import.meta.url).href
export const scan = await import(new URL('scan.ts', base).href)
export const report = await import(new URL('report.ts', base).href)
export const { ts } = await loadTypeScript(new URL('../../../../Panel', import.meta.url).pathname)

export const HOOKS = { query: new Set(['useThing', 'useOther']), mutation: new Set(['useDelete']) }
export const findings = (code, hooks = HOOKS) => scan.scanSource(ts, code, 'x.tsx', hooks)
export const rules = (code, rule, hooks = HOOKS) => findings(code, hooks).filter((f) => f.rule === rule)
