// An independent planner for the same index set: the tables and indexes are created in SQLite (node:sqlite) and
// EXPLAIN QUERY PLAN says whether a query shape searches an index or scans the table. SQLite's planner is not
// PostgreSQL's, but the prefix rule for btree indexes is the same, which is exactly what the verdicts rest on.
import { DatabaseSync } from 'node:sqlite'
import { columnsOfModel } from './schema.ts'
import type { Schema } from './schema.ts'
import type { Branch } from './queries.ts'
import type { IndexLike } from './coverage.ts'

const q = (s: string) => `"${s.replace(/"/g, '""')}"`

export function buildDatabase(schema: Schema, indexes: Record<string, IndexLike[]>): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  for (const model of Object.values(schema.models)) {
    const cols = columnsOfModel(model)
    db.exec(`CREATE TABLE ${q(model.name)} (${cols.map(q).join(', ')})`)
    let n = 0
    for (const idx of indexes[model.name] ?? []) {
      if (idx.partial) continue
      db.exec(`CREATE ${idx.unique ? 'UNIQUE ' : ''}INDEX ${q(`${model.name}_${n++}`)} ON ${q(model.name)} (${idx.columns.map(q).join(', ')})`)
    }
  }
  return db
}

/** The name `buildDatabase` gave an index: partial indexes are not created and do not count. */
export function indexName(model: string, indexes: readonly IndexLike[], target: IndexLike): string | null {
  let n = 0
  for (const idx of indexes) {
    if (idx.partial) continue
    if (idx === target) return `${model}_${n}`
    n++
  }
  return null
}

/** `indexedBy` makes SQLite use exactly the index the analysis chose, so the plan answers "does that index give the order". */
export function sqlForBranch(table: string, branch: Branch, orderBy: readonly string[], indexedBy?: string | null): string | null {
  if (branch.partial || branch.relation.length > 0) return null
  const where = [...branch.eq.map((c) => `${q(c)} = ?`), ...branch.range.map((c) => `${q(c)} > ?`), ...branch.text.map((c) => `${q(c)} LIKE ?`)]
  return `SELECT * FROM ${q(table)}${indexedBy ? ` INDEXED BY ${q(indexedBy)}` : ''}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}${orderBy.length ? ` ORDER BY ${orderBy.map(q).join(', ')}` : ''}`
}

export type PlanKind = 'indexed' | 'range-only' | 'scan'
export function planOf(db: DatabaseSync, sql: string): { kind: PlanKind; eqTerms: number; text: string; tempSort: boolean; rightPartSort: boolean } {
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>
  const tempSort = rows.some((r) => r.detail.includes('USE TEMP B-TREE FOR ORDER BY'))
  // SQLite sorts only the trailing terms when the index gives the leading ones
  const rightPartSort = rows.some((r) => /USE TEMP B-TREE FOR (RIGHT PART OF|LAST (\d+ )?TERMS? OF) ORDER BY/.test(r.detail))
  const search = rows.map((r) => r.detail).find((d) => d.startsWith('SEARCH'))
  if (!search) return { kind: 'scan', eqTerms: 0, text: rows.map((r) => r.detail).join(' | '), tempSort, rightPartSort }
  const terms = /\(([^)]*)\)/.exec(search)?.[1] ?? ''
  const eqTerms = (terms.match(/=\?/g) ?? []).length
  return { kind: eqTerms > 0 ? 'indexed' : 'range-only', eqTerms, text: search, tempSort, rightPartSort }
}
