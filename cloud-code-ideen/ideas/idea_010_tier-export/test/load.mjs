// EXPORT_SRC points the tests at a deliberately broken copy of src/ (see mutations.test.mjs).
import { pathToFileURL } from 'node:url'

const base = process.env.EXPORT_SRC ? pathToFileURL(`${process.env.EXPORT_SRC}/`).href : new URL('../src/', import.meta.url).href
export const csv = await import(new URL('csv.ts', base).href)
export const ex = await import(new URL('export.ts', base).href)
export const whereMod = await import(new URL('where.ts', base).href)
