// Every rule of the index analysis is broken on purpose in a temporary copy of src/, and the other tests must fail against it.
// A mutation nobody notices means a test is missing or the code is dead.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const srcDir = new URL('../src/', import.meta.url).pathname
const testFiles = ['parse', 'queries', 'coverage', 'analyze', 'oracle', 'real', 'cli'].map((n) => new URL(`./${n}.test.mjs`, import.meta.url).pathname)

const MUTATIONS = [
  // schema.ts
  ['schema', 'index options such as (sort: Desc) stay in the column name', "c.trim().replace(/\\(.*$/, '').trim()", 'c.trim()'],
  ['schema', '@@map is ignored', 'if (map) { model.table = map[1]; continue }', 'if (map) { continue }'],
  ['schema', '@@id is read as a plain index', "kind: m[1] === 'id' ? 'pk' : m[1] === 'unique' ? 'unique' : 'index'", "kind: m[1] === 'unique' ? 'unique' : 'index'"],
  ['schema', '@@unique is read as a plain index', "m[1] === 'id' ? 'pk' : m[1] === 'unique' ? 'unique' : 'index'", "m[1] === 'id' ? 'pk' : 'index'"],
  ['schema', 'a column-level @unique is ignored', "if (/@unique\\b/.test(rest)) model.indexes.push({ kind: 'unique', columns: [fname] })", ''],
  ['schema', 'a column-level @id is ignored', "if (/@id\\b/.test(rest)) model.indexes.push({ kind: 'pk', columns: [fname] })", ''],
  ['schema', 'a relation field is read as a column', 'const relation = modelNames.has(type)', 'const relation = false'],
  ['schema', 'the foreign key columns are not read', 'fkFields: fk ? columnsOf(fk[1]) : []', 'fkFields: []'],
  ['schema', 'onDelete is not read', "const onDelete = /onDelete:\\s*(\\w+)/.exec(rest)?.[1] ?? null", 'const onDelete = null'],
  ['schema', 'a compound unique is found only by its generated name', 'idx.name === selector || idx.columns.join(\'_\') === selector', 'idx.name === selector'],
  ['schema', 'a compound unique is found only by its explicit name', 'idx.name === selector || idx.columns.join(\'_\') === selector', "idx.columns.join('_') === selector"],
  ['schema', 'a single-column unique counts as compound', 'idx.columns.length > 1 && (idx.name', 'idx.columns.length > 0 && (idx.name'],
  ['schema', 'relation fields are columns of the table', '.filter((f) => !f.relation).map((f) => f.name)', '.map((f) => f.name)'],
  ['schema', 'enums are not collected', 'for (const m of text.matchAll(/^enum\\s+(\\w+)\\s*\\{/gm)) enums.push(m[1])', ''],

  // migrations.ts
  ['migrations', 'migrations run in the order they are given, not by folder name', '[...migrations].sort((a, b) => a.name.localeCompare(b.name))', '[...migrations]'],
  ['migrations', 'SQL comments are read as SQL', "const sql = raw.replace(/--.*$/gm, '')", 'const sql = raw'],
  ['migrations', 'the primary key of CREATE TABLE is not read', 'for (const pk of m[2].matchAll(', 'for (const pk of "".matchAll('],
  ['migrations', 'a partial index is treated as a full one', 'partial: /\\bWHERE\\b/i.test(m[5])', 'partial: false'],
  ['migrations', 'every index is unique', 'unique: Boolean(m[1])', 'unique: true'],
  ['migrations', 'DROP INDEX is ignored', 'if (m) { dropByName(m[1]); continue }', 'if (m) { continue }'],
  ['migrations', 'DROP TABLE is ignored', 'if (m) { tables.delete(m[1]); continue }', 'if (m) { continue }'],
  ['migrations', 'RENAME TO is ignored', 'if (m) { const t = tables.get(m[1]); if (t) { tables.delete(m[1]); t.name = m[2]; tables.set(m[2], t) } continue }', 'if (m) { continue }'],
  ['migrations', 'ADD CONSTRAINT UNIQUE is read as a primary key', "primary: m[3] === 'PRIMARY KEY'", 'primary: true'],
  ['migrations', 'DROP CONSTRAINT is ignored', 'if (m) { tables.get(m[1])?.indexes.delete(m[2]); continue }', 'if (m) { continue }'],
  ['migrations', 'IF NOT EXISTS is not accepted', 'INDEX (?:IF NOT EXISTS )?${ident}\\\\s+ON', 'INDEX ${ident}\\\\s+ON'],
  ['migrations', 'an index declared on several lines is not read', '${ident}\\\\s+ON\\\\s+${ident}\\\\s*(?:USING', '${ident} ON ${ident}\\\\s*(?:USING'],
  ['migrations', 'a partial index has the signature of a full one', "${i.partial ? ':partial' : ''}`", "`"],
  ['migrations', 'statements are not split at the semicolon', "sql.split(/;\\s*$/m)", '[sql]'],

  // queries.ts
  ['queries', 'tx is not a database receiver', "new Set(['db', 'tx', 'trx', 'prisma', 'client'])", "new Set(['db', 'trx', 'prisma', 'client'])"],
  ['queries', 'count is not a query', "'findUniqueOrThrow', 'count', 'aggregate'", "'findUniqueOrThrow', 'aggregate'"],
  ['queries', 'deleteMany is not a query', "'updateMany', 'deleteMany', 'update'", "'updateMany', 'update'"],
  ['queries', 'type assertions hide the where', 'ts.isParenthesizedExpression(e) || ts.isAsExpression(e) ||', 'ts.isParenthesizedExpression(e) ||'],
  ['queries', 'only the first branch of a conditional is read', 'return capped([...analyzeWhere(e.whenTrue, model), ...analyzeWhere(e.whenFalse, model)])', 'return analyzeWhere(e.whenTrue, model)'],
  ['queries', 'undefined is an unreadable filter', "if (ts.isIdentifier(e) && e.text === 'undefined') return [emptyBranch()]", ''],
  ['queries', 'a spread is read as nothing', 'const alts = ts.isObjectLiteralExpression(inner) || ts.isConditionalExpression(inner) ? analyzeWhere(inner, model) : [{ ...emptyBranch(), partial: true }]', 'const alts = [emptyBranch()]'],
  ['queries', 'a computed key does not make the filter partial', 'if (key === null) { branches = branches.map((b) => ({ ...b, partial: true })); continue }', 'if (key === null) { continue }'],
  ['queries', 'NOT adds its columns', "if (key === 'NOT') continue", ''],
  ['queries', 'AND is treated like OR', "if (key === 'AND') for (const a of alts)", "if (false) for (const a of alts)"],
  ['queries', 'OR is treated like AND', 'else branches = capped(branches.flatMap((b) => alts.flat().map((x) => merge(b, x))))', 'else for (const a of alts) branches = capped(branches.flatMap((b) => a.map((x) => merge(b, x))))'],
  ['queries', 'a relation field is read as a column', 'if (field?.relation) { branches = branches.map((b) => merge(b, { ...emptyBranch(), relation: [key] })); continue }', ''],
  ['queries', 'a plain value is not an equality', 'branches = branches.map((b) => merge(b, { ...emptyBranch(), eq: [key] }))\n        continue', 'continue'],
  ['queries', 'in is not an equality', "o === 'equals' || o === 'in'", "o === 'equals'"],
  ['queries', 'gte is not a range', "['gt', 'gte', 'lt', 'lte'].includes(o)", "['gt', 'lt', 'lte'].includes(o)"],
  ['queries', 'endsWith is not a text match', "['contains', 'startsWith', 'endsWith'].includes(o))) piece.text", "['contains', 'startsWith'].includes(o))) piece.text"],
  ['queries', 'an unknown operator is a plain filter', "piece.text.length === 0 && !ops.every((o: string) => o === 'not' || o === 'mode')) piece.partial = true", "piece.text.length === 0 && false) piece.partial = true"],
  ['queries', 'mode alone makes the filter unknown', "o === 'not' || o === 'mode'", "o === 'not'"],
  ['queries', 'not alone makes the filter unknown', "o === 'not' || o === 'mode'", "o === 'mode'"],
  ['queries', 'to-many relations are not recorded as loads', "if (field.list) out.push({ parent: model.name, field: field.name, child: child.name })", ''],
  ['queries', 'to-one relations are recorded as loads', "if (field.list) out.push({ parent: model.name, field: field.name, child: child.name })", "out.push({ parent: model.name, field: field.name, child: child.name })"],
  ['queries', 'nested includes are not followed', "collectLoads(q.initializer, child, out)", ''],
  ['queries', 'select is not read for loads', "(key !== 'include' && key !== 'select')", "(key !== 'include')"],
  ['queries', 'include is not read for loads', "(key !== 'include' && key !== 'select')", "(key !== 'select')"],
  ['analyze', 'a load is matched to every key of the child', "x.parent === fk.references && x.child === fk.model", "x.child === fk.model"],
  ['analyze', 'a load is matched to every child of the parent', "x.parent === fk.references && x.child === fk.model", "x.parent === fk.references"],
  ['analyze', 'the load sites are not listed in the message', "${fk.loadedBy.length ? `; loaded by include at ${fk.loadedBy.join(', ')}` : ''}", ''],
  ['queries', 'a compound unique selector is not expanded', 'if (compound && !ops.some(', 'if (false && compound && !ops.some('],
  ['queries', 'too many branches are kept', 'b.length > MAX_BRANCHES', 'b.length > 100000'],
  ['queries', 'an orderBy array is read as one key', 'const objs = ts.isArrayLiteralExpression(e) ? [...e.elements] : [e]', 'const objs = [e]'],
  ['queries', 'take is not noticed', "if (k === 'take') take = true", ''],
  ['queries', 'a call without an object argument is a full read', 'const opaque = Boolean(arg) && !ts.isObjectLiteralExpression(arg)', 'const opaque = false'],
  ['queries', 'a query without where is not unfiltered', ': where ? analyzeWhere(where, model) : [emptyBranch()]', ': where ? analyzeWhere(where, model) : [{ ...emptyBranch(), partial: true }]'],

  // coverage.ts
  ['coverage', 'partial indexes are used', 'if (index.partial) continue', ''],
  ['coverage', 'the prefix rule skips a missing column', 'while (k < index.columns.length && eq.has(index.columns[k])) k++', 'while (k < index.columns.length) { if (eq.has(index.columns[k])) k++; else break }\n    if (k === 0) for (const c of index.columns) if (eq.has(c)) k = 1'],
  ['coverage', 'a range on the first column is not noticed', 'const rangeNext = k < index.columns.length && range.has(index.columns[k])', 'const rangeNext = false'],
  ['coverage', 'every index is a candidate', 'if (k === 0 && !rangeNext) continue', ''],
  ['coverage', 'a longer prefix does not win', 'c.k * 100 +', 'c.k * 1 +'],
  ['coverage', 'a unique index does not win a tie', '(c.index.unique ? 1 : 0)', '0'],
  ['coverage', 'a partial unique prefix is a point lookup', "best.index.unique && best.k === best.index.columns.length ? 'point'", "best.index.unique ? 'point'"],
  ['coverage', 'a unique index is never a point lookup', "best.index.unique && best.k === best.index.columns.length ? 'point'", "false ? 'point'"],
  ['coverage', 'a relation filter is a scan', "else if (branch.relation.length > 0 && eq.size === 0 && range.size === 0) verdict = 'relation'", ''],
  ['coverage', 'an unreadable filter is a scan', "verdict = 'unknown'", "verdict = 'scan'"],
  ['coverage', 'an unfiltered read is a scan', "verdict = unfilteredIsFull ? 'unfiltered' : 'scan'", "verdict = 'scan'"],
  ['coverage', 'a text match alone is unfiltered', "&& branch.text.length === 0) verdict = unfilteredIsFull", ") verdict = unfilteredIsFull"],
  ['coverage', 'the worst verdict is the best one', 'RANK.indexOf(a) >= RANK.indexOf(b) ? a : b', 'RANK.indexOf(a) >= RANK.indexOf(b) ? b : a'],
  ['coverage', 'the first OR branch decides', 'for (const r of results) verdict = worst(verdict, r.verdict)', ''],
  ['coverage', 'a sort that is needed in one branch only is covered', "results.some((r) => r.sort === 'needed') ? 'needed'", "results.every((r) => r.sort === 'needed') ? 'needed'"],
  ['coverage', 'an equality column inside the index breaks the order', "index.columns.slice(k).filter((c) => !eq.has(c))", "index.columns.slice(k)"],
  ['coverage', 'equality columns count in the ORDER BY', "const order = orderBy.filter((c) => !eq.has(c))", "const order = [...orderBy]"],
  ['coverage', 'a fully constant ORDER BY still needs a sort', "verdict === 'point' || order.length === 0 || best?.sortCovered", "verdict === 'point' || best?.sortCovered"],
  ['coverage', 'the order is covered from any position of the index', "while (matched < order.length && after[matched] === order[matched]) matched++", "matched = order.filter((c) => after.includes(c)).length"],
  ['coverage', 'a covered order does not help choose the index', "(c.sortCovered ? 5 : c.sortPartial ? 2 : 0)", "(c.sortPartial ? 2 : 0)"],
  ['coverage', 'a partly covered order counts as covered', "const sortCovered = order.length > 0 && matched === order.length", "const sortCovered = order.length > 0 && matched > 0"],
  ['coverage', 'a partly covered order counts as needed', ": best?.sortPartial ? 'partial' : 'needed'", ": 'needed'"],
  ['coverage', 'a partly covered order does not help choose the index', "(c.sortCovered ? 5 : c.sortPartial ? 2 : 0)", "(c.sortCovered ? 5 : 0)"],
  ['coverage', 'the query forgets a partial branch', "results.some((r) => r.sort === 'partial') ? 'partial' : ", ""],
  ['coverage', 'a point lookup needs a sort', "verdict === 'point' || order.length === 0 || best?.sortCovered ? 'covered'", "order.length === 0 || best?.sortCovered ? 'covered'"],
  ['coverage', 'a missing sort is reported as needed', "orderBy.length === 0 ? 'none'", "orderBy.length === 0 ? 'needed'"],

  // analyze.ts
  ['analyze', 'scans of small tables are reported', 'const isLarge = large.has(l.query.model)\n    const add', 'const isLarge = true\n    const add'],
  ['analyze', 'I1 reports unfiltered reads too', "l.result.verdict === 'scan') add('I1'", "l.result.verdict !== 'point') add('I1'"],
  ['analyze', 'I2 ignores take', '&& !l.query.take &&', '&&'],
  ['analyze', 'I2 reports writes', "!['update', 'delete', 'updateMany', 'deleteMany'].includes(l.query.op) && ", ''],
  ['analyze', 'I3 does not look at text matches', "isLarge && l.result.text) add('I3'", "false) add('I3'"],
  ['analyze', 'I4 reports a covered sort', "l.result.sort === 'needed' &&", "l.result.sort !== 'none' &&"],
  ['analyze', 'I5 ignores a partial read', 'l.result.partial || l.query.opaque', 'l.query.opaque'],
  ['analyze', 'D2 does not compare the schema verdict', "JSON.stringify(l.result.branches.map((b) => b.verdict)) !== JSON.stringify(l.resultSchema.branches.map((b) => b.verdict))", 'false'],
  ['analyze', 'D2 uses the schema indexes for the database verdict', 'result: evaluateQuery(query, dbIndexes[query.model]),', 'result: evaluateQuery(query, schemaIndexes[query.model]),'],
  ['analyze', 'drift ignores indexes only in the database', 'const dbOnly = [...have].filter((x) => !want.has(x))', 'const dbOnly: string[] = []'],
  ['analyze', 'drift ignores indexes only in the schema', 'const schemaOnly = [...want].filter((x) => !have.has(x))', 'const schemaOnly: string[] = []'],
  ['analyze', 'a schema @@id is not unique', "unique: i.kind !== 'index', primary: i.kind === 'pk'", "unique: i.kind === 'unique', primary: i.kind === 'pk'"],
  ['analyze', 'a partial index serves a foreign key', '(i) => !i.partial && i.columns.length >= f.fkFields.length', '(i) => i.columns.length >= f.fkFields.length'],
  ['analyze', 'a foreign key only needs to be in the index somewhere', 'i.columns.slice(0, f.fkFields.length).includes(c)', 'i.columns.includes(c)'],
  ['analyze', 'a foreign key needs only its first column', 'f.fkFields.every((c) => i.columns.slice(0, f.fkFields.length)', 'f.fkFields.slice(0, 1).every((c) => i.columns.slice(0, f.fkFields.length)'],
  ['analyze', 'relation fields without keys are foreign keys', 'if (!f.relation || f.fkFields.length === 0) continue', 'if (!f.relation) continue'],
  ['analyze', 'F1 warns for small tables too', "severity: isLarge ? 'warn' : 'info'", "severity: 'warn'"],
  ['analyze', 'X1 reports unique indexes', 'if (i.partial || i.unique || i.primary) return\n      const cover', 'if (i.partial) return\n      const cover'],
  ['analyze', 'X1 lets a partial index cover', 'j !== i && !j.partial && j.columns.length', 'j !== i && j.columns.length'],
  ['analyze', 'X1 reports both of two identical indexes', "\n        && !(j.columns.length === i.columns.length && !j.unique && !j.primary && other > at))", ')'],
  ['analyze', 'X1 finds a prefix anywhere in the index', 'i.columns.every((c, k) => j.columns[k] === c)', 'i.columns.every((c) => j.columns.includes(c))'],
  ['analyze', 'X1 needs a longer cover', 'j.columns.length >= i.columns.length && i.columns.every', 'j.columns.length > i.columns.length && i.columns.every'],
  ['analyze', 'X1 warns for small tables', "severity: large.has(model.name) ? 'warn' : 'info',", "severity: 'warn',"],
  ['analyze', 'X1 does not say whether the schema declares the index', 'const inSchema = declared.has(signature(i))', 'const inSchema = true'],
  ['analyze', 'F1 is not reported for indexed keys', 'if (fk.indexed) continue', ''],

  // sqlite.ts (the oracle itself must notice when it stops being independent)
  ['sqlite', 'the oracle builds partial indexes', 'if (idx.partial) continue\n      db.exec', 'db.exec'],
  ['sqlite', 'the oracle drops the unique flag', "${idx.unique ? 'UNIQUE ' : ''}INDEX", 'INDEX'],
  ['sqlite', 'the oracle asks for the wrong range operator', "`${q(c)} > ?`", "`${q(c)} = ?`"],
  ['sqlite', 'the oracle ignores the sort', "${orderBy.length ? ` ORDER BY ${orderBy.map(q).join(', ')}` : ''}", ''],

  // report.ts
  ['report', 'a finding key keeps its line number', "/^(.*?):\\d+ (\\S+)$/", "/^(.*?) (\\S+)$/"],
  ['report', 'the include sites are part of a foreign key key', "return f.rule === 'F1' ? `${f.rule} ${f.where}` : `${f.rule} ${f.where}: ${f.message}`", "return `${f.rule} ${f.where}: ${f.message}`"],
  ['report', 'two findings of one kind count once', "(out[findingKey(f)] ?? 0) + 1", "1"],
  ['report', 'the counts are not sorted', ".sort(([a], [b]) => a.localeCompare(b))", ""],
  ['report', 'a partial index is not marked in the inventory', "${i.partial ? ' (partial)' : ''}", "''"],
  ['report', 'the heading shows no count', "lines.push(`## ${title} (${list.length})`, '')", "lines.push(`## ${title}`, '')"],
  ['report', 'the redundant-index rule has no section', "  X1: 'X1 Index that is a leading prefix of another index',\n}", "}"],
]

function run(dir) {
  return new Promise((resolve) => {
    const env = { ...process.env, INDEX_SRC: dir }
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--no-warnings', '--test', ...testFiles], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
}

test(`every one of ${MUTATIONS.length} deliberate breaks of the index analysis is caught by the other tests`, { timeout: 1_800_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'index-coverage-mutation-'))
  try {
    const prepared = MUTATIONS.map(([file, name, find, replace], i) => {
      const text = readFileSync(join(srcDir, `${file}.ts`), 'utf8')
      const occurrences = text.split(find).length - 1
      assert.equal(occurrences, 1, `mutation "${name}": pattern must occur exactly once in ${file}.ts, found ${occurrences}`)
      const dir = join(root, `m${i}`)
      cpSync(srcDir, dir, { recursive: true })
      writeFileSync(join(dir, `${file}.ts`), text.replace(find, () => replace))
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
