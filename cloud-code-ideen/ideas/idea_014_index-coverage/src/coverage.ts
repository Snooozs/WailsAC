// Decides, for a query shape, which index could serve it and how well. The rule is the btree prefix rule: an index helps
// when its leading columns are constrained by equality; one range column or the ORDER BY may follow the equality prefix.
import type { Branch, Query } from './queries.ts'

export type IndexLike = { name?: string; columns: string[]; unique: boolean; primary?: boolean; partial?: boolean }
export type Verdict = 'point' | 'indexed' | 'range-only' | 'relation' | 'scan' | 'unfiltered' | 'unknown'
/** `covered`: the index gives the order; `partial`: it gives the start of it, the rest is a cheap sort within groups of ties (PostgreSQL 13+ incremental sort); `needed`: a full sort. */
export type Sort = 'covered' | 'partial' | 'needed' | 'none'
export type BranchResult = { verdict: Verdict; index: IndexLike | null; eqPrefix: number; sort: Sort; text: boolean }
export type QueryResult = { verdict: Verdict; sort: Sort; branches: BranchResult[]; text: boolean; partial: boolean }

const RANK: Verdict[] = ['point', 'indexed', 'range-only', 'relation', 'unknown', 'unfiltered', 'scan']
export const worst = (a: Verdict, b: Verdict): Verdict => (RANK.indexOf(a) >= RANK.indexOf(b) ? a : b)

export function evaluateBranch(branch: Branch, orderBy: readonly string[], indexes: readonly IndexLike[], unfilteredIsFull = true): BranchResult {
  const eq = new Set(branch.eq)
  const range = new Set(branch.range)
  const text = branch.text.length > 0
  // a column fixed by an equality has the same value in every row: it cannot change the order
  const order = orderBy.filter((c) => !eq.has(c))
  let best: { index: IndexLike; k: number; rangeNext: boolean; sortCovered: boolean; sortPartial: boolean } | null = null
  for (const index of indexes) {
    if (index.partial) continue
    let k = 0
    while (k < index.columns.length && eq.has(index.columns[k])) k++
    const rangeNext = k < index.columns.length && range.has(index.columns[k])
    if (k === 0 && !rangeNext) continue
    // an index column fixed by an equality is a constant in the result, so it does not stand between two ordering columns
    const after = index.columns.slice(k).filter((c) => !eq.has(c))
    let matched = 0
    while (matched < order.length && after[matched] === order[matched]) matched++
    const sortCovered = order.length > 0 && matched === order.length
    const sortPartial = matched > 0 && matched < order.length
    const cand = { index, k, rangeNext, sortCovered, sortPartial }
    const score = (c: typeof cand) => c.k * 100 + (c.rangeNext ? 10 : 0) + (c.sortCovered ? 5 : c.sortPartial ? 2 : 0) + (c.index.unique ? 1 : 0)
    if (!best || score(cand) > score(best)) best = cand
  }
  let verdict: Verdict
  if (best && best.k > 0) verdict = best.index.unique && best.k === best.index.columns.length ? 'point' : 'indexed'
  else if (best) verdict = 'range-only'
  else if (branch.relation.length > 0 && eq.size === 0 && range.size === 0) verdict = 'relation'
  else if (branch.partial && eq.size === 0 && range.size === 0 && branch.text.length === 0) verdict = 'unknown'
  else if (eq.size === 0 && range.size === 0 && branch.text.length === 0) verdict = unfilteredIsFull ? 'unfiltered' : 'scan'
  else verdict = 'scan'
  // a point lookup returns at most one row: nothing to sort
  const sort: Sort = orderBy.length === 0 ? 'none' : verdict === 'point' || order.length === 0 || best?.sortCovered ? 'covered' : best?.sortPartial ? 'partial' : 'needed'
  return { verdict, index: best?.index ?? null, eqPrefix: best?.k ?? 0, sort, text }
}

export function evaluateQuery(query: Query, indexes: readonly IndexLike[]): QueryResult {
  const results = query.branches.map((b) => evaluateBranch(b, query.orderBy, indexes))
  let verdict = results[0].verdict
  for (const r of results) verdict = worst(verdict, r.verdict)
  const sort: Sort = results.some((r) => r.sort === 'needed') ? 'needed' : results.some((r) => r.sort === 'partial') ? 'partial' : results.every((r) => r.sort === 'none') ? 'none' : 'covered'
  return { verdict, sort, branches: results, text: results.some((r) => r.text), partial: query.branches.some((b) => b.partial) }
}
