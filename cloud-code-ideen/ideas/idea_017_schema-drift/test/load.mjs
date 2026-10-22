// SCHEMA_SRC points the tests at a deliberately broken copy of src/ (see mutations.test.mjs).
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'

const base = process.env.SCHEMA_SRC ? pathToFileURL(`${process.env.SCHEMA_SRC}/`).href : new URL('../src/', import.meta.url).href
export const parser = await import(new URL('prisma-schema.ts', base).href)
export const expected = await import(new URL('expected.ts', base).href)
export const catalogMod = await import(new URL('catalog.ts', base).href)
export const diffMod = await import(new URL('diff.ts', base).href)
export const replay = await import(new URL('replay.ts', base).href)
export const reportMod = await import(new URL('report.ts', base).href)

export const PANEL_DIR = new URL('../../../../Panel/packages/database/prisma/', import.meta.url).pathname
export const readSchemaFile = () => { try { return readFileSync(`${PANEL_DIR}schema.prisma`, 'utf8') } catch { return null } }
export const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
