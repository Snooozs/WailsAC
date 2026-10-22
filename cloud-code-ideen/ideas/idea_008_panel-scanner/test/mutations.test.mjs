// Every rule of the scanner is broken on purpose in a temporary copy of src/, and the other tests must fail against it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const srcDir = new URL('../src/', import.meta.url).pathname
const testFiles = ['rules', 'semantics', 'real'].map((n) => new URL(`./${n}.test.mjs`, import.meta.url).pathname)

const MUTATIONS = [
  ['scan', 'A1: the render prop is not followed', 'const a = attr(node, \'render\')', 'const a = null as any'],
  ['scan', 'A1: title does not name a button', "const NAME_ATTRS = ['aria-label', 'aria-labelledby', 'title']", "const NAME_ATTRS = ['aria-label', 'aria-labelledby']"],
  ['scan', 'A1: aria-label counts even when empty', "return a && attrText(a) !== '' })", 'return Boolean(a) })'],
  ['scan', 'A1: unknown content is treated as an icon', "const contentKind = (children: any[]): Kind => {\n    const kinds = children.map(kindOfNode)\n    if (kinds.includes('text')) return 'text'\n    if (kinds.includes('unknown')) return 'unknown'", "const contentKind = (children: any[]): Kind => {\n    const kinds = children.map(kindOfNode)\n    if (kinds.includes('text')) return 'text'\n    if (kinds.includes('unknown')) return 'icon'"],
  ['scan', 'A1: only the first branch of a conditional is read', 'return mergeBranches([kindOfExpression(e.whenTrue), kindOfExpression(e.whenFalse)])', 'return kindOfExpression(e.whenTrue)'],
  ['scan', 'A1: spread props do not stop the verdict', 'if (isButton && !hasSpread(node) && !(target && hasSpread(target))) {', 'if (isButton) {'],
  ['scan', 'A1: icons from any module count', 'if (ICON_MODULES.includes(spec)) iconNames.add(el.name.text)', 'iconNames.add(el.name.text)'],
  ['scan', 'A2: a wrapped control does not count', 'if ((ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) && FORM_CONTROL_TAGS.has(tagName(openingOf(n)))) wraps = true', ''],
  ['scan', 'A2: htmlFor is trusted without a target', 'const targetMissing = forText !== null && forText !== \'\' && !idsInFile.literal.has(forText) && !idsInFile.dynamic', 'const targetMissing = false'],
  ['scan', 'A2: a computed id is ignored', 'if (t === null) idsInFile.dynamic = true', 'if (t === null) void 0'],
  ['scan', 'A2: labels with spread props are judged', "if ((tag === 'Label' || tag === 'label') && !hasSpread(node)) {", "if (tag === 'Label' || tag === 'label') {"],
  ['scan', 'A3: a key handler alone is enough', "if (!keyboard || !attr(opening, 'tabIndex')) add('A3'", "if (!keyboard) add('A3'"],
  ['scan', 'A3: tabIndex alone is enough', "if (!keyboard || !attr(opening, 'tabIndex')) add('A3'", "if (!attr(opening, 'tabIndex')) add('A3'"],
  ['scan', 'A3: stop-propagation wrappers are reported', '!stopsPropagationOnly(attr(opening, \'onClick\')) &&', ''],
  ['scan', 'A3: overlay clicks are reported', ' !isBackdropClick(attr(opening, \'onClick\')) &&', ''],
  ['scan', 'A3: option roles are reported', "!['option', 'group', 'presentation', 'none', 'menuitem'].includes(roleText ?? '')", "!['group', 'presentation', 'none', 'menuitem'].includes(roleText ?? '')"],
  ['scan', 'Q1: status is not an error read', "const ERROR_PROPS = new Set(['isError', 'error', 'isLoadingError', 'status', 'failureReason', 'isRefetchError'])", "const ERROR_PROPS = new Set(['isError', 'error', 'isLoadingError', 'failureReason', 'isRefetchError'])"],
  ['scan', 'Q1: the property name is read instead of the local name', "(el.propertyName ?? el.name).getText(sf)", 'el.name.getText(sf)'],
  ['scan', 'Q1: passing the result on is not an escape', 'if (escapes) aware = true', ''],
  ['scan', 'Q1: a mutation hook counts as a query', 'if (!hook || !hooks.query.has(hook)) continue', 'if (!hook) continue'],
  ['scan', 'Q1: nested functions are merged into their parent', "if (!root && (ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n))) return", ''],
  ['scan', 'T1: awaited calls count', "if (!ts.isExpressionStatement(st)) continue\n        const e = st.expression", "if (!ts.isExpressionStatement(st)) continue\n        const e = ts.isAwaitExpression(st.expression) ? st.expression.expression : st.expression"],
  ['scan', 'T1: only mutate, not mutateAsync', "if (method === 'mutate' || method === 'mutateAsync') pending = st", "if (method === 'mutate') pending = st"],
  ['scan', 'T1: any toast method counts', "method === 'success' && ts.isIdentifier(callee)", "ts.isIdentifier(callee)"],
  ['scan', 'T1: the pending mutate is never cleared', 'add(\'T1\', \'warn\', st, \'success toast fires right after an un-awaited mutate call, before the request has answered\')\n            pending = null', 'add(\'T1\', \'warn\', st, \'success toast fires right after an un-awaited mutate call, before the request has answered\')'],
  ['scan', 'hooks: wrapper hooks are not followed', 'if ([...callees].some((c) => isQuery(c) || query.has(c)))', 'if ([...callees].some((c) => isQuery(c)))'],
  ['scan', 'hooks: a hook that also mutates stays a query', "if (callees.has('useMutation')) mutation.add(name)", ''],
  ['report', 'only lib/ is used for hooks, app/ is not scanned', "!/^(app|components)\\//.test(file) || !file.endsWith('.tsx')", "!/^(components)\\//.test(file) || !file.endsWith('.tsx')"],
  ['report', 'lib/ files are scanned for rules too', "!/^(app|components)\\//.test(file) || !file.endsWith('.tsx')", "!/^(app|components|lib)\\//.test(file) || !file.endsWith('.tsx')"],
]

function run(dir) {
  return new Promise((resolve) => {
    const env = { ...process.env, SCANNER_SRC: dir }
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--no-warnings', '--test', ...testFiles], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
}

test(`every one of ${MUTATIONS.length} deliberate breaks of the scanner is caught by the other tests`, { timeout: 900_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'panel-scanner-mutation-'))
  try {
    const prepared = MUTATIONS.map(([file, name, find, replace], i) => {
      const text = readFileSync(join(srcDir, `${file}.ts`), 'utf8')
      const occurrences = text.split(find).length - 1
      assert.equal(occurrences, 1, `mutation "${name}": pattern must occur exactly once in ${file}.ts, found ${occurrences}`)
      const dir = join(root, `m${i}`)
      cpSync(srcDir, dir, { recursive: true })
      writeFileSync(join(dir, `${file}.ts`), text.replace(find, replace))
      return { name, dir }
    })
    const control = await run(srcDir.replace(/\/$/, ''))
    assert.equal(control.code, 0, `the unmutated source must pass before mutations mean anything:\n${control.out.slice(-1500)}`)
    const survivors = []
    for (let start = 0; start < prepared.length; start += 4) {
      const batch = prepared.slice(start, start + 4)
      const results = await Promise.all(batch.map(async ({ name, dir }) => ({ name, ...(await run(dir)) })))
      for (const r of results) if (r.code === 0) survivors.push(r.name)
    }
    assert.deepEqual(survivors, [], `mutations that no test noticed: ${survivors.join('; ')}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
