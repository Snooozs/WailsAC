// Read-only SELECTs that tell, before a deploy, whether a migration will fail on the rows that exist: duplicates for a
// unique index, NULLs for SET NOT NULL, orphans for a foreign key, rows violating a CHECK, any row at all for a NOT NULL
// column without default. test/preflight.test.mjs holds each query to PostgreSQL: the query finds something exactly when
// the statement fails.
import { textOf } from './classify.ts'
import type { Op } from './classify.ts'
import { splitStatements } from './sql.ts'

export interface PreflightQuery {
  /** What the query looks for, in a sentence. */
  what: string
  sql: string
  /** When the migration would fail. */
  failsWhen: string
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`
const list = (columns: string[], prefix = '') => columns.map((c) => `${prefix}${q(c)}`).join(', ')

function uniqueQuery(table: string, columns: string[], predicate: string | null, nullsNotDistinct: boolean): PreflightQuery {
  const notNull = nullsNotDistinct ? [] : columns.map((c) => `${q(c)} IS NOT NULL`)
  const where = [...notNull, ...(predicate ? [`(${predicate})`] : [])]
  return {
    what: `rows of ${q(table)} that share the same (${list(columns)})${nullsNotDistinct ? '' : ', ignoring rows where one of them is NULL'}${predicate ? `, among rows where ${predicate}` : ''}`,
    sql: `SELECT ${list(columns)}, COUNT(*) AS rows\nFROM ${q(table)}${where.length ? `\nWHERE ${where.join(' AND ')}` : ''}\nGROUP BY ${list(columns)}\nHAVING COUNT(*) > 1\nORDER BY rows DESC`,
    failsWhen: 'any row is returned',
  }
}

/** Exactly one statement, lexed completely. The migration text flows into a query (a CHECK expression, an index predicate), so
 * a query that is not one statement is dropped instead of printed. */
const isSingleStatement = (sql: string): boolean => {
  const { statements, errors } = splitStatements(sql)
  return errors.length === 0 && statements.length === 1
}

/** The queries for one operation, or an empty list when none applies or none can be written safely. */
export function preflightQueries(op: Op): PreflightQuery[] {
  return rawQueries(op).filter((query) => isSingleStatement(query.sql))
}

function rawQueries(op: Op): PreflightQuery[] {
  const t = op.table
  const d = op.detail
  if (!t) return []
  if (op.kind === 'set_not_null' && op.column) return [{ what: `rows of ${q(t)} where ${q(op.column)} is NULL`, sql: `SELECT COUNT(*) AS rows_with_null FROM ${q(t)} WHERE ${q(op.column)} IS NULL`, failsWhen: 'the count is above 0' }]
  if (op.kind === 'add_column' && d.notNull && !d.hasDefault && !d.generated) return [{ what: `rows in ${q(t)} (the new NOT NULL column ${q(op.column!)} has no value for them)`, sql: `SELECT COUNT(*) AS existing_rows FROM ${q(t)}`, failsWhen: 'the count is above 0' }]
  if (op.kind === 'create_index' && d.unique && d.columns) return [uniqueQuery(t, d.columns, d.predicate?.length ? textOf(d.predicate) : null, Boolean(d.nullsNotDistinct))]
  if (op.kind === 'add_constraint' && !d.notValid) {
    if (d.constraintKind === 'unique' && d.columns) return [uniqueQuery(t, d.columns, null, Boolean(d.nullsNotDistinct))]
    if (d.constraintKind === 'primary_key' && d.columns) return [
      uniqueQuery(t, d.columns, null, false),
      { what: `rows of ${q(t)} where a primary key column is NULL`, sql: `SELECT COUNT(*) AS rows_with_null FROM ${q(t)} WHERE ${d.columns.map((c: string) => `${q(c)} IS NULL`).join(' OR ')}`, failsWhen: 'the count is above 0' },
    ]
    if (d.constraintKind === 'foreign_key' && d.columns && d.refColumns && d.references && d.columns.length === d.refColumns.length) {
      const on = d.columns.map((c: string, i: number) => `p.${q(d.refColumns[i])} = c.${q(c)}`).join(' AND ')
      return [{
        what: `rows of ${q(t)} whose (${list(d.columns)}) matches no row of ${q(d.references)} (rows with a NULL in one of them are not checked)`,
        sql: `SELECT COUNT(*) AS orphans\nFROM ${q(t)} c\nWHERE ${d.columns.map((c: string) => `c.${q(c)} IS NOT NULL`).join(' AND ')}\n  AND NOT EXISTS (SELECT 1 FROM ${q(d.references)} p WHERE ${on})`,
        failsWhen: 'the count is above 0',
      }]
    }
    if (d.constraintKind === 'check' && d.checkTokens?.length) return [{ what: `rows of ${q(t)} for which the CHECK expression is false (NULL passes)`, sql: `SELECT COUNT(*) AS violating FROM ${q(t)} WHERE NOT (${textOf(d.checkTokens)})`, failsWhen: 'the count is above 0' }]
  }
  return []
}
