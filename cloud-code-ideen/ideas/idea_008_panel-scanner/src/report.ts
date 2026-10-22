import { classifyHooks, scanSource } from './scan.ts'
import type { Finding, HookKinds } from './scan.ts'

export type ScanResult = { findings: Finding[]; hooks: HookKinds; files: number }

/** Hooks come from every file under lib/ and hooks/; rules run on app/ and components/ (not on lib itself). */
export function scanTree(ts: any, files: Record<string, string>): ScanResult {
  const hookFiles = Object.fromEntries(Object.entries(files).filter(([f]) => /^(lib|hooks)\//.test(f)))
  const hooks = classifyHooks(ts, hookFiles)
  const findings: Finding[] = []
  let scanned = 0
  for (const [file, text] of Object.entries(files)) {
    if (!/^(app|components)\//.test(file) || !file.endsWith('.tsx')) continue
    scanned++
    findings.push(...scanSource(ts, text, file, hooks))
  }
  return { findings, hooks, files: scanned }
}

export const countsByRuleAndFile = (findings: readonly Finding[]): Record<string, number> => {
  const out: Record<string, number> = {}
  for (const f of findings) out[`${f.rule} ${f.file}`] = (out[`${f.rule} ${f.file}`] ?? 0) + 1
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
}

const TITLES: Record<string, string> = {
  Q1: 'Q1 Query result shown without an error state',
  T1: 'T1 Success toast before the request has answered',
  A1: 'A1 Icon-only button without an accessible name',
  A2: 'A2 Label that labels nothing',
  A3: 'A3 Click handler on a non-interactive element without a keyboard path',
}

const EXPLAIN: Record<string, string> = {
  Q1: 'The component reads a query hook and never looks at `isError`/`error`/`status`, and the app has no global query error handler, so after the retries a failed request leaves `data` undefined and the page shows its empty or zero state.',
  T1: 'A `mutate`/`mutateAsync` call is followed in the same block by `toast.success(...)`; the toast fires before the server has answered, so a failed request still says it worked.',
  A1: 'A button whose only content is an icon, with no `aria-label`, `aria-labelledby` or `title` (on the button or on the trigger that renders it): a screen reader announces just "button". Base UI `render={<Button />}` triggers are followed.',
  A2: 'A `<Label>` with no `htmlFor` that wraps no form control, or whose `htmlFor` names an id no element in the file has: clicking it focuses nothing and the control has no label.',
  A3: 'A `<tr>`/`<TableRow>`/`<div>` with an `onClick` and no way to reach (`tabIndex`) and activate (a key handler) it from the keyboard. Overlay clicks, stop-propagation wrappers and option/group roles are not reported.',
}

export function renderMarkdown(result: ScanResult, typescriptVersion?: string): string {
  const lines = ['# Panel scan', '', `Generated from ${result.files} TSX files under \`apps/web/app\` and \`apps/web/components\` by \`ideas/idea_008_panel-scanner\`. Do not edit by hand; regenerate.`]
  if (typescriptVersion) lines.push(`Parsed with the TypeScript compiler ${typescriptVersion}.`)
  lines.push('', `Query hooks found: ${result.hooks.query.size}; mutation hooks: ${result.hooks.mutation.size}.`, '')
  lines.push('| rule | findings | files |', '|---|---|---|')
  for (const rule of Object.keys(TITLES)) {
    const list = result.findings.filter((f) => f.rule === rule)
    lines.push(`| ${rule} | ${list.length} | ${new Set(list.map((f) => f.file)).size} |`)
  }
  lines.push('')
  for (const [rule, title] of Object.entries(TITLES)) {
    const list = result.findings.filter((f) => f.rule === rule)
    lines.push(`## ${title} (${list.length})`, '')
    if (list.length === 0) { lines.push('None.', ''); continue }
    lines.push(EXPLAIN[rule], '')
    lines.push('| file | line | code |', '|---|---|---|')
    for (const f of list) lines.push(`| ${f.file} | ${f.line} | \`${f.detail.replace(/\|/g, '\\|').replace(/`/g, "'")}\` |`)
    lines.push('')
  }
  return lines.join('\n')
}
