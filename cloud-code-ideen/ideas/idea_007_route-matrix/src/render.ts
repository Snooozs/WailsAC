import { PANEL_VOCABULARY } from './analyze.ts'
import type { Matrix, Row, Vocabulary } from './analyze.ts'

const relevantChain = (row: Row, vocab: Vocabulary): string[] => {
  const guardNames = new Set(Object.values(vocab.chain).flat())
  return row.chain
    .filter((c) => guardNames.has(c.name) || c.via === 'mount' || c.via === 'router' || c.via === 'route')
    .map((c) => `${c.name}@${c.via}`)
}

const evidenceText = (row: Row): string[] =>
  row.evidence.map((e) => `${e.kind}:${e.name}${e.detail ? `(${e.detail})` : ''}${e.via.length ? ` via ${e.via.join('>')}` : ''}`)

/** The part of a matrix that a baseline should pin: stable across formatting and unrelated line moves. */
export function snapshot(matrix: Matrix, vocab: Vocabulary = PANEL_VOCABULARY) {
  return {
    rows: matrix.rows.map((r) => ({
      id: r.id,
      class: r.class,
      chain: relevantChain(r, vocab),
      flags: r.flags.map((f) => f.replace(/line-\d+/, 'line-N')),
      body: r.validation.body,
    })),
    findings: matrix.findings.filter((f) => f.severity !== 'info').map((f) => ({ rule: f.rule, severity: f.severity, row: f.row })),
  }
}

const cell = (text: string) => text.replace(/\|/g, '\\|')

export function renderMarkdown(matrix: Matrix, meta: { typescriptVersion?: string } = {}, vocab: Vocabulary = PANEL_VOCABULARY): string {
  const lines: string[] = []
  const files = [...new Set(matrix.rows.map((r) => r.file))]
  lines.push('# Route guard matrix', '')
  lines.push(`Generated from ${matrix.rows.length} route registrations in ${files.length} files by \`ideas/idea_007_route-matrix\`. Do not edit by hand; regenerate.`)
  if (meta.typescriptVersion) lines.push(`Parsed with the TypeScript compiler ${meta.typescriptVersion}.`)
  lines.push('', 'Reading guide: **class** is the strongest access evidence found; `via` in the chain says where a middleware comes from: `global` (registered before the mount), `fall-through` (carried by an earlier mount that every later router also passes), `mount`, `router`, `route`.', '')

  const classes = new Map<string, number>()
  for (const r of matrix.rows) classes.set(r.class, (classes.get(r.class) ?? 0) + 1)
  lines.push('## Routes by class', '', '| class | routes |', '|---|---|')
  for (const [k, v] of [...classes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) lines.push(`| ${cell(k)} | ${v} |`)
  lines.push('')

  const bySeverity = (s: string) => matrix.findings.filter((f) => f.severity === s)
  lines.push('## Findings', '')
  for (const [severity, title] of [['violation', 'Violations'], ['warn', 'Warnings'], ['blind', 'Blind spots'], ['info', 'Notes']] as const) {
    const list = bySeverity(severity)
    lines.push(`### ${title} (${list.length})`, '')
    if (list.length === 0) { lines.push('None.', ''); continue }
    if (severity === 'info') {
      const byRule = new Map<string, string[]>()
      for (const f of list) byRule.set(f.rule, [...(byRule.get(f.rule) ?? []), f.row ?? '-'])
      for (const [rule, rows] of byRule) lines.push(`- **${rule}** (${rows.length}): ${rows.slice(0, 6).map((r) => `\`${r}\``).join(', ')}${rows.length > 6 ? ', …' : ''}`)
      lines.push('')
      continue
    }
    lines.push('| rule | route | where | message |', '|---|---|---|---|')
    for (const f of list) lines.push(`| ${f.rule} | ${f.row ? `\`${cell(f.row)}\`` : ''} | ${f.where} | ${cell(f.message)} |`)
    lines.push('')
  }

  lines.push('## Matrix', '')
  for (const file of files) {
    lines.push(`### ${file}`, '', '| route | line | class | chain | evidence | body | flags |', '|---|---|---|---|---|---|---|')
    for (const r of matrix.rows.filter((x) => x.file === file)) {
      lines.push(`| \`${cell(r.id)}\` | ${r.line} | ${cell(r.class)} | ${cell(relevantChain(r, vocab).join(', '))} | ${cell(evidenceText(r).filter((e) => !e.startsWith('user:')).join('; '))} | ${cell(r.validation.body)} | ${cell(r.flags.join(', '))} |`)
    }
    lines.push('')
  }
  return lines.join('\n')
}
