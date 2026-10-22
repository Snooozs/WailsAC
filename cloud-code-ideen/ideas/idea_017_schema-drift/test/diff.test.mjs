// diffCatalogs on hand-made catalogs: every kind of difference once, what must not be reported, and the order of the output.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { diffMod } from './load.mjs'

const { diffCatalogs } = diffMod
const col = (table, column, type = 'text', notNull = true, def = null) => ({ table, column, type, notNull, default: def, identity: '', generated: '' })
const idx = (table, name, def = `CREATE INDEX ${name} ON public.${table} USING btree (a)`, extra = {}) => ({ table, name, unique: false, primary: false, def, ...extra })
const con = (table, name, type, def) => ({ table, name, type, def })
const cat = (parts = {}) => ({ enums: [], columns: [], constraints: [], indexes: [], ...parts })
const kinds = (a, b) => diffCatalogs(a, b).map((d) => `${d.severity}:${d.kind}:${d.table ?? ''}:${d.object ?? ''}`)

const base = () => cat({
  enums: [{ name: 'E', values: ['A', 'B'] }],
  columns: [col('t', 'id'), col('t', 'a', 'integer', true, '0'), col('u', 'id')],
  constraints: [con('t', 't_pkey', 'p', 'PRIMARY KEY (id)'), con('u', 'u_pkey', 'p', 'PRIMARY KEY (id)'), con('t', 't_u_fkey', 'f', 'FOREIGN KEY ("a") REFERENCES u(id) ON UPDATE CASCADE ON DELETE RESTRICT')],
  indexes: [idx('t', 't_pkey', 'CREATE UNIQUE INDEX t_pkey ON public.t USING btree (id)', { primary: true, unique: true }), idx('t', 't_a_idx')],
})

test('identical catalogs have no differences', () => {
  assert.deepEqual(diffCatalogs(base(), base()), [])
  assert.deepEqual(diffCatalogs(cat(), cat()), [])
})

test('enums: missing, extra, a missing and an extra value, order only', () => {
  const sch = base()
  sch.enums = [{ name: 'E', values: ['A', 'B', 'C'] }, { name: 'New', values: ['X'] }]
  assert.deepEqual(kinds(base(), sch), ['error:enum_missing::New', 'error:enum_value_missing::E'])
  assert.deepEqual(kinds(sch, base()), ['warn:enum_extra::New', 'warn:enum_value_extra::E'])
  const reordered = base(); reordered.enums = [{ name: 'E', values: ['B', 'A'] }]
  assert.deepEqual(kinds(base(), reordered), ['info:enum_order::E'])
  const both = base(); both.enums = [{ name: 'E', values: ['A', 'C'] }]
  assert.deepEqual(kinds(base(), both), ['error:enum_value_missing::E', 'warn:enum_value_extra::E'])
  const [d] = diffCatalogs(base(), sch).filter((x) => x.kind === 'enum_value_missing')
  assert.match(d.message, /schema\.prisma has `C`, the database does not/)
})

test('tables and columns: missing and extra, type, nullability, default; the other side of a missing table is not repeated', () => {
  const sch = base()
  sch.columns = [col('t', 'id'), col('t', 'a', 'bigint', false, '1'), col('t', 'b'), col('v', 'id')]
  const out = kinds(base(), sch)
  assert.deepEqual(out, ['error:column_nullability:t:a', 'error:column_type:t:a', 'error:table_extra:u:', 'error:table_missing:v:', 'error:column_missing:t:b', 'warn:column_default:t:a'].sort((x, y) => out.indexOf(x) - out.indexOf(y)))
  assert.ok(out.includes('error:column_missing:t:b') && out.includes('error:table_missing:v:') && out.includes('error:table_extra:u:'))
  assert.ok(!out.some((k) => k.includes(':v:id')), 'the columns of a missing table are not listed one by one')
  assert.ok(!out.some((k) => k.includes(':u:id')), 'nor those of an extra table')
  const gone = base(); gone.columns = [col('t', 'id'), col('u', 'id')]
  assert.deepEqual(kinds(base(), gone), ['error:column_extra:t:a'])
  const [a] = diffCatalogs(base(), sch).filter((x) => x.kind === 'column_type')
  assert.deepEqual([a.migrations, a.schema], ['integer', 'bigint'])
  const [n] = diffCatalogs(base(), sch).filter((x) => x.kind === 'column_nullability')
  assert.deepEqual([n.migrations, n.schema], ['NOT NULL', 'NULL'])
  const [d] = diffCatalogs(base(), sch).filter((x) => x.kind === 'column_default')
  assert.deepEqual([d.migrations, d.schema], ['0', '1'])
  const noDefault = base(); noDefault.columns[1] = col('t', 'a', 'integer', true, null)
  const [e] = diffCatalogs(base(), noDefault)
  assert.deepEqual([e.kind, e.migrations, e.schema], ['column_default', '0', '(none)'])
})

