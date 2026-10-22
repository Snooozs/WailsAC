// EXPIRY_SRC points the tests at a deliberately broken copy of src/ (see mutations.test.mjs).
import { pathToFileURL } from 'node:url'

const base = process.env.EXPIRY_SRC ? pathToFileURL(`${process.env.EXPIRY_SRC}/`).href : new URL('../src/', import.meta.url).href
export const expiry = await import(new URL('expiry.ts', base).href)
export const notices = await import(new URL('notices.ts', base).href)

export const DAY = 86_400_000
export const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
export const iso = (ms) => new Date(ms).toISOString()
