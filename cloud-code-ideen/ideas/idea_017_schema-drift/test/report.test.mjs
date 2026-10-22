import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reportMod } from './load.mjs'

const { statsOf, driftKey, baselineOf, againstBaseline, formatText, formatMarkdown, formatJson } = reportMod
const d = (kind, severity, table, object, extra = {}) => ({ kind, severity, table, object, message: `${kind} ${table ?? ''}.${object ?? ''} message text`, ...extra })
const catalog = {
  enums: [{ name: 'E', values: ['A'] }, { name: 'F', values: ['B'] }],
  columns: [{ table: 't', column: 'a' }, { table: 't', column: 'b' }, { table: 'u', column: 'a' }],
  constraints: [{ type: 'f' }, { type: 'p' }, { type: 'f' }, { type: 'c' }],
  indexes: [{ primary: true }, { primary: false }, { primary: false }],
}

test('statistics: tables, columns, indexes without the primary key ones, foreign keys only, enums', () => {
  assert.deepEqual(statsOf(catalog, 44), { migrations: 44, tables: 2, columns: 3, indexes: 2, foreignKeys: 2, enums: 2 })
  assert.deepEqual(statsOf({ enums: [], columns: [], constraints: [], indexes: [] }, 0), { migrations: 0, tables: 0, columns: 0, indexes: 0, foreignKeys: 0, enums: 0 })
})

test('keys and baselines: table and object may be absent, the baseline records severity, and only unknown keys are new', () => {
  assert.equal(driftKey(d('enum_missing', 'error', undefined, 'E')), 'enum_missing::E')
  assert.equal(driftKey(d('table_missing', 'error', 't', undefined)), 'table_missing:t:')
  assert.equal(driftKey(d('column_type', 'error', 't', 'a')), 'column_type:t:a')
  const list = [d('column_type', 'error', 't', 'a'), d('enum_order', 'info', undefined, 'E'), d('table_extra', 'error', 'x', undefined)]
  assert.deepEqual(baselineOf(list), { entries: [{ kind: 'column_type', table: 't', object: 'a', severity: 'error' }, { kind: 'enum_order', table: '', object: 'E', severity: 'info' }, { kind: 'table_extra', table: 'x', object: '', severity: 'error' }] })
  const base = baselineOf([list[0], list[1], d('index_extra', 'warn', 'gone', 'i')])
  const c = againstBaseline([...list.slice(0, 2), d('column_type', 'error', 't', 'b')], base)
  assert.deepEqual(c.fresh.map(driftKey), ['column_type:t:b'])
  assert.deepEqual(c.known.map(driftKey), ['column_type:t:a', 'enum_order::E'])
  assert.deepEqual(c.resolved, [{ kind: 'index_extra', table: 'gone', object: 'i', severity: 'warn' }])
  assert.deepEqual(againstBaseline([], { entries: [] }), { fresh: [], known: [], resolved: [] })
  const same = againstBaseline(list, baselineOf(list))
  assert.deepEqual([same.fresh.length, same.known.length, same.resolved.length], [0, 3, 0])
})

test('text: one line per difference, NEW marks what the baseline does not know, the summary counts by severity', () => {
  const stats = { migrations: 3, tables: 2, columns: 5, indexes: 4, foreignKeys: 1, enums: 1 }
  const list = [d('column_type', 'error', 't', 'a'), d('index_extra', 'warn', 't', 'i'), d('enum_order', 'info', undefined, 'E')]
  const plain = formatText(list, stats)
  assert.deepEqual(plain.split('\n').slice(0, 3).map((l) => l.replace(/ +/g, ' ').trim()), ['ERROR column_type column_type t.a message text', 'WARN index_extra index_extra t.i message text', 'INFO enum_order enum_order .E message text'])
  assert.match(plain, /2 tables, 5 columns, 4 indexes, 1 foreign keys, 1 enums compared after 3 migrations; 3 differences \(1 error, 1 warn, 1 info\)$/)
  assert.doesNotMatch(plain, /new,/)
  const comparison = againstBaseline(list, baselineOf([list[1], d('x', 'error', 'gone', 'y')]))
  const marked = formatText(list, stats, comparison).split('\n')
  assert.match(marked[0], /^NEW ERROR /)
  assert.match(marked[1], /^ {4}WARN /, 'a known difference is indented to keep the columns aligned')
  assert.doesNotMatch(marked[1], /^NEW /)
  assert.match(marked[2], /^NEW /)
  assert.match(marked.at(-1), /^2 new, 1 known, 1 resolved since the baseline: x gone\.y$/)
  assert.match(formatText(list, stats, againstBaseline(list, baselineOf(list))).split('\n').at(-1), /^0 new, 3 known$/)
  assert.equal(formatText([], stats).split('\n').length, 2, 'no differences: an empty line and the summary')
})

test('markdown: table with escaped cells, a bulleted list of messages, and a clear sentence when nothing differs', () => {
  const stats = { migrations: 3, tables: 2, columns: 5, indexes: 4, foreignKeys: 1, enums: 1 }
  const md = formatMarkdown([d('column_type', 'error', 't', 'a', { migrations: 'a|b', schema: 'x\ny' }), d('index_extra', 'warn', 't', 'i')], stats, { title: 'My title', note: 'A note.' })
  const lines = md.split('\n')
  assert.deepEqual(lines.slice(0, 5), ['# My title', '', 'A note.', '', 'Compared after 3 migrations: 2 tables, 5 columns, 4 indexes, 1 foreign keys, 1 enums.'])
  assert.ok(md.includes('**2 differences** (1 error, 1 warn, 0 info).'))
  assert.ok(md.includes('| error | column_type | t.a | `a\\|b` | `x y` |'), 'a pipe is escaped and a newline flattened')
  assert.ok(md.includes('| warn | index_extra | t.i | — | — |'))
  assert.ok(md.includes('* column_type t.a message text'))
  assert.match(formatMarkdown([], stats), /^# Schema drift\n\nCompared after 3 migrations.*\n\nNo differences\.$/)
  assert.ok(!formatMarkdown([], stats, { note: 'N' }).includes('undefined'))
  assert.ok(formatMarkdown([d('enum_order', 'info', undefined, 'E')], stats).includes('| info | enum_order | E |'), 'a missing table leaves just the object')
})

test('json: stats and drift as given', () => {
  const stats = { migrations: 1, tables: 1, columns: 1, indexes: 0, foreignKeys: 0, enums: 0 }
  const list = [d('column_type', 'error', 't', 'a')]
  assert.deepEqual(JSON.parse(formatJson(list, stats)), { stats, drift: list })
  assert.ok(formatJson(list, stats).includes('\n  "stats"'), 'indented')
})

test('text: the columns have fixed widths and the summary counts every severity on its own', () => {
  const stats = { migrations: 3, tables: 2, columns: 5, indexes: 4, foreignKeys: 1, enums: 1 }
  const list = [d('column_type', 'error', 't', 'a'), d('index_extra', 'warn', 't', 'i'), d('index_extra', 'warn', 't', 'j'), d('enum_order', 'info', undefined, 'E'), d('enum_order', 'info', undefined, 'F'), d('enum_order', 'info', undefined, 'G')]
  const lines = formatText(list, stats).split('\n')
  assert.equal(lines[3], `    INFO  enum_order${' '.repeat(16)} enum_order .E message text`)
  assert.ok(lines.at(-1).endsWith('6 differences (1 error, 2 warn, 3 info)'))
  assert.ok(formatMarkdown(list, stats).includes('**6 differences** (1 error, 2 warn, 3 info).'))
})