test('a scalar-list column that differs only in nullability is a warning, anything else an error', () => {
  const mig = cat({ columns: [col('t', 'tags', 'text[]', true, 'ARRAY[]::text[]'), col('t', 'x', 'text', true)] })
  const sch = cat({ columns: [col('t', 'tags', 'text[]', false, 'ARRAY[]::text[]'), col('t', 'x', 'text', false)] })
  assert.deepEqual(kinds(mig, sch), ['error:column_nullability:t:x', 'warn:column_nullability:t:tags'])
  assert.match(diffCatalogs(mig, sch).find((d) => d.object === 'tags').message, /scalar list/)
  assert.doesNotMatch(diffCatalogs(mig, sch).find((d) => d.object === 'x').message, /scalar list/)
})

test('primary and foreign keys: missing, extra, different, renamed', () => {
  const sch = base()
  sch.constraints = [con('t', 't_pkey', 'p', 'PRIMARY KEY (id, a)'), con('u', 'u_pkey', 'p', 'PRIMARY KEY (id)'), con('t', 't_u_fkey', 'f', 'FOREIGN KEY ("a") REFERENCES u(id) ON UPDATE CASCADE ON DELETE CASCADE'), con('t', 't_x_fkey', 'f', 'FOREIGN KEY ("b") REFERENCES u(id)')]
  assert.deepEqual(kinds(base(), sch), ['error:primary_key_differs:t:t_pkey', 'warn:foreign_key_differs:t:t_u_fkey', 'warn:foreign_key_missing:t:t_x_fkey'])
  assert.deepEqual(kinds(sch, base()), ['error:primary_key_differs:t:t_pkey', 'warn:foreign_key_differs:t:t_u_fkey', 'warn:foreign_key_extra:t:t_x_fkey'])
  const noPk = base(); noPk.constraints = noPk.constraints.filter((c) => c.name !== 'u_pkey')
  assert.deepEqual(kinds(base(), noPk), ['error:primary_key_extra:u:u_pkey'])
  assert.deepEqual(kinds(noPk, base()), ['error:primary_key_missing:u:u_pkey'])
  const renamed = base(); renamed.constraints[2] = con('t', 'fk_other_name', 'f', renamed.constraints[2].def)
  assert.deepEqual(kinds(base(), renamed), ['info:foreign_key_renamed:t:fk_other_name'])
  const pkRenamed = base(); pkRenamed.constraints[0] = con('t', 'custom_pk', 'p', 'PRIMARY KEY (id)')
  assert.deepEqual(kinds(base(), pkRenamed), ['info:primary_key_renamed:t:custom_pk'])
  const [m] = diffCatalogs(base(), renamed)
  assert.deepEqual([m.migrations, m.schema], ['t_u_fkey', 'fk_other_name'])
  // a constraint of another table with the same definition is not a rename
  const other = base(); other.constraints = other.constraints.filter((c) => c.name !== 't_u_fkey'); other.constraints.push(con('u', 'u_x_fkey', 'f', base().constraints[2].def))
  assert.deepEqual(kinds(base(), other), ['warn:foreign_key_extra:t:t_u_fkey', 'warn:foreign_key_missing:u:u_x_fkey'])
  // two renamed constraints with the same definition are paired one to one
  const twinA = cat({ columns: [col('t', 'a')], constraints: [con('t', 'old1', 'f', 'D'), con('t', 'old2', 'f', 'D')] })
  const twinB = cat({ columns: [col('t', 'a')], constraints: [con('t', 'new1', 'f', 'D'), con('t', 'new2', 'f', 'D')] })
  assert.deepEqual(kinds(twinA, twinB), ['info:foreign_key_renamed:t:new1', 'info:foreign_key_renamed:t:new2'].sort())
  const threeVsTwo = cat({ columns: [col('t', 'a')], constraints: [con('t', 'old1', 'f', 'D'), con('t', 'old2', 'f', 'D'), con('t', 'old3', 'f', 'D')] })
  assert.equal(diffCatalogs(threeVsTwo, twinB).filter((d) => d.kind === 'foreign_key_extra').length, 1, 'the third one has no partner')
})

