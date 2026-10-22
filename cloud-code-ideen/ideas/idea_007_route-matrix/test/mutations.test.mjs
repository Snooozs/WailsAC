// Every rule of the analysis is broken on purpose in a temporary copy of src/, and the other test files
// must fail against that copy. A mutation nobody notices is a rule nothing pins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const srcDir = new URL('../src/', import.meta.url).pathname
const testFiles = ['extract', 'analyze', 'real', 'runtime'].map((n) => new URL(`./${n}.test.mjs`, import.meta.url).pathname)

const MUTATIONS = [
  ['extract', 'findMany: a take property never caps', "p.name.text === 'take'", 'false'],
  ['extract', 'findMany: a call without arguments counts as capped', 'const capped = first &&', 'const capped = !first ||'],
  ['extract', 'admin gate: the condition need not negate isAdmin', 'const c = unwrap(cond)\n      if (ts.isPrefixUnaryExpression(c)', 'const c = unwrap(cond)\n      if (isAdminAccess(c)) return true\n      if (ts.isPrefixUnaryExpression(c)'],
  ['extract', 'admin gate: any if-statement with a negated isAdmin counts, answer or not', ' && answersDenied(n.thenStatement)) unit.adminReturns++', ') unit.adminReturns++'],
  ['extract', 'admin gate: 429 counts as a denial', '[401, 403, 404].includes', '[401, 403, 404, 429].includes'],
  ['extract', 'admin gate: the whole-condition rule is dropped', 'if (ts.isIfStatement(n) && negatesAdmin(n.expression) &&', 'if (ts.isIfStatement(n) &&'],
  ['extract', 'mounts: the prefix is not removed from the arguments', 'const rest = prefix === null ? args : args.slice(1)', 'const rest = args.slice(1)'],
  ['extract', 'routes: the handler is the second argument instead of the last', 'const handler = args[args.length - 1]', 'const handler = args[1]'],
  ['extract', 'JSON.parse counts as a schema parse', " && callee.expression.text !== 'JSON') parses.add(callee.expression.text)", ') parses.add(callee.expression.text)'],
  ['extract', 'imports: type-only imports count as imports', '!st.importClause.isTypeOnly', 'true'],
  ['extract', 'routers declared with Router() are not recorded', "if (init.expression.text === 'Router') summary.routers.push(decl.name.text)", ''],
  ['extract', 'inline handlers are named by their source text', "ts.isArrowFunction(arg) || ts.isFunctionExpression(arg) ? '<inline handler>'", "false ? '<inline handler>'"],
  ['extract', 'any identifier containing req is the request', 'const REQ = /^_?req(uest)?$/', 'const REQ = /req/'],
  ['analyze', 'fall-through guards of earlier mounts are ignored', "for (const a of m.args) if (routerOf(a) === null) chain.push({ name: a, line: m.line, via: hasRouter ? 'fall-through' : 'global', file: input.entry })", "for (const a of m.args) if (routerOf(a) === null && !hasRouter) chain.push({ name: a, line: m.line, via: 'global', file: input.entry })"],
  ['analyze', 'mount prefixes are ignored', "if (m.kind !== 'use' || !prefixMatches(m.prefix, ownPath)) continue", "if (m.kind !== 'use') continue"],
  ['analyze', 'later mounts also guard earlier routers', 'for (let j = 0; j < mountIndex; j++)', 'for (let j = 0; j < entry.mounts.length; j++)'],
  ['analyze', 'a prefix matches by string start, not by path segment', 'fullPath.startsWith(`${prefix}/`)', 'fullPath.startsWith(prefix)'],
  ['analyze', 'helper depth limit raised', 'const MAX_DEPTH = 4', 'const MAX_DEPTH = 10'],
  ['analyze', 'helper depth limit lowered', 'const MAX_DEPTH = 4', 'const MAX_DEPTH = 3'],
  ['analyze', 'traversal descends into the access primitives', 'if (kindOf.has(callee)) continue', ''],
  ['analyze', 'lists of shared helpers are blamed on every caller', 'if (f === file) {', 'if (true) {'],
  ['analyze', 'unvalidated bodies are never reported', 'w?.readsBody && w.parses.size === 0', 'w?.readsBody && false'],
  ['analyze', 'a signature check does not count as body validation', 'w.parses.size === 0 && w.verifies.size === 0) flags.push', 'w.parses.size === 0) flags.push'],
  ['analyze', 'GET counts as state-changing', "const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])", "const MUTATING = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])"],
  ['analyze', 'the api-key class is never assigned', "if (chainHas(chain, vocab.chain.apiKey)) klass = 'api-key'\n    else if", 'if (false) klass = "api-key"\n    else if'],
  ['analyze', 'membership-level access is not its own class', "else if (evidence.some((e) => e.kind === 'member')) klass = `license:member${adminGate ? '+admin-gate' : adminAware ? '+admin-aware' : ''}`\n", ''],
  ['analyze', 'any isAdmin mention is an admin gate', 'const adminGate = Boolean(w && w.adminReturns > 0)', 'const adminGate = Boolean(w?.checksAdmin)'],
  ['analyze', 'the positional-guard flag is never raised', '&& !adminGate) flags.push(\'positional-guard\')', '&& false) flags.push(\'positional-guard\')'],
  ['analyze', 'shadowed routes are not detected', 'const dup = args.seenPaths.get(id)', 'const dup: number | undefined = undefined'],
  ['analyze', 'unmounted routers are not reported (R9)', 'if (count > 0 && !mounted.has(', 'if (false && !mounted.has('],
  ['analyze', 'stale vocabulary is not reported (R8)', 'if (!known.has(name)) findings.push(', 'if (false) findings.push('],
  ['analyze', 'only :id counts as an id parameter', '/\\/:(id|[A-Za-z]+Id|[A-Za-z]+_id)\\b/.test(path)', '/\\/:id\\b/.test(path)'],
  ['analyze', '/api/admin paths are not checked (R7)', "if (/^\\/api\\/admin(\\/|$)/.test(path) &&", "if (false && /^\\/api\\/admin(\\/|$)/.test(path) &&"],
  ['analyze', 'helpers in other files are not followed', "const imp = own(summaries[file]?.imports, name) as { spec: string; name: string } | undefined\n    if (!imp) return null", "const imp = undefined as { spec: string; name: string } | undefined\n    if (!imp) return null"],
  ['analyze', 'Object.prototype names resolve as units', 'record && Object.hasOwn(record, key) ? record[key] : undefined', 'record?.[key]'],
  ['sources', 'imports written as ./x.js are not mapped to x.ts', "base.replace(/\\.js$/, '.ts'), `${base}.ts`", "base, `${base}.ts`"],
  ['render', 'the snapshot carries line numbers', 'id: r.id,\n      class: r.class,', 'id: r.id,\n      line: r.line,\n      class: r.class,'],
  ['render', 'the snapshot drops route-level guards', "c.via === 'mount' || c.via === 'router' || c.via === 'route'", "c.via === 'mount' || c.via === 'router'"],
]

function run(dir) {
  return new Promise((resolve) => {
    // NODE_TEST_CONTEXT marks a worker of the running test runner; inherited, the child would not run as its own run.
    const env = { ...process.env, ROUTE_MATRIX_SRC: dir }
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--no-warnings', '--test', ...testFiles], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
}

test(`every one of ${MUTATIONS.length} deliberate breaks of the analysis is caught by the other tests`, { timeout: 600_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'route-matrix-mutation-'))
  try {
    const prepared = MUTATIONS.map(([file, name, find, replace], i) => {
      const text = readFileSync(join(srcDir, `${file}.ts`), 'utf8')
      const occurrences = text.split(find).length - 1
      assert.equal(occurrences, 1, `mutation "${name}": pattern must occur exactly once in ${file}.ts, found ${occurrences} (source changed? update the pattern)`)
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
