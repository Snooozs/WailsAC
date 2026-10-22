import { RULES } from './rules.ts'
import type { Finding, LintReport } from './rules.ts'

export interface ReportOptions {
  showHistoric?: boolean
  showInfo?: boolean
  since?: string
}

const order = { error: 0, warn: 1, info: 2 } as const

function visible(report: LintReport, options: ReportOptions): Finding[] {
  return report.findings
    .filter((f) => (options.showHistoric || !f.historic) && (options.showInfo || f.severity !== 'info'))
    .sort((a, b) => (a.migration < b.migration ? -1 : a.migration > b.migration ? 1 : a.line - b.line || order[a.severity] - order[b.severity]))
}

export function formatText(report: LintReport, options: ReportOptions = {}): string {
  const lines: string[] = []
  const historic = report.findings.filter((f) => f.historic).length
  for (const f of visible(report, options)) {
    const tag = f.acked ? 'ACKED' : f.historic ? 'HISTORIC' : f.severity === 'error' ? 'FAIL' : f.severity.toUpperCase()
    lines.push(`${tag.padEnd(8)} ${f.migration}:${f.line} ${f.rule} ${f.severity} ${f.message}${f.acked ? ` [ack: ${f.ackReason}]` : ''}`)
  }
  lines.push('', `${report.migrations.length} migrations, ${report.findings.length} findings (${historic} historic${options.since ? `, before ${options.since}` : ''}), ${report.failing.length} failing`)
  return lines.join('\n')
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ')

export function formatMarkdown(report: LintReport, options: ReportOptions & { title?: string; note?: string } = {}): string {
  const lines: string[] = [`# ${options.title ?? 'Migration safety'}`, '']
  if (options.note) lines.push(options.note, '')
  const counts = new Map<string, { current: number; historic: number; acked: number }>()
  for (const f of report.findings) {
    const row = counts.get(f.rule) ?? { current: 0, historic: 0, acked: 0 }
    if (f.acked) row.acked++
    else if (f.historic) row.historic++
    else row.current++
    counts.set(f.rule, row)
  }
  lines.push(`${report.migrations.length} migrations${options.since ? `; "historic" means older than \`${options.since}\` (before the production release of 2026-09-30, AGENTS.md rule 4)` : ''}.`, '')
  lines.push('| rule | meaning | current | historic | acknowledged |', '|---|---|---|---|---|')
  for (const rule of Object.keys(RULES)) {
    const c = counts.get(rule)
    if (c) lines.push(`| ${rule} | ${cell(RULES[rule])} | ${c.current} | ${c.historic} | ${c.acked} |`)
  }
  lines.push('', `**Failing now: ${report.failing.length}.**`, '')
  const current = report.findings.filter((f) => !f.historic && f.severity !== 'info')
  lines.push('## Current (not historic)', '')
  if (!current.length) lines.push('Nothing at warning level or above.', '')
  else {
    lines.push('| migration | line | rule | severity | message |', '|---|---|---|---|---|')
    for (const f of current) lines.push(`| ${f.migration} | ${f.line} | ${f.rule} | ${f.severity}${f.acked ? ' (acked)' : ''} | ${cell(f.message)} |`)
    lines.push('')
  }
  const old = report.findings.filter((f) => f.historic && f.severity !== 'info')
  if (old.length) {
    lines.push('## Historic (kept for reference, never failing)', '', '| migration | line | rule | severity | message |', '|---|---|---|---|---|')
    for (const f of old) lines.push(`| ${f.migration} | ${f.line} | ${f.rule} | ${f.severity} | ${cell(f.message)} |`)
    lines.push('')
  }
  const infoCount = report.findings.filter((f) => f.severity === 'info').length
  lines.push(`${infoCount} findings at info level are not listed (small-table index builds, renamed indexes, SELECTs).`, '')
  return lines.join('\n')
}

export function formatJson(report: LintReport): string {
  return JSON.stringify({ migrations: report.migrations.map((m) => ({ name: m.name, statements: m.statements, findings: m.findings })), failing: report.failing.length }, null, 2)
}

const commentText = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')

/** A SQL script with the pre-flight queries of the visible findings. Nothing connects anywhere: a person reads it and runs it
 * against the database the migration will meet. The wrapper makes the database refuse a write even if a query were wrong. */
export function formatPreflight(report: LintReport, options: ReportOptions = {}): string {
  const lines: string[] = [
    '-- Pre-flight queries, generated from the migration files. Read-only SELECTs; the linter never connects to a database.',
    '-- Run them yourself against the database the migration will meet. A migration is safe from the failure it names when its query finds nothing.',
    'BEGIN READ ONLY;',
    '',
  ]
  let count = 0
  for (const finding of visible(report, options)) {
    for (const query of finding.preflight ?? []) {
      count++
      lines.push(`-- ${commentText(finding.migration)}:${finding.line}`, `-- Looks for: ${commentText(query.what)}`, `-- The migration fails when: ${commentText(query.failsWhen)}`, `${query.sql};`, '')
    }
  }
  if (count === 0) lines.push('-- No pre-flight query applies to the migrations selected.', '')
  lines.push('ROLLBACK;')
  return lines.join('\n')
}
