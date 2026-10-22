import type { Catalog } from './catalog.ts'
import type { Drift } from './diff.ts'

export interface Stats { migrations: number; tables: number; columns: number; indexes: number; foreignKeys: number; enums: number }

export const statsOf = (catalog: Catalog, migrations: number): Stats => ({
  migrations,
  tables: new Set(catalog.columns.map((c) => c.table)).size,
  columns: catalog.columns.length,
  indexes: catalog.indexes.filter((i) => !i.primary).length,
  foreignKeys: catalog.constraints.filter((c) => c.type === 'f').length,
  enums: catalog.enums.length,
})

export const driftKey = (d: Drift) => `${d.kind}:${d.table ?? ''}:${d.object ?? ''}`

export interface Baseline { entries: { kind: string; table: string; object: string; severity: string }[] }

export const baselineOf = (drift: Drift[]): Baseline => ({ entries: drift.map((d) => ({ kind: d.kind, table: d.table ?? '', object: d.object ?? '', severity: d.severity })) })

export interface Comparison { fresh: Drift[]; known: Drift[]; resolved: Baseline['entries'] }

/** Differences that are not in the baseline are new; baseline entries that no longer occur are resolved. */
export function againstBaseline(drift: Drift[], baseline: Baseline): Comparison {
  const known = new Set(baseline.entries.map((e) => `${e.kind}:${e.table}:${e.object}`))
  const present = new Set(drift.map(driftKey))
  return { fresh: drift.filter((d) => !known.has(driftKey(d))), known: drift.filter((d) => known.has(driftKey(d))), resolved: baseline.entries.filter((e) => !present.has(`${e.kind}:${e.table}:${e.object}`)) }
}

export function formatText(drift: Drift[], stats: Stats, comparison?: Comparison): string {
  const lines = drift.map((d) => `${(comparison && comparison.fresh.includes(d) ? 'NEW ' : '').padEnd(4)}${d.severity.toUpperCase().padEnd(5)} ${d.kind.padEnd(26)} ${d.message}`)
  lines.push('', `${stats.tables} tables, ${stats.columns} columns, ${stats.indexes} indexes, ${stats.foreignKeys} foreign keys, ${stats.enums} enums compared after ${stats.migrations} migrations; ${drift.length} differences (${drift.filter((d) => d.severity === 'error').length} error, ${drift.filter((d) => d.severity === 'warn').length} warn, ${drift.filter((d) => d.severity === 'info').length} info)`)
  if (comparison) lines.push(`${comparison.fresh.length} new, ${comparison.known.length} known${comparison.resolved.length ? `, ${comparison.resolved.length} resolved since the baseline: ${comparison.resolved.map((e) => `${e.kind} ${e.table}.${e.object}`).join(', ')}` : ''}`)
  return lines.join('\n')
}

const cell = (s: string | undefined) => (s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')

export function formatMarkdown(drift: Drift[], stats: Stats, options: { title?: string; note?: string } = {}): string {
  const lines = [`# ${options.title ?? 'Schema drift'}`, '']
  if (options.note) lines.push(options.note, '')
  lines.push(`Compared after ${stats.migrations} migrations: ${stats.tables} tables, ${stats.columns} columns, ${stats.indexes} indexes, ${stats.foreignKeys} foreign keys, ${stats.enums} enums.`, '')
  if (!drift.length) { lines.push('No differences.'); return lines.join('\n') }
  lines.push(`**${drift.length} differences** (${drift.filter((d) => d.severity === 'error').length} error, ${drift.filter((d) => d.severity === 'warn').length} warn, ${drift.filter((d) => d.severity === 'info').length} info).`, '', '| severity | kind | where | the database after the migrations | schema.prisma implies |', '|---|---|---|---|---|')
  for (const d of drift) lines.push(`| ${d.severity} | ${d.kind} | ${cell([d.table, d.object].filter(Boolean).join('.'))} | ${cell(d.migrations ? `\`${d.migrations}\`` : '—')} | ${cell(d.schema ? `\`${d.schema}\`` : '—')} |`)
  lines.push('', ...drift.map((d) => `* ${d.message}`))
  return lines.join('\n')
}

export const formatJson = (drift: Drift[], stats: Stats): string => JSON.stringify({ stats, drift }, null, 2)