test('checks and other constraints are information: Prisma has no way to write them', () => {
  const mig = base()
  mig.constraints.push(con('t', 't_a_check', 'c', 'CHECK ((a >= 0))'), con('t', 't_x_excl', 'x', 'EXCLUDE USING gist (a WITH =)'))
  assert.deepEqual(kinds(mig, base()), ['info:constraint_not_expressible:t:t_a_check', 'info:constraint_not_expressible:t:t_x_excl'])
  assert.deepEqual(kinds(base(), mig), [], 'a CHECK that only schema.prisma side has cannot occur; nothing is reported')
})

test('indexes: missing, extra, different, renamed, partial; the primary key index is left to its constraint', () => {
  const sch = base()
  sch.indexes = [base().indexes[0], idx('t', 't_a_idx', 'CREATE INDEX t_a_idx ON public.t USING btree (a, b)'), idx('t', 't_b_idx')]
  assert.deepEqual(kinds(base(), sch), ['warn:index_differs:t:t_a_idx', 'warn:index_missing:t:t_b_idx'])
  assert.deepEqual(kinds(sch, base()), ['warn:index_differs:t:t_a_idx', 'warn:index_extra:t:t_b_idx'])
  const renamed = base(); renamed.indexes = [base().indexes[0], idx('t', 'other_name', 'CREATE INDEX other_name ON public.t USING btree (a)')]
  assert.deepEqual(kinds(base(), renamed), ['info:index_renamed:t:other_name'])
  const uniq = (name) => idx('t', name, `CREATE UNIQUE INDEX ${name} ON public.t USING btree (a)`, { unique: true })
  const u1 = cat({ indexes: [uniq('x_key')] })
  const u2 = cat({ indexes: [uniq('y_key')] })
  assert.deepEqual(kinds(u1, u2), ['info:index_renamed:t:y_key'])
  assert.deepEqual(kinds(cat({ indexes: [uniq('x_key')] }), cat({ indexes: [idx('t', 'y_idx')] })), ['warn:index_missing:t:y_idx', 'warn:index_extra:t:x_key'].sort((a, b) => a.localeCompare(b)).sort(), 'unique and plain are not the same index')
  const partial = base(); partial.indexes.push(idx('t', 'one_open', 'CREATE UNIQUE INDEX one_open ON public.t USING btree (a) WHERE (a > 0)', { unique: true }))
  assert.deepEqual(kinds(partial, base()), ['info:index_not_expressible:t:one_open'])
  assert.match(diffCatalogs(partial, base())[0].message, /partial index `one_open`/)
  assert.deepEqual(kinds(base(), partial), ['warn:index_missing:t:one_open'], 'on the schema side a partial index is simply missing in the database')
  const noPkIndex = base(); noPkIndex.indexes = [base().indexes[1]]
  assert.deepEqual(kinds(base(), noPkIndex), [], 'the primary key index is not compared as an index')
  const names = cat({ indexes: [idx('a', 'same'), idx('b', 'same')] })
  assert.deepEqual(kinds(names, cat({ indexes: [idx('a', 'same')] })), ['warn:index_extra:b:same'], 'the same index name on two tables stays apart')
})

test('output order: errors first, then warnings, then information; within a level by table, kind, object', () => {
  const sch = base()
  sch.enums = [{ name: 'E', values: ['B', 'A', 'Z'] }]
  sch.columns = [col('t', 'id'), col('t', 'a', 'bigint', true, '0'), col('u', 'id'), col('t', 'zz'), col('t', 'aa')]
  sch.indexes = [base().indexes[0], idx('t', 't_a_idx'), idx('t', 'new_idx')]
  const out = diffCatalogs(base(), sch)
  assert.deepEqual(out.map((d) => d.severity), [...out.map((d) => d.severity)].sort((a, b) => ({ error: 0, warn: 1, info: 2 })[a] - ({ error: 0, warn: 1, info: 2 })[b]))
  assert.deepEqual(out.filter((d) => d.kind === 'column_missing').map((d) => d.object), ['aa', 'zz'])
  for (const d of out) assert.ok(d.message.length > 20 && d.kind)
})

