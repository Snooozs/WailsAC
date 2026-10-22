// What Prisma would create for a schema.prisma, as DDL in the shape of its own migrations. The statements are applied to a
// PostgreSQL and read back from its catalog, so PostgreSQL does the normalising (default expressions, type names, index
// definitions) and this file only has to know Prisma's mapping: scalar types, native-type attributes, defaults, the default
// names of constraints and indexes, the default referential actions. test/expected.test.mjs holds that mapping to what the
// 44 real migrations (which Prisma wrote) contain.
import { attrOf, fieldList, stringArg } from './prisma-schema.ts'
import type { Arg, Enum, Field, Model, PrismaSchema, Value } from './prisma-schema.ts'

export interface Expected {
  /** DDL statements in an order PostgreSQL accepts: types, tables, indexes, foreign keys. */
  statements: string[]
  /** What this file could not model: the comparison says nothing about these. */
  notes: string[]
}

const SCALARS: Record<string, string> = { String: 'TEXT', Int: 'INTEGER', BigInt: 'BIGINT', Boolean: 'BOOLEAN', DateTime: 'TIMESTAMP(3)', Json: 'JSONB', Float: 'DOUBLE PRECISION', Decimal: 'DECIMAL(65,30)', Bytes: 'BYTEA' }
const ACTIONS: Record<string, string> = { Cascade: 'CASCADE', SetNull: 'SET NULL', Restrict: 'RESTRICT', NoAction: 'NO ACTION', SetDefault: 'SET DEFAULT' }

export const q = (name: string) => `"${name.replace(/"/g, '""')}"`
const lit = (value: string) => `'${value.replace(/'/g, "''")}'`

const MAX_IDENTIFIER = 63

/** Prisma's default name: table and columns joined by `_`, then the suffix; when that is longer than PostgreSQL's 63
 * characters, the table-and-columns part is cut so that the suffix stays (the real `event_routes_…_eventName_key`). */
export function derivedName(table: string, columns: string[], suffix: string): string {
  const base = [table, ...columns].join('_')
  const room = MAX_IDENTIFIER - suffix.length - 1
  return `${base.length > room ? base.slice(0, room) : base}_${suffix}`
}

export const tableName = (model: Model) => stringArg(attrOf(model.attrs, 'map')) ?? model.name
export const columnName = (field: Field) => stringArg(attrOf(field.attrs, 'map')) ?? field.name
const enumName = (e: Enum) => stringArg(attrOf(e.attrs, 'map')) ?? e.name

function nativeType(field: Field, base: string): string {
  for (const attr of field.attrs) {
    if (!attr.name.startsWith('db.')) continue
    const kind = attr.name.slice(3)
    const args = attr.args.flatMap((a) => (a.value.kind === 'number' || a.value.kind === 'ident' ? [a.value.value] : []))
    if (kind === 'Text') return 'TEXT'
    if (kind === 'VarChar') return args.length ? `VARCHAR(${args[0]})` : 'VARCHAR'
    if (kind === 'Char') return `CHAR(${args[0] ?? 1})`
    if (kind === 'Uuid') return 'UUID'
    if (kind === 'SmallInt') return 'SMALLINT'
    if (kind === 'Timestamptz') return `TIMESTAMPTZ(${args[0] ?? 3})`
    if (kind === 'Timestamp') return `TIMESTAMP(${args[0] ?? 3})`
    if (kind === 'Json') return 'JSON'
    if (kind === 'JsonB') return 'JSONB'
    return `/* unmodelled @${attr.name} */ ${base}`
  }
  return base
}

function defaultExpression(field: Field, columnType: string, enums: Map<string, Enum>, notes: string[], where: string): string | null {
  const attr = attrOf(field.attrs, 'default')
  if (!attr || !attr.args.length) return null
  const v: Value = attr.args[0].value
  if (v.kind === 'call') {
    if (v.name === 'cuid' || v.name === 'uuid' || v.name === 'nanoid' || v.name === 'ulid') return null
    if (v.name === 'now') return 'CURRENT_TIMESTAMP'
    if (v.name === 'autoincrement') return null
    if (v.name === 'dbgenerated') return v.args[0]?.kind === 'string' ? v.args[0].value : null
    notes.push(`${where}: default ${v.name}() is not modelled`)
    return null
  }
  if (v.kind === 'list') {
    if (!v.items.length) return `ARRAY[]::${columnType}`
    const items = v.items.map((item) => (item.kind === 'string' ? lit(item.value) : item.kind === 'number' || item.kind === 'ident' ? (item.kind === 'ident' && enums.has(field.type) ? lit(item.value) : item.value) : '?'))
    return `ARRAY[${items.join(', ')}]::${columnType}`
  }
  if (v.kind === 'string') return lit(v.value)
  if (v.kind === 'number') return v.value
  if (v.kind === 'ident') return enums.has(field.type) ? lit(v.value) : v.value
  return null
}

const isScalar = (field: Field, enums: Map<string, Enum>) => field.type in SCALARS || enums.has(field.type)

