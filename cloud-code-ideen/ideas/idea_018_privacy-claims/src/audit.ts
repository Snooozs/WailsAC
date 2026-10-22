// Puts the pieces together: the policy's sentences, the ledger, the checks and the column inventory. `problems` is the list
// of things a person has to look at again; an empty list means the ledger still describes the policy and the code.
import { CHECKS, runAll } from './checks.ts'
import type { CheckResult, Ctx } from './checks.ts'
import { personalColumnCandidates } from './inventory.ts'
import { COLUMNS, EXPECTED, GAP_FINDING, LEDGER } from './ledger.ts'
import { parseSchema } from './schema.ts'
import { PATHS } from './checks.ts'

export interface Problem { kind: string; id: string; message: string }
export interface Coverage { sentences: number; code: number; organizational: number; legal: number; external: number; unchecked: number; withCheck: number }
export interface Gap { check: string; finding: string; items: string[]; facts: string[] }
export interface Audit {
  results: Map<string, CheckResult>
  problems: Problem[]
  coverage: Coverage
  gaps: Gap[]
  columns: { id: string; type: string; cls: string; covered: string[]; note: string }[]
}

export function audit(ctx: Ctx): Audit {
  const problems: Problem[] = []
  const add = (kind: string, id: string, message: string) => problems.push({ kind, id, message })
  const ledger = new Map(LEDGER.map((entry) => [entry.id, entry]))
  const items = new Map(ctx.items.map((item) => [item.id, item]))

  for (const item of ctx.items) {
    const entry = ledger.get(item.id)
    if (!entry) add('sentence_new', item.id, `a sentence the ledger does not know: "${item.text.slice(0, 90)}"`)
    else if (entry.fp !== item.fp) add('sentence_changed', item.id, `the wording changed since it was reviewed: "${item.text.slice(0, 90)}"`)
  }
  for (const entry of LEDGER) if (!items.has(entry.id)) add('sentence_removed', entry.id, 'the ledger has a sentence the policy no longer has')

  const known = new Set(CHECKS.map((c) => c.id))
  for (const entry of LEDGER) {
    for (const id of entry.checks ?? []) if (!known.has(id)) add('check_unknown', entry.id, `lists a check that does not exist: ${id}`)
    if (entry.kind === 'code' && !(entry.checks?.length)) add('kind_mismatch', entry.id, 'is marked code but names no check')
    if (entry.kind !== 'code' && entry.checks?.length) add('kind_mismatch', entry.id, `is marked ${entry.kind} but names checks`)
  }
  const used = new Set(LEDGER.flatMap((entry) => entry.checks ?? []))
  for (const check of CHECKS) {
    if (!used.has(check.id)) add('check_unused', check.id, 'no sentence in the ledger names this check')
    for (const item of check.items) if (!items.has(item)) add('check_item_missing', check.id, `speaks to a sentence that does not exist: ${item}`)
    if (!(check.id in EXPECTED)) add('expected_missing', check.id, 'has no expected answer in the ledger')
  }

  const results = runAll(ctx)
  const gaps: Gap[] = []
  for (const check of CHECKS) {
    const r = results.get(check.id)!
    if (check.id in EXPECTED && r.verdict !== EXPECTED[check.id]) add('verdict_changed', check.id, `answered ${r.verdict}, was reviewed as ${EXPECTED[check.id]}: ${r.facts[0]}`)
    if (r.verdict === 'gap') {
      const finding = GAP_FINDING[check.id]
      if (!finding) add('gap_without_finding', check.id, 'is a gap and no finding records it')
      gaps.push({ check: check.id, finding: finding ?? '-', items: check.items, facts: r.facts })
    }
  }

  const schemaText = ctx.repo.read(PATHS.schema)
  const columns: Audit['columns'] = []
  if (schemaText === null) add('schema_unreadable', PATHS.schema, 'cannot be read')
  else {
    const schema = parseSchema(schemaText)
    const candidates = personalColumnCandidates(schema)
    const seen = new Set(candidates.map((c) => c.id))
    for (const column of candidates) {
      const decision = COLUMNS[column.id]
      if (!decision) add('column_new', column.id, `a column that can hold personal data and has no decision (${column.type})`)
      else {
        for (const sentence of decision.covered) if (!items.has(sentence)) add('column_cover_missing', column.id, `names sentence ${sentence}, which does not exist`)
        columns.push({ id: column.id, type: column.type, cls: decision.cls, covered: decision.covered, note: decision.note })
      }
    }
    for (const id of Object.keys(COLUMNS)) if (!seen.has(id)) add('column_stale', id, 'has a decision and is no longer a candidate column')
  }

  const kinds = LEDGER.reduce((n, e) => ({ ...n, [e.kind]: (n[e.kind] ?? 0) + 1 }), {} as Record<string, number>)
  const coverage: Coverage = {
    sentences: LEDGER.length,
    code: kinds.code ?? 0,
    organizational: kinds.organizational ?? 0,
    legal: kinds.legal ?? 0,
    external: kinds.external ?? 0,
    unchecked: kinds.unchecked ?? 0,
    withCheck: LEDGER.filter((e) => e.checks?.length).length,
  }
  return { results, problems, coverage, gaps, columns }
}
