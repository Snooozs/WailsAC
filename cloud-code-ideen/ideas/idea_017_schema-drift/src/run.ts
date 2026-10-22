// Puts the pieces together against a database server: the migrations are replayed into one database, the DDL that
// schema.prisma implies into another, both catalogs are read and compared. The server is passed in (a throwaway cluster in
// the tests and the CLI); nothing here opens a connection of its own.
import { readCatalog } from './catalog.ts'
import type { Catalog } from './catalog.ts'
import { diffCatalogs } from './diff.ts'
import type { Drift } from './diff.ts'
import { expectedDdl } from './expected.ts'
import { parseSchema } from './prisma-schema.ts'
import { applyMigrations } from './replay.ts'
import type { MigrationFile } from './replay.ts'

export interface Server {
  run(sql: string, options: { db?: string; quiet?: boolean }): string
  createDb(name: string): string
}

let counter = 0
const fresh = (prefix: string) => `${prefix}_${process.pid}_${++counter}`

export function migrationsCatalog(server: Server, files: MigrationFile[]): Catalog {
  const db = server.createDb(fresh('mig'))
  try {
    applyMigrations((sql, o) => server.run(sql, o), db, files)
    return readCatalog((sql, o) => server.run(sql, o), db)
  } finally {
    server.run(`DROP DATABASE "${db}"`, {})
  }
}

export interface SchemaCatalog { catalog: Catalog; notes: string[]; statements: string[] }

export function schemaCatalog(server: Server, schemaText: string): SchemaCatalog {
  const schema = parseSchema(schemaText)
  if (schema.errors.length) throw new Error(`schema.prisma could not be read: ${schema.errors.map((e) => `line ${e.line}: ${e.message}`).join('; ')}`)
  const expected = expectedDdl(schema)
  const db = server.createDb(fresh('sch'))
  try {
    server.run(`${expected.statements.join(';\n')};`, { db, quiet: true })
    return { catalog: readCatalog((sql, o) => server.run(sql, o), db), notes: expected.notes, statements: expected.statements }
  } finally {
    server.run(`DROP DATABASE "${db}"`, {})
  }
}

export function drift(server: Server, schemaText: string, files: MigrationFile[]): { drift: Drift[]; notes: string[]; migrations: Catalog; schema: Catalog } {
  const migrations = migrationsCatalog(server, files)
  const schema = schemaCatalog(server, schemaText)
  return { drift: diffCatalogs(migrations, schema.catalog), notes: schema.notes, migrations, schema: schema.catalog }
}
