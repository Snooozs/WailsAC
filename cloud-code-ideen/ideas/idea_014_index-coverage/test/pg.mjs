// Helpers for the PostgreSQL oracle: a throwaway local cluster (tools/tmp-postgres.mjs) and a reader for EXPLAIN (FORMAT JSON).
import { postgresAvailable, startTempPostgres } from '../../../tools/tmp-postgres.mjs'

export { postgresAvailable, startTempPostgres }
export const pgSkip = postgresAvailable() ? false : 'no local PostgreSQL server (postgresql-16 package)'

const walk = (plan, out = []) => { out.push(plan); for (const child of plan.Plans ?? []) walk(child, out); return out }

/** All nodes of an EXPLAIN (FORMAT JSON) result. */
export const planNodes = (json) => walk(JSON.parse(json)[0].Plan)

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * What the planner did with the filter, in the vocabulary of the analysis: `indexed` when an index node's condition
 * constrains the index's leading column by equality, `range-only` when only by a range, `scan` otherwise (a sequential
 * scan, or an index read whose condition does not touch the leading column).
 * `indexColumns` maps an index name to its columns in order.
 */
export function planKind(json, indexColumns) {
  let eq = false
  let range = false
  for (const node of planNodes(json)) {
    const name = node['Index Name']
    if (!name) continue
    const leading = indexColumns.get(name)?.[0]
    if (!leading) continue
    const cond = node['Index Cond'] ?? ''
    const col = `"?${escapeRe(leading)}"?`
    if (new RegExp(`\\(${col}\\s*=\\s*\\$?[\\w'.:]+`).test(cond) || new RegExp(`\\(\\(?${col}\\s*=`).test(cond)) eq = true
    if (new RegExp(`\\(${col}\\s*(>=|<=|>|<)\\s*`).test(cond)) range = true
  }
  return eq ? 'indexed' : range ? 'range-only' : 'scan'
}

/** Which sort the plan contains: a full Sort, an Incremental Sort (the start of the order came from an index), or none. */
export function planSort(json) {
  const types = planNodes(json).map((n) => n['Node Type'])
  return types.includes('Sort') ? 'sort' : types.includes('Incremental Sort') ? 'incremental' : 'none'
}
