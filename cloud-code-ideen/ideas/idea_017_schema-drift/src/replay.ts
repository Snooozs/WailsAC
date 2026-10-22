// Applies Prisma-style migration directories (<dir>/<name>/migration.sql) to a database, in name order, the way
// `prisma migrate deploy` does on an empty database: one file after the other, each stopping at its first error.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface MigrationFile { name: string; sql: string }

/** `list` is only there for the tests: file systems answer a directory listing in an order of their own. */
export function readMigrations(dir: string, list: typeof readdirSync = readdirSync): MigrationFile[] {
  return list(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort().map((name) => ({ name, sql: readFileSync(join(dir, name, 'migration.sql'), 'utf8') }))
}

export function applyMigrations(run: (sql: string, options: { db: string; quiet: boolean }) => string, db: string, files: MigrationFile[]): void {
  for (const file of files) {
    try { run(file.sql, { db, quiet: true }) } catch (error) { throw new Error(`migration ${file.name} failed: ${(error as Error).message.split('\n')[0]}`) }
  }
}
