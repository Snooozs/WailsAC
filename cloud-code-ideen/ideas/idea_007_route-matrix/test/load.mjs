// ROUTE_MATRIX_SRC points the tests at a deliberately broken copy of src/ (see mutations.test.mjs).
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const base = process.env.ROUTE_MATRIX_SRC ? pathToFileURL(`${process.env.ROUTE_MATRIX_SRC}/`).href : new URL('../src/', import.meta.url).href
export const extract = await import(new URL('extract.ts', base).href)
export const analyze = await import(new URL('analyze.ts', base).href)
export const sources = await import(new URL('sources.ts', base).href)
export const render = await import(new URL('render.ts', base).href)
export { join }

export const { ts } = await sources.loadTypeScript(new URL('../../../../Panel', import.meta.url).pathname)
