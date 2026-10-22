import { parseSchema } from './schema.ts'
import type { Schema } from './schema.ts'
import { replayMigrations, signature } from './migrations.ts'
import { extractQueries } from './queries.ts'
import type { Query } from './queries.ts'
import { evaluateQuery } from './coverage.ts'
import type { IndexLike, QueryResult } from './coverage.ts'

export const LARGE_MODELS = ['Ban', 'Player', 'PlayerIdentifier', 'PlayerSession', 'ServerLog', 'DevLogBatch', 'AuditEvent', 'ServerMetrics', 'BanIdentifier', 'BanIdentifierAlias', 'EventRoute']

export type Finding = { rule: string; severity: 'warn' | 'info'; where: string; message: string }
export type Located = { query: Query; result: QueryResult; resultSchema: QueryResult }
export type Drift = { model: string; schemaOnly: string[]; dbOnly: string[] }
export type ForeignKey = { model: string; field: string; columns: string[]; references: string; onDelete: string | null; indexed: boolean; loadedBy: string[] }
export type Analysis = { schema: Schema; located: Located[]; drift: Drift[]; foreignKeys: ForeignKey[]; findings: Finding[]; dbIndexes: Record<string, IndexLike[]>; schemaIndexes: Record<string, IndexLike[]> }

export type Input = {
  ts: any
  schemaText: string
  migrations: ReadonlyArray<{ name: string; sql: string }>
  files: Record<string, string>
  largeModels?: readonly string[]
}

