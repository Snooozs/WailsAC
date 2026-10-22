// INDEX_SRC points the tests at a deliberately broken copy of src/ (see mutations.test.mjs).
import { pathToFileURL } from 'node:url'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadTypeScript } from '../../idea_007_route-matrix/src/sources.ts'

const base = process.env.INDEX_SRC ? pathToFileURL(`${process.env.INDEX_SRC}/`).href : new URL('../src/', import.meta.url).href
export const schemaMod = await import(new URL('schema.ts', base).href)
export const migrationsMod = await import(new URL('migrations.ts', base).href)
export const queriesMod = await import(new URL('queries.ts', base).href)
export const coverageMod = await import(new URL('coverage.ts', base).href)
export const analyzeMod = await import(new URL('analyze.ts', base).href)
export const sqliteMod = await import(new URL('sqlite.ts', base).href)
export const reportMod = await import(new URL('report.ts', base).href)
export const { ts } = await loadTypeScript(new URL('../../../../Panel', import.meta.url).pathname)

/** A small schema covering every construct the parser reads. */
export const SAMPLE_SCHEMA = `
enum Kind { A B }

model Owner {
  id      String   @id @default(cuid())
  email   String   @unique
  items   Item[]
  @@map("owners")
}

model Item {
  id        String   @id
  ownerId   String
  owner     Owner    @relation(fields: [ownerId], references: [id], onDelete: Cascade)
  kind      Kind
  name      String   // a comment
  createdAt DateTime @default(now())
  note      String?
  tags      Tag[]

  @@unique([ownerId, name])
  @@index([ownerId, createdAt(sort: Desc)])
  @@index([kind], name: "kind_idx")
  @@map("items")
}

model Tag {
  itemId String
  item   Item   @relation(fields: [itemId], references: [id], onDelete: SetNull)
  label  String
  @@id([itemId, label])
}
`

export function realPanel() {
  const dir = new URL('../../../../Panel', import.meta.url).pathname
  try {
    const schemaText = readFileSync(`${dir}/packages/database/prisma/schema.prisma`, 'utf8')
    const mdir = `${dir}/packages/database/prisma/migrations`
    const migrations = readdirSync(mdir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ name: e.name, sql: readFileSync(`${mdir}/${e.name}/migration.sql`, 'utf8') }))
    const files = {}
    const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { if (!['node_modules', 'dist', '.next'].includes(e.name)) walk(p) } else if (p.endsWith('.ts') && !/\.test\.|\.d\.ts/.test(p)) files[p.slice(dir.length + 1)] = readFileSync(p, 'utf8') } }
    for (const a of ['apps/server/src', 'apps/ingress-api/src']) walk(join(dir, a))
    return { schemaText, migrations, files }
  } catch { return null }
}