export function expectedDdl(schema: PrismaSchema): Expected {
  const notes: string[] = []
  const enums = new Map(schema.enums.map((e) => [e.name, e]))
  const models = new Map(schema.models.map((m) => [m.name, m]))
  const statements: string[] = []
  const indexes: string[] = []
  const foreignKeys: string[] = []

  for (const e of schema.enums) statements.push(`CREATE TYPE ${q(enumName(e))} AS ENUM (${e.values.map((v) => lit(stringArg(attrOf(v.attrs, 'map')) ?? v.name)).join(', ')})`)

  for (const model of schema.models) {
    const table = tableName(model)
    const columns: string[] = []
    const pk: string[] = []
    const columnOf = (name: string) => {
      const field = model.fields.find((f) => f.name === name)
      return field ? columnName(field) : name
    }
    for (const field of model.fields) {
      if (!isScalar(field, enums)) continue
      const base = field.type in SCALARS ? SCALARS[field.type] : q(enumName(enums.get(field.type)!))
      let type = nativeType(field, base)
      const autoincrement = attrOf(field.attrs, 'default')?.args[0]?.value.kind === 'call' && (attrOf(field.attrs, 'default')!.args[0].value as { name: string }).name === 'autoincrement'
      const columnType = field.list ? `${type}[]` : type
      if (autoincrement) type = 'SERIAL'
      const parts = [q(columnName(field)), field.list ? columnType : type]
      if (!field.optional && !field.list) parts.push('NOT NULL')
      const dflt = defaultExpression(field, columnType, enums, notes, `${model.name}.${field.name}`)
      if (dflt !== null) parts.push(`DEFAULT ${dflt}`)
      columns.push(parts.join(' '))
      if (attrOf(field.attrs, 'id')) pk.push(columnName(field))
      if (attrOf(field.attrs, 'unique')) {
        const map = stringArg(attrOf(field.attrs, 'unique'), 'map')
        indexes.push(`CREATE UNIQUE INDEX ${q(map ?? derivedName(table, [columnName(field)], 'key'))} ON ${q(table)}(${q(columnName(field))})`)
      }
    }
    const blockId = attrOf(model.attrs, 'id')
    if (blockId) { const list = fieldList(blockId); if (list) pk.push(...list.map(columnOf)); else notes.push(`${model.name}: @@id not readable`) }
    const pkMap = pk.length ? stringArg(attrOf(model.fields.find((f) => attrOf(f.attrs, 'id'))?.attrs ?? [], 'id'), 'map') ?? stringArg(blockId, 'map') : undefined
    if (pk.length) columns.push(`CONSTRAINT ${q(pkMap ?? derivedName(table, [], 'pkey'))} PRIMARY KEY (${pk.map(q).join(', ')})`)
    else notes.push(`${model.name}: no primary key`)
    statements.push(`CREATE TABLE ${q(table)} (\n  ${columns.join(',\n  ')}\n)`)

    for (const attr of model.attrs) {
      if (attr.name === 'unique' || attr.name === 'index') {
        const list = fieldList(attr)
        if (!list) { notes.push(`${model.name}: @@${attr.name} not readable`); continue }
        const cols = list.map(columnOf)
        const map = stringArg(attr, 'map')
        const suffix = attr.name === 'unique' ? 'key' : 'idx'
        indexes.push(`CREATE ${attr.name === 'unique' ? 'UNIQUE ' : ''}INDEX ${q(map ?? derivedName(table, cols, suffix))} ON ${q(table)}(${cols.map(q).join(', ')})`)
      } else if (!['map', 'id'].includes(attr.name)) notes.push(`${model.name}: @@${attr.name} is not modelled`)
    }

    for (const field of model.fields) {
      const rel = attrOf(field.attrs, 'relation')
      if (!rel || !models.has(field.type)) continue
      const fields = fieldList(rel, 'fields')
      const references = fieldList(rel, 'references')
      if (!fields || !references) continue // the other side of a relation
      const target = models.get(field.type)!
      const referencedColumn = (name: string) => { const f = target.fields.find((x) => x.name === name); return f ? columnName(f) : name }
      const cols = fields.map(columnOf)
      const optional = fields.some((name) => model.fields.find((f) => f.name === name)?.optional)
      const action = (arg: string, fallback: string) => {
        const a: Arg | undefined = rel.args.find((x) => x.name === arg)
        return a && a.value.kind === 'ident' ? ACTIONS[a.value.value] ?? fallback : fallback
      }
      const onDelete = action('onDelete', optional ? 'SET NULL' : 'RESTRICT')
      const onUpdate = action('onUpdate', 'CASCADE')
      const map = stringArg(rel, 'map')
      foreignKeys.push(`ALTER TABLE ${q(table)} ADD CONSTRAINT ${q(map ?? derivedName(table, cols, 'fkey'))} FOREIGN KEY (${cols.map(q).join(', ')}) REFERENCES ${q(tableName(target))}(${references.map(referencedColumn).map(q).join(', ')}) ON DELETE ${onDelete} ON UPDATE ${onUpdate}`)
    }
  }
  return { statements: [...statements, ...indexes, ...foreignKeys], notes }
}