export function analyze(input: Input): Analysis {
  const schema = parseSchema(input.schemaText)
  const tables = replayMigrations(input.migrations)
  const large = new Set(input.largeModels ?? LARGE_MODELS)
  const dbIndexes: Record<string, IndexLike[]> = {}
  const schemaIndexes: Record<string, IndexLike[]> = {}
  const drift: Drift[] = []
  for (const model of Object.values(schema.models)) {
    schemaIndexes[model.name] = model.indexes.map((i) => ({ name: i.name, columns: i.columns, unique: i.kind !== 'index', primary: i.kind === 'pk' }))
    const t = tables.get(model.table)
    dbIndexes[model.name] = [...(t?.indexes.values() ?? [])].map((i) => ({ name: i.name, columns: i.columns, unique: i.unique, primary: i.primary, partial: i.partial }))
    const want = new Set(schemaIndexes[model.name].map(signature))
    const have = new Set(dbIndexes[model.name].map(signature))
    const schemaOnly = [...want].filter((x) => !have.has(x))
    const dbOnly = [...have].filter((x) => !want.has(x))
    if (schemaOnly.length || dbOnly.length) drift.push({ model: model.name, schemaOnly, dbOnly })
  }
  // Postgres does not index a foreign key by itself: deleting a parent row (or any join on the key) scans the child unless an index leads with the key.
  const foreignKeys: ForeignKey[] = []
  for (const model of Object.values(schema.models)) {
    for (const f of Object.values(model.fields)) {
      if (!f.relation || f.fkFields.length === 0) continue
      // an index whose leading columns are exactly the key columns (in any order) serves `WHERE fk = ?`
      const indexed = dbIndexes[model.name].some((i) => !i.partial && i.columns.length >= f.fkFields.length && f.fkFields.every((c) => i.columns.slice(0, f.fkFields.length).includes(c)))
      foreignKeys.push({ model: model.name, field: f.name, columns: f.fkFields, references: f.type, onDelete: f.onDelete, indexed, loadedBy: [] })
    }
  }
  const located: Located[] = []
  for (const [file, text] of Object.entries(input.files)) {
    for (const query of extractQueries(input.ts, text, file, schema)) {
      located.push({
        query,
        result: evaluateQuery(query, dbIndexes[query.model]),
        resultSchema: evaluateQuery(query, schemaIndexes[query.model]),
      })
    }
  }
  // A one-to-many `include` is a second query by the child's foreign key: say where the Panel does that.
  for (const fk of foreignKeys) {
    const sites = new Set<string>()
    for (const l of located) if (l.query.loads.some((x) => x.parent === fk.references && x.child === fk.model)) sites.add(`${l.query.file}:${l.query.line}`)
    fk.loadedBy = [...sites]
  }
  const findings: Finding[] = []
  for (const l of located) {
    const where = `${l.query.file}:${l.query.line} ${l.query.model}.${l.query.op}`
    const isLarge = large.has(l.query.model)
    const add = (rule: string, severity: Finding['severity'], message: string) => findings.push({ rule, severity, where, message })
    if (isLarge && l.result.verdict === 'scan') add('I1', 'warn', `no index serves this filter (${describe(l.query)}); the table grows with customer data`)
    if (isLarge && l.result.verdict === 'unfiltered' && !l.query.take && !['update', 'delete', 'updateMany', 'deleteMany'].includes(l.query.op) && l.query.op !== 'count') add('I2', 'warn', 'unfiltered read of a large table without take')
    if (isLarge && l.result.text) add('I3', 'info', 'contains/startsWith needs a trigram or pattern index; a btree cannot serve it')
    if (isLarge && l.result.sort === 'needed' && ['indexed', 'point', 'range-only'].includes(l.result.verdict)) add('I4', 'info', 'the index finds the rows but the ORDER BY is sorted afterwards')
    if (l.result.partial || l.query.opaque) add('I5', 'info', 'part of the filter could not be read (spread, variable); the verdict covers what is visible')
    if (JSON.stringify(l.result.branches.map((b) => b.verdict)) !== JSON.stringify(l.resultSchema.branches.map((b) => b.verdict))) add('D2', 'warn', 'the verdict differs between schema.prisma and the migrated database')
  }
  for (const d of drift) {
    for (const s of d.schemaOnly) findings.push({ rule: 'D1', severity: 'warn', where: d.model, message: `schema.prisma declares ${s} but the migrations never create it` })
    for (const s of d.dbOnly) findings.push({ rule: 'D1', severity: 'warn', where: d.model, message: `the migrated database has ${s} but schema.prisma does not declare it` })
  }
  for (const fk of foreignKeys) {
    if (fk.indexed) continue
    const isLarge = large.has(fk.model)
    findings.push({ rule: 'F1', severity: isLarge ? 'warn' : 'info', where: `${fk.model}.${fk.columns.join(',')}`, message: `foreign key to ${fk.references} (${fk.onDelete ?? 'default'} on delete) has no index that starts with it: ${isLarge ? 'a large table, so deleting or joining on the parent scans it' : 'small table'}${fk.loadedBy.length ? `; loaded by include at ${fk.loadedBy.join(', ')}` : ''}` })
  }
  // A plain index that is a leading prefix of another index costs a write on every insert and update and adds no lookup the longer one cannot serve.
  // Of two identical plain indexes only the later one is reported. Unique and primary indexes enforce something and are never reported.
  for (const model of Object.values(schema.models)) {
    const list = dbIndexes[model.name]
    const declared = new Set(schemaIndexes[model.name].map(signature))
    list.forEach((i, at) => {
      if (i.partial || i.unique || i.primary) return
      const cover = list.find((j, other) => j !== i && !j.partial && j.columns.length >= i.columns.length && i.columns.every((c, k) => j.columns[k] === c)
        && !(j.columns.length === i.columns.length && !j.unique && !j.primary && other > at))
      if (!cover) return
      const inSchema = declared.has(signature(i))
      findings.push({
        rule: 'X1',
        severity: large.has(model.name) ? 'warn' : 'info',
        where: `${model.name}.${i.name}`,
        message: `(${i.columns.join(', ')}) is a leading prefix of ${cover.name} (${cover.columns.join(', ')}${cover.unique ? ', unique' : ''}); it costs a write on every change and the longer index serves the same lookups. ${inSchema ? 'schema.prisma declares it' : 'only the database has it'}`,
      })
    })
  }
  return { schema, located, drift, foreignKeys, findings, dbIndexes, schemaIndexes }
}

export function describe(q: Query): string {
  const b = q.branches[0]
  const parts = [b.eq.length ? `= ${b.eq.join(', ')}` : '', b.range.length ? `range ${b.range.join(', ')}` : '', b.text.length ? `text ${b.text.join(', ')}` : '', q.branches.length > 1 ? `${q.branches.length} OR-branches` : ''].filter(Boolean)
  return parts.join('; ') || 'no filter'
}
