import { describe, LARGE_MODELS } from './analyze.ts'
import type { Analysis, Finding } from './analyze.ts'

/** A finding key without line numbers, so a baseline notices a new problem and not a moved line. */
export const findingKey = (f: Finding): string => {
  const site = /^(.*?):\d+ (\S+)$/.exec(f.where)
  if (site) return `${f.rule} ${site[1]} ${site[2]}`
  // a foreign key is named by its columns; the include sites in its message move with the code
  return f.rule === 'F1' ? `${f.rule} ${f.where}` : `${f.rule} ${f.where}: ${f.message}`
}

export function countsByKey(findings: readonly Finding[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const f of findings) out[findingKey(f)] = (out[findingKey(f)] ?? 0) + 1
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
}

const TITLES: Record<string, string> = {
  I1: 'I1 Filter on a large table that no index serves',
  I2: 'I2 Unfiltered read of a large table without a limit',
  I3: 'I3 Text match on a large table',
  I4: 'I4 Index finds the rows, the ORDER BY sorts them afterwards',
  I5: 'I5 Part of the filter could not be read',
  D1: 'D1 schema.prisma and the migrations disagree about an index',
  D2: 'D2 A verdict depends on which of the two is believed',
  F1: 'F1 Foreign key with no index that starts with it',
  X1: 'X1 Index that is a leading prefix of another index',
}

const EXPLAIN: Record<string, string> = {
  I1: 'The filter has no equality or range column that leads an index, and the model grows with customer data, so every call reads the table. Deletes and counts count too.',
  I2: 'A `findMany`/`findFirst`/`groupBy` without `where` and without `take` on a model that grows with customer data.',
  I3: '`contains`/`startsWith`/`endsWith` cannot use a btree index; on a large table this needs a trigram index or a different query.',
  I4: 'An index narrows the rows but not in the order asked for, so the database sorts the result. Cheap on a short list, not on a big one.',
  I5: 'A spread, a variable `where` or a variable argument: the verdict covers only what is visible.',
  D1: 'schema.prisma is what `prisma migrate dev` diffs against; an index in the database that the schema does not declare is dropped by the next generated migration, and one only in the schema is created by it. Partial indexes cannot be written in schema.prisma at all.',
  D2: 'The same query is served by one set of indexes and not by the other.',
  X1: 'A plain index whose columns are the start of another index (or the same columns as a unique constraint) is written on every insert and update and serves no lookup the longer index cannot. Unique, primary and partial indexes are never reported. Removing one is a schema edit plus a migration; not done here.',
  F1: 'PostgreSQL does not index a foreign key by itself. Deleting a row of the referenced table, or joining on the key, scans the child table unless an index leads with the key columns.',
}

const cell = (s: string) => s.replace(/\|/g, '\\|')

export function renderMarkdown(a: Analysis, files: number, typescriptVersion?: string): string {
  const lines = ['# Index coverage', '', `Generated from schema.prisma, ${Object.keys(a.dbIndexes).length} models and ${files} server source files by \`ideas/idea_014_index-coverage\`. Do not edit by hand; regenerate.`]
  if (typescriptVersion) lines.push(`Parsed with the TypeScript compiler ${typescriptVersion}.`)
  const verdicts: Record<string, number> = {}
  for (const l of a.located) verdicts[l.result.verdict] = (verdicts[l.result.verdict] ?? 0) + 1
  lines.push('', `${a.located.length} Prisma calls with a where/orderBy were read. Verdict per call (the worst OR-branch counts): ${Object.entries(verdicts).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} ${n}`).join(', ')}.`)
  lines.push(`Models treated as large: ${LARGE_MODELS.join(', ')}.`, '', '| rule | findings |', '|---|---|')
  for (const rule of Object.keys(TITLES)) lines.push(`| ${rule} | ${a.findings.filter((f) => f.rule === rule).length} |`)
  lines.push('')
  for (const [rule, title] of Object.entries(TITLES)) {
    const list = a.findings.filter((f) => f.rule === rule)
    lines.push(`## ${title} (${list.length})`, '')
    if (list.length === 0) { lines.push('None.', ''); continue }
    lines.push(EXPLAIN[rule], '', '| where | severity | note |', '|---|---|---|')
    for (const f of list) lines.push(`| ${cell(f.where)} | ${f.severity} | ${cell(f.message)} |`)
    lines.push('')
  }
  lines.push('## Every call that no index serves', '', '| call | verdict | filter | order by | large |', '|---|---|---|---|---|')
  const large = new Set(LARGE_MODELS)
  for (const l of a.located.filter((x) => x.result.verdict === 'scan' || x.result.verdict === 'unfiltered')) {
    lines.push(`| ${l.query.file}:${l.query.line} ${l.query.model}.${l.query.op} | ${l.result.verdict} | ${cell(describe(l.query))} | ${l.query.orderBy.join(', ') || '-'} | ${large.has(l.query.model) ? 'yes' : 'no'} |`)
  }
  lines.push('', '## Indexes the migrated database has', '', '| model | indexes (leading column first) |', '|---|---|')
  for (const [model, list] of Object.entries(a.dbIndexes)) {
    lines.push(`| ${model} | ${list.map((i) => `${i.columns.join(', ')}${i.primary ? ' (pk)' : i.unique ? ' (unique)' : ''}${i.partial ? ' (partial)' : ''}`).join('; ') || '-'} |`)
  }
  lines.push('')
  return lines.join('\n')
}
