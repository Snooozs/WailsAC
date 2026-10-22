// Compares two catalogs: what the migrations leave behind, and what the schema file would create. Everything is keyed by name
// and compared as PostgreSQL printed it, so a difference is a difference in the database and not in formatting.
import type { Catalog, CatalogColumn, CatalogIndex } from './catalog.ts'

export type Severity = 'error' | 'warn' | 'info'

export interface Drift {
  kind: string
  severity: Severity
  table?: string
  object?: string
  /** What the migrations leave behind (absent: nothing). */
  migrations?: string
  /** What schema.prisma asks for (absent: nothing). */
  schema?: string
  message: string
}

const byName = (list: Catalog['constraints'], types: string[]) => new Map(list.filter((c) => types.includes(c.type)).map((c) => [`${c.table}.${c.name}`, c]))
const key = (c: CatalogColumn) => `${c.table}.${c.column}`
const unnamed = (def: string) => def.replace(/^(CREATE (?:UNIQUE )?INDEX) \S+ ON /, '$1 <name> ON ')
const columnFact = (c: CatalogColumn) => ({ type: c.type, notNull: c.notNull ? 'NOT NULL' : 'NULL', default: c.default ?? '(none)' })

export function diffCatalogs(fromMigrations: Catalog, fromSchema: Catalog): Drift[] {
  const out: Drift[] = []
  const add = (d: Drift) => out.push(d)

  // enums
  const migEnums = new Map(fromMigrations.enums.map((e) => [e.name, e.values]))
  const schEnums = new Map(fromSchema.enums.map((e) => [e.name, e.values]))
  for (const [name, values] of schEnums) {
    const have = migEnums.get(name)
    if (!have) { add({ kind: 'enum_missing', severity: 'error', object: name, schema: values.join(', '), message: `enum \`${name}\` is in schema.prisma but no migration creates it` }); continue }
    const missing = values.filter((v) => !have.includes(v))
    const extra = have.filter((v) => !values.includes(v))
    if (missing.length) add({ kind: 'enum_value_missing', severity: 'error', object: name, migrations: have.join(', '), schema: values.join(', '), message: `enum \`${name}\`: schema.prisma has ${missing.map((v) => `\`${v}\``).join(', ')}, the database does not` })
    if (extra.length) add({ kind: 'enum_value_extra', severity: 'warn', object: name, migrations: have.join(', '), schema: values.join(', '), message: `enum \`${name}\`: the database has ${extra.map((v) => `\`${v}\``).join(', ')}, schema.prisma does not` })
    if (!missing.length && !extra.length && values.join('|') !== have.join('|')) add({ kind: 'enum_order', severity: 'info', object: name, migrations: have.join(', '), schema: values.join(', '), message: `enum \`${name}\`: same values, other order` })
  }
  for (const [name, values] of migEnums) if (!schEnums.has(name)) add({ kind: 'enum_extra', severity: 'warn', object: name, migrations: values.join(', '), message: `enum \`${name}\` exists in the database and not in schema.prisma` })

  // tables and columns
  const migTables = new Set(fromMigrations.columns.map((c) => c.table))
  const schTables = new Set(fromSchema.columns.map((c) => c.table))
  for (const table of schTables) if (!migTables.has(table)) add({ kind: 'table_missing', severity: 'error', table, message: `table \`${table}\` is in schema.prisma and no migration creates it` })
  for (const table of migTables) if (!schTables.has(table)) add({ kind: 'table_extra', severity: 'error', table, message: `table \`${table}\` exists in the database and not in schema.prisma` })
  const migColumns = new Map(fromMigrations.columns.map((c) => [key(c), c]))
  const schColumns = new Map(fromSchema.columns.map((c) => [key(c), c]))
  for (const [k, sc] of schColumns) {
    if (!migTables.has(sc.table)) continue
    const mc = migColumns.get(k)
    if (!mc) { add({ kind: 'column_missing', severity: 'error', table: sc.table, object: sc.column, schema: `${sc.type} ${columnFact(sc).notNull}`, message: `column \`${k}\` is in schema.prisma and not in the database` }); continue }
    const a = columnFact(mc)
    const b = columnFact(sc)
    if (a.type !== b.type) add({ kind: 'column_type', severity: 'error', table: sc.table, object: sc.column, migrations: a.type, schema: b.type, message: `column \`${k}\`: the database has ${a.type}, schema.prisma says ${b.type}` })
    if (a.notNull !== b.notNull) {
      // Prisma's own migrations leave scalar-list columns nullable (`TEXT[] DEFAULT ARRAY[]::TEXT[]`), so a list column the
      // other way round is a difference whose effect on Prisma's diff is not known; any other column is a plain mismatch
      const list = sc.type.endsWith('[]')
      add({ kind: 'column_nullability', severity: list ? 'warn' : 'error', table: sc.table, object: sc.column, migrations: a.notNull, schema: b.notNull, message: `column \`${k}\`: the database says ${a.notNull}, schema.prisma says ${b.notNull}${list ? ' (a scalar list: what Prisma makes of that is not known here)' : ''}` })
    }
    if (a.default !== b.default) add({ kind: 'column_default', severity: 'warn', table: sc.table, object: sc.column, migrations: a.default, schema: b.default, message: `column \`${k}\`: default ${a.default} in the database, ${b.default} in schema.prisma` })
  }
  for (const [k, mc] of migColumns) if (!schColumns.has(k) && schTables.has(mc.table)) add({ kind: 'column_extra', severity: 'error', table: mc.table, object: mc.column, migrations: `${mc.type} ${columnFact(mc).notNull}`, message: `column \`${k}\` is in the database and not in schema.prisma` })

  // primary keys and foreign keys, compared by name; a constraint that exists under another name with the same definition is a rename
  for (const [types, label, severity] of [[['p'], 'primary key', 'error'], [['f'], 'foreign key', 'warn']] as const) {
    const kind = label.replace(' ', '_')
    const mig = byName(fromMigrations.constraints, [...types])
    const sch = byName(fromSchema.constraints, [...types])
    for (const [k, sc] of sch) {
      const mc = mig.get(k)
      if (mc && mc.def !== sc.def) add({ kind: `${kind}_differs`, severity, table: sc.table, object: sc.name, migrations: mc.def, schema: sc.def, message: `${label} \`${sc.name}\` on \`${sc.table}\` differs` })
    }
    const onlySchema = [...sch].filter(([k]) => !mig.has(k)).map(([, c]) => c)
    const onlyMigrations = [...mig].filter(([k]) => !sch.has(k)).map(([, c]) => c)
    const paired = new Set<unknown>()
    for (const sc of onlySchema) {
      const twin = onlyMigrations.find((mc) => !paired.has(mc) && mc.table === sc.table && mc.def === sc.def)
      if (twin) { paired.add(twin); paired.add(sc); add({ kind: `${kind}_renamed`, severity: 'info', table: sc.table, object: sc.name, migrations: twin.name, schema: sc.name, message: `${label} on \`${sc.table}\`: the database calls it \`${twin.name}\`, schema.prisma implies \`${sc.name}\`` }) }
    }
    for (const sc of onlySchema) if (!paired.has(sc) && migTables.has(sc.table)) add({ kind: `${kind}_missing`, severity, table: sc.table, object: sc.name, schema: sc.def, message: `${label} \`${sc.name}\` on \`${sc.table}\` is in schema.prisma and not in the database` })
    for (const mc of onlyMigrations) if (!paired.has(mc) && schTables.has(mc.table)) add({ kind: `${kind}_extra`, severity, table: mc.table, object: mc.name, migrations: mc.def, message: `${label} \`${mc.name}\` on \`${mc.table}\` is in the database and not in schema.prisma` })
  }
  const schemaless = fromMigrations.constraints.filter((c) => c.type === 'c' || c.type === 'x' || c.type === 't')
  for (const c of schemaless) add({ kind: 'constraint_not_expressible', severity: 'info', table: c.table, object: c.name, migrations: c.def, message: `${c.type === 'c' ? 'CHECK' : 'constraint'} \`${c.name}\` on \`${c.table}\` cannot be written in schema.prisma; Prisma leaves it alone` })

  // indexes (the primary key's index is compared through its constraint)
  const plain = (list: CatalogIndex[]) => list.filter((i) => !i.primary)
  const mig = new Map(plain(fromMigrations.indexes).map((i) => [`${i.table}.${i.name}`, i]))
  const sch = new Map(plain(fromSchema.indexes).map((i) => [`${i.table}.${i.name}`, i]))
  const onlySchema = [...sch].filter(([k]) => !mig.has(k)).map(([, i]) => i)
  const onlyMig = [...mig].filter(([k]) => !sch.has(k)).map(([, i]) => i)
  const paired = new Set<CatalogIndex>()
  for (const si of onlySchema) {
    const twin = onlyMig.find((mi) => !paired.has(mi) && mi.table === si.table && unnamed(mi.def) === unnamed(si.def))
    if (twin) { paired.add(twin); paired.add(si); add({ kind: 'index_renamed', severity: 'info', table: si.table, object: si.name, migrations: twin.name, schema: si.name, message: `index on \`${si.table}\`: the database calls it \`${twin.name}\`, schema.prisma implies \`${si.name}\`` }) }
  }
  for (const si of onlySchema) if (!paired.has(si)) add({ kind: 'index_missing', severity: 'warn', table: si.table, object: si.name, schema: si.def, message: `index \`${si.name}\` on \`${si.table}\` is in schema.prisma and not in the database` })
  for (const mi of onlyMig) {
    if (paired.has(mi)) continue
    // a partial or expression index cannot be written in schema.prisma
    if (/ WHERE /.test(mi.def)) add({ kind: 'index_not_expressible', severity: 'info', table: mi.table, object: mi.name, migrations: mi.def, message: `partial index \`${mi.name}\` on \`${mi.table}\` cannot be written in schema.prisma; a \`prisma migrate dev\` that does not know it may propose to drop it` })
    else add({ kind: 'index_extra', severity: 'warn', table: mi.table, object: mi.name, migrations: mi.def, message: `index \`${mi.name}\` on \`${mi.table}\` is in the database and not in schema.prisma` })
  }
  for (const [k, si] of sch) { const mi = mig.get(k); if (mi && mi.def !== si.def) add({ kind: 'index_differs', severity: 'warn', table: si.table, object: si.name, migrations: mi.def, schema: si.def, message: `index \`${si.name}\` on \`${si.table}\` is defined differently` }) }

  const order: Record<Severity, number> = { error: 0, warn: 1, info: 2 }
  return out.sort((a, b) => order[a.severity] - order[b.severity] || (a.table ?? '').localeCompare(b.table ?? '') || a.kind.localeCompare(b.kind) || (a.object ?? '').localeCompare(b.object ?? ''))
}
