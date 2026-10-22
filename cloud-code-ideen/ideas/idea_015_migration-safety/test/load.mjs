// LINT_SRC points the tests at a deliberately broken copy of src/ (see mutations.test.mjs).
import { pathToFileURL } from 'node:url'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const base = process.env.LINT_SRC ? pathToFileURL(`${process.env.LINT_SRC}/`).href : new URL('../src/', import.meta.url).href
export const sqlMod = await import(new URL('sql.ts', base).href)
export const classifyMod = await import(new URL('classify.ts', base).href)
export const locksMod = await import(new URL('locks.ts', base).href)
export const rulesMod = await import(new URL('rules.ts', base).href)
export const reportMod = await import(new URL('report.ts', base).href).catch(() => ({}))

export const MIGRATIONS_DIR = new URL('../../../../Panel/packages/database/prisma/migrations', import.meta.url).pathname
export function realMigrations() {
  try {
    return readdirSync(MIGRATIONS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
      .map((name) => ({ name, sql: readFileSync(join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8') }))
  } catch { return null }
}

/** Lint a single synthetic file with the default options. */
export function lintOne(sql, options = {}, name = '20270101000000_test') {
  return rulesMod.lint([{ name, sql }], options)
}
export const rulesOf = (report) => report.findings.map((f) => `${f.rule}:${f.severity}`).sort()
