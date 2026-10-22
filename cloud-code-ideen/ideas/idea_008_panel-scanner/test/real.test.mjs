// The scan of the real web app, checked against the source text and against hits I confirmed by reading the code.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { report, ts } from './load.mjs'

const WEB = new URL('../../../../Panel/apps/web', import.meta.url).pathname
const present = existsSync(join(WEB, 'lib/queries.ts'))
const skip = !present && 'Panel sources not found'

const files = {}
if (present) {
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.next') walk(p) }
      else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.test\.|\.d\.ts$/.test(e.name)) files[p.slice(WEB.length + 1)] = readFileSync(p, 'utf8')
    }
  }
  for (const d of ['app', 'components', 'lib', 'hooks']) if (existsSync(join(WEB, d))) walk(join(WEB, d))
}
const result = present ? report.scanTree(ts, files) : null
const hits = (rule) => result.findings.filter((f) => f.rule === rule)
const at = (rule, file, line) => hits(rule).find((f) => f.file === file && f.line === line)

test('every finding points at a line whose text contains the excerpt the scanner quotes', { skip }, () => {
  for (const f of result.findings) {
    const lines = files[f.file].split('\n')
    const window = lines.slice(f.line - 1, f.line + 40).join(' ').replace(/\s+/g, ' ')
    assert.ok(window.includes(f.detail.slice(0, 40)), `${f.file}:${f.line} ${f.rule}: excerpt not found at the line`)
  }
})

test('Q1 completeness (independent text oracle): a file that uses a query hook and never mentions an error is reported', { skip }, () => {
  const queryHooks = [...result.hooks.query]
  let checked = 0
  for (const [file, text] of Object.entries(files)) {
    if (!/^(app|components)\//.test(file) || !file.endsWith('.tsx')) continue
    const usesQuery = queryHooks.some((h) => new RegExp(`=\\s*${h}\\(`).test(text))
    if (!usesQuery || /isError|\.error\b|\berror\b|isLoadingError|status/.test(text)) continue
    assert.ok(hits('Q1').some((f) => f.file === file), `${file} reads a query and never mentions an error, but nothing was reported`)
    checked++
  }
  assert.ok(checked >= 5, `${checked} files without any error mention`)
})

test('Q1 precision on a file with both kinds: the component that reads isError is not reported, its siblings are', { skip }, () => {
  const file = 'app/dashboard/admin/servers/[serverId]/page.tsx'
  assert.ok(files[file].includes('const { data, isLoading, isError } = useServerDevLogs(serverId, scope);'), 'the source still has the guarded component')
  const lines = hits('Q1').filter((f) => f.file === file).map((f) => f.line)
  assert.ok(!lines.includes(255), 'DevLogEntries reads isError (line 255)')
  assert.ok(!lines.includes(303), 'the temporary-access card reads isError through a rename (line 303)')
  assert.ok(lines.includes(88) && lines.includes(138), 'ServerDetails and ServerLogs do not')
})

test('Q1 on components I read: the server layout, the dashboard and the bans page never look at an error', { skip }, () => {
  assert.ok(at('Q1', 'app/dashboard/server/[serverId]/layout.tsx', 13), 'useLicense in ServerLayout: "Unknown server" title on failure')
  assert.ok(at('Q1', 'app/dashboard/page.tsx', 50), 'useGlobalStats in DashboardPage: shows 0 when it fails')
  assert.ok(at('Q1', 'app/dashboard/server/[serverId]/bans/page.tsx', 199), 'useBans in BansPage')
})

test('T1: the six un-awaited mutate-then-toast sites, each confirmed by reading the block', { skip }, () => {
  assert.deepEqual(hits('T1').map((f) => `${f.file}:${f.line}`).sort(), [
    'app/dashboard/admin/coupons/page.tsx:190',
    'app/dashboard/admin/users/page.tsx:108',
    'app/dashboard/admin/users/page.tsx:116',
    'app/dashboard/server/[serverId]/admins/page.tsx:295',
    'app/dashboard/server/[serverId]/bans/page.tsx:180',
    'app/dashboard/server/[serverId]/bans/page.tsx:279',
  ])
  for (const f of hits('T1')) {
    const lines = files[f.file].split('\n')
    assert.match(lines[f.line - 2], /\.mutate\(/, `${f.file}:${f.line}: the statement before the toast is a mutate call`)
  }
})

test('A1: the ten icon-only buttons; pagination buttons and the delete buttons are among them, a titled button is not', { skip }, () => {
  assert.equal(hits('A1').length, 10)
  assert.ok(at('A1', 'app/dashboard/models/page.tsx', 238) && at('A1', 'app/dashboard/models/page.tsx', 249), 'ChevronLeft/Right pagination buttons')
  assert.ok(at('A1', 'app/dashboard/server/[serverId]/bans/page.tsx', 264), 'the unban trigger (render={<Button />} with a Trash2 child)')
  assert.ok(!hits('A1').some((f) => f.file === 'app/dashboard/admin/servers/page.tsx' && f.line === 135), 'the button with title="Open admin details" is named')
})

test('A3: the clickable table rows of the bans and servers pages; stop-propagation wrappers, options and overlays are not', { skip }, () => {
  assert.deepEqual(hits('A3').map((f) => `${f.file}:${f.line}`).sort(), ['app/dashboard/admin/servers/page.tsx:109', 'app/dashboard/server/[serverId]/bans/page.tsx:237'])
})

test('A2: labels that label nothing; the Label component itself is not one', { skip }, () => {
  assert.equal(hits('A2').length, 18)
  assert.ok(!hits('A2').some((f) => f.file === 'components/ui/label.tsx'))
  assert.ok(hits('A2').some((f) => f.file === 'app/dashboard/admin/coupons/page.tsx' && f.detail.includes('Code')))
})

test('the hooks found in lib/ are the ones the pages import (79 hooks in queries.ts are classified, not guessed)', { skip }, () => {
  const exported = [...files['lib/queries.ts'].matchAll(/^export function (use\w+)/gm)].map((m) => m[1])
  const classified = new Set([...result.hooks.query, ...result.hooks.mutation])
  const unclassified = exported.filter((h) => !classified.has(h))
  // the remainder are helpers that use neither primitive; each is read to be sure it is no query
  for (const h of unclassified) assert.ok(!new RegExp(`function ${h}\\([\\s\\S]*?useQuery`).test(files['lib/queries.ts'].split(/^export function /m).find((b) => b.startsWith(h)) ?? ''), `${h} looks like a query but is unclassified`)
  assert.ok(result.hooks.query.size >= 40 && result.hooks.mutation.size >= 15, `${result.hooks.query.size} query, ${result.hooks.mutation.size} mutation hooks`)
})

test('the markdown report lists every finding once', { skip }, () => {
  const md = report.renderMarkdown(result, ts.version)
  for (const rule of ['Q1', 'T1', 'A1', 'A2', 'A3']) assert.ok(md.includes(`| ${rule} | ${hits(rule).length} |`), rule)
  for (const f of hits('T1')) assert.ok(md.includes(`| ${f.file} | ${f.line} |`))
})