test('constraints are keyed by table and name: the same name on two tables is two constraints', () => {
  const two = (defA) => cat({ columns: [col('a', 'id'), col('b', 'id')], constraints: [con('a', 'dup_fkey', 'f', defA), con('b', 'dup_fkey', 'f', 'SAME')] })
  assert.deepEqual(kinds(two('D1'), two('D2')), ['warn:foreign_key_differs:a:dup_fkey'])
  assert.deepEqual(kinds(two('D1'), two('D1')), [])
})

test('a constraint is a rename only with the same table and the same definition', () => {
  const mig = cat({ columns: [col('t', 'a')], constraints: [con('t', 'old_fkey', 'f', 'D1')] })
  const sch = cat({ columns: [col('t', 'a')], constraints: [con('t', 'new_fkey', 'f', 'D2')] })
  assert.deepEqual(kinds(mig, sch), ['warn:foreign_key_extra:t:old_fkey', 'warn:foreign_key_missing:t:new_fkey'])
})

test('the constraints of a table that one side does not have are not listed one by one', () => {
  const withTable = cat({ columns: [col('t', 'id')], constraints: [con('t', 't_pkey', 'p', 'PRIMARY KEY (id)')] })
  assert.deepEqual(kinds(cat(), withTable), ['error:table_missing:t:'])
  assert.deepEqual(kinds(withTable, cat()), ['error:table_extra:t:'])
})

test('constraint triggers, checks and exclusion constraints are information, each with its own word', () => {
  const mig = cat({ columns: [col('t', 'a')], constraints: [con('t', 'chk', 'c', 'CHECK ((a > 0))'), con('t', 'ex', 'x', 'EXCLUDE USING gist (a WITH =)'), con('t', 'trg', 't', 'CONSTRAINT TRIGGER x')] })
  const out = diffCatalogs(mig, cat({ columns: [col('t', 'a')] }))
  assert.deepEqual(out.map((d) => [d.kind, d.severity, d.object]), [['constraint_not_expressible', 'info', 'chk'], ['constraint_not_expressible', 'info', 'ex'], ['constraint_not_expressible', 'info', 'trg']])
  assert.deepEqual(out.map((d) => d.message.split(' ')[0]), ['CHECK', 'constraint', 'constraint'])
})

test('an index is a rename only on the same table, and a partner is used once', () => {
  const sameText = (table, name) => ({ table, name, unique: false, primary: false, def: `CREATE INDEX ${name} ON public.t USING btree (a)` })
  assert.deepEqual(kinds(cat({ indexes: [sameText('a', 'one_idx')] }), cat({ indexes: [sameText('b', 'two_idx')] })), ['warn:index_extra:a:one_idx', 'warn:index_missing:b:two_idx'], 'definitions that read alike on two tables are two indexes')
  const mig = cat({ indexes: [idx('t', 'old_idx', 'CREATE INDEX old_idx ON public.t USING btree (a)')] })
  const sch = cat({ indexes: [idx('t', 'new1_idx', 'CREATE INDEX new1_idx ON public.t USING btree (a)'), idx('t', 'new2_idx', 'CREATE INDEX new2_idx ON public.t USING btree (a)')] })
  assert.deepEqual(kinds(mig, sch), ['warn:index_missing:t:new2_idx', 'info:index_renamed:t:new1_idx'])
})

test('within one severity and kind, differences are ordered by table before object', () => {
  const mig = cat({ columns: [col('a', 'id'), col('b', 'id')] })
  const sch = cat({ columns: [col('a', 'id'), col('a', 'z'), col('b', 'id'), col('b', 'a')] })
  assert.deepEqual(diffCatalogs(mig, sch).map((d) => `${d.table}.${d.object}`), ['a.z', 'b.a'])
  assert.deepEqual(diffCatalogs(sch, mig).map((d) => `${d.table}.${d.object}`), ['a.z', 'b.a'].map((x) => x), 'the same order from the other side')
})

