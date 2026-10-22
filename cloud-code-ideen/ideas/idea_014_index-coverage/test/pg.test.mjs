// PostgreSQL 16 as the oracle (a throwaway local cluster, no connection to anything real).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { analyzeMod, coverageMod, migrationsMod, realPanel, sqliteMod, ts } from './load.mjs'
import { planKind, planSort, pgSkip, startTempPostgres } from './pg.mjs'

const panel = realPanel()
const skip = pgSkip || (!panel && 'Panel sources not found')
let pg = null
before(async () => { if (!skip) { pg = await startTempPostgres(); pg.createDb('panel') } })
after(() => pg?.stop())

const CATALOG = `SELECT t.relname, i.relname, ix.indisunique, ix.indisprimary, (ix.indpred IS NOT NULL),
  array_to_string(ARRAY(SELECT a.attname FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum ORDER BY k.ord), ',')
FROM pg_index ix JOIN pg_class t ON t.oid = ix.indrelid JOIN pg_class i ON i.oid = ix.indexrelid JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public' ORDER BY 1, 2`

test('the 44 real migrations apply to PostgreSQL 16 from an empty database, in folder order', { skip }, () => {
  for (const m of panel.migrations.slice().sort((a, b) => a.name.localeCompare(b.name))) {
    const r = pg.tryRun(m.sql, { db: 'panel' })
    assert.ok(r.ok, `${m.name}: ${r.stderr}`)
  }
  assert.equal(panel.migrations.length, 44)
  assert.match(pg.version(), /^16\./)
})

test('oracle: the replayed migrations give exactly the indexes PostgreSQL has (name, table, columns, unique, primary, partial)', { skip }, () => {
  const fromPg = pg.run(CATALOG, { db: 'panel' }).trim().split('\n').map((l) => l.split('|')).map(([table, name, unique, primary, partial, cols]) => `${table}|${name}|${cols}|${unique === 't'}|${primary === 't'}|${partial === 't'}`).sort()
  const tables = migrationsMod.replayMigrations(panel.migrations)
  const replayed = []
  for (const t of tables.values()) for (const i of t.indexes.values()) replayed.push(`${t.name}|${i.name}|${i.columns.join(',')}|${i.unique}|${i.primary}|${i.partial}`)
  assert.deepEqual(replayed.sort(), fromPg)
  assert.equal(fromPg.length, 104)
})

test('oracle: the 33 foreign keys the schema declares are the foreign keys PostgreSQL has, with their delete behaviour', { skip }, () => {
  const a = analyzeMod.analyze({ ts, ...panel })
  const rows = pg.run(`SELECT c.conrelid::regclass::text, array_to_string(ARRAY(SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum ORDER BY k.ord), ','), c.confrelid::regclass::text, c.confdeltype FROM pg_constraint c WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace ORDER BY 1, 2`, { db: 'panel' }).trim().split('\n').map((l) => l.split('|'))
  const DELETE = { a: 'NoAction', c: 'Cascade', n: 'SetNull', r: 'Restrict', d: 'SetDefault' }
  const unquote = (s) => s.replace(/"/g, '')
  const fromPg = rows.map(([t, cols, ref, d]) => `${unquote(t)}|${cols}|${unquote(ref)}|${DELETE[d]}`).sort()
  const table = (model) => a.schema.models[model].table
  const mine = a.foreignKeys.map((fk) => `${table(fk.model)}|${fk.columns.join(',')}|${table(fk.references)}|${fk.onDelete ?? 'NoAction'}`).sort()
  assert.equal(fromPg.length, 33)
  assert.deepEqual(mine, fromPg)
})

test('oracle: "has a leading index" for every real foreign key equals what the PostgreSQL planner does when it is forbidden a sequential scan', { skip }, () => {
  const a = analyzeMod.analyze({ ts, ...panel })
  const indexColumns = new Map(pg.run(CATALOG, { db: 'panel' }).trim().split('\n').map((l) => l.split('|')).map(([, name, , , , cols]) => [name, cols.split(',')]))
  const stmts = a.foreignKeys.map((fk) => `EXPLAIN (GENERIC_PLAN, FORMAT JSON) SELECT * FROM "${a.schema.models[fk.model].table}" WHERE ${fk.columns.map((c, i) => `"${c}" = $${i + 1}`).join(' AND ')}`)
  const plans = pg.batch(['SET enable_seqscan = off', ...stmts], { db: 'panel' }).slice(1)
  a.foreignKeys.forEach((fk, i) => {
    const kind = planKind(plans[i], indexColumns)
    assert.equal(kind === 'indexed', fk.indexed, `${fk.model}.${fk.columns}: ${kind}`)
  })
})

const KIND = { point: 'indexed', indexed: 'indexed', 'range-only': 'range-only', scan: 'scan', unfiltered: 'scan' }
const dollars = (sql) => { let n = 0; return sql.replace(/\?/g, () => `$${++n}`) }
const indexColumnsOf = () => new Map(pg.run(CATALOG, { db: 'panel' }).trim().split('\n').map((l) => l.split('|')).map(([, name, , , , cols]) => [name, cols.split(',')]))

test('oracle: for every readable OR-branch of the real queries the verdict equals what PostgreSQL does with a sequential scan forbidden', { skip }, () => {
  const a = analyzeMod.analyze({ ts, ...panel })
  const indexColumns = indexColumnsOf()
  const cases = []
  for (const l of a.located) l.query.branches.forEach((b, i) => {
    const sql = sqliteMod.sqlForBranch(a.schema.models[l.query.model].table, b, [])
    if (sql) cases.push({ l, i, sql: dollars(sql) })
  })
  const plans = pg.batch(['SET enable_seqscan = off', ...cases.map((c) => `EXPLAIN (GENERIC_PLAN, FORMAT JSON) ${c.sql}`)], { db: 'panel' }).slice(1)
  const disagreements = []
  const seen = { indexed: 0, 'range-only': 0, scan: 0 }
  cases.forEach((c, k) => {
    const mine = KIND[c.l.result.branches[c.i].verdict]
    const theirs = planKind(plans[k], indexColumns)
    seen[theirs]++
    if (mine !== theirs) disagreements.push(`${c.l.query.file}:${c.l.query.line} ${c.l.query.model}: mine ${mine}, postgres ${theirs}: ${c.sql}`)
  })
  assert.deepEqual(disagreements, [])
  assert.ok(cases.length >= 180, `${cases.length} branches compared`)
  assert.ok(seen.indexed > 100 && seen.scan > 20 && seen['range-only'] >= 1, JSON.stringify(seen))
})

test('known divergence, pinned: PostgreSQL uses a partial index when the query implies its predicate; the analysis ignores partial indexes (conservative)', { skip }, () => {
  pg.createDb('partial')
  const out = pg.batch([
    'CREATE TABLE s (p text, left_at timestamp)',
    "INSERT INTO s SELECT (g % 500)::text, CASE WHEN g % 50 = 0 THEN NULL ELSE now() END FROM generate_series(1, 20000) g",
    'CREATE INDEX s_open ON s (p) WHERE left_at IS NULL',
    'ANALYZE s',
    'SET enable_seqscan = off',
    'EXPLAIN (GENERIC_PLAN, FORMAT JSON) SELECT * FROM s WHERE p = $1 AND left_at IS NULL',
    'EXPLAIN (GENERIC_PLAN, FORMAT JSON) SELECT * FROM s WHERE p = $1',
  ], { db: 'partial' })
  const columns = new Map([['s_open', ['p']]])
  assert.equal(planKind(out[5], columns), 'indexed', 'the query implies left_at IS NULL, so the partial index serves it')
  assert.equal(planKind(out[6], columns), 'scan', 'without the implied predicate it cannot be used')
  const mine = coverageMod.evaluateBranch({ eq: ['p', 'left_at'], range: [], text: [], relation: [], partial: false }, [], [{ columns: ['p'], unique: false, partial: true }])
  assert.equal(mine.verdict, 'scan', 'the analysis does not model predicate implication: a possible false positive for I1, never a missed scan')
})

test('property: on random index sets and random query shapes the verdict equals PostgreSQL (1500 cases)', { skip }, () => {
  let seed = 20261022
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const cols = ['a', 'b', 'c', 'd', 'e']
  pg.createDb('random')
  const seenKinds = new Set()
  let compared = 0
  let single = 0
  let costDependent = 0
  for (let round = 0; round < 60; round++) {
    const indexes = []
    for (let i = Math.floor(rand() * 4); i >= 0; i--) {
      const n = 1 + Math.floor(rand() * 3)
      const columns = []
      while (columns.length < n) { const c = pick(cols); if (!columns.includes(c)) columns.push(c) }
      indexes.push({ columns, unique: false, partial: rand() < 0.15 }) // no UNIQUE: the generated rows repeat on purpose
    }
    const ddl = (table, i, n) => `CREATE INDEX ${table}_${n} ON ${table} (${i.columns.join(', ')})${i.partial ? " WHERE e = 'zz'" : ''}`
    const queries = []
    for (let k = 0; k < 25; k++) {
      const branch = { eq: [], range: [], text: [], relation: [], partial: false }
      for (const c of cols) { const r = rand(); if (r < 0.3) branch.eq.push(c); else if (r < 0.4) branch.range.push(c); else if (r < 0.46) branch.text.push(c) }
      const mine = coverageMod.evaluateBranch(branch, [], indexes)
      queries.push({ branch, mine, sql: dollars(sqliteMod.sqlForBranch('t', branch, [])), at: mine.index ? indexes.indexOf(mine.index) : -1 })
    }
    // With rows and statistics, so that a whole-index read through a second-column condition is not as cheap as a lookup.
    const data = `INSERT INTO t SELECT ${cols.map((c, k) => `(g * ${k + 3} % 400)::text`).join(', ')} FROM generate_series(1, 20000) g`
    const chosen = [...new Set(queries.filter((q) => q.at >= 0).map((q) => q.at))]
    const setup = ['DROP TABLE IF EXISTS t', ...chosen.map((n) => `DROP TABLE IF EXISTS t_only_${n}`), `CREATE TABLE t (${cols.map((c) => `${c} text`).join(', ')})`, data,
      ...indexes.map((i, n) => ddl('t', i, n)), 'ANALYZE t',
      // one table per chosen index that has only that index: "can this index serve the filter" without the planner's cost preferences
      ...chosen.flatMap((n) => [`CREATE TABLE t_only_${n} AS SELECT * FROM t`, ddl(`t_only_${n}`, indexes[n], n), `ANALYZE t_only_${n}`])]
    const indexColumns = new Map([...indexes.map((i, n) => [`t_${n}`, i.columns]), ...chosen.map((n) => [`t_only_${n}_${n}`, indexes[n].columns])])
    const explain = (sql, table) => `EXPLAIN (GENERIC_PLAN, FORMAT JSON) ${sql.replace('FROM "t"', `FROM "${table}"`)}`
    const statements = [...setup, 'SET enable_seqscan = off']
    const base = statements.length
    for (const q of queries) statements.push(explain(q.sql, 't'))
    for (const q of queries) if (q.at >= 0 && !indexes[q.at].partial) statements.push(explain(q.sql, `t_only_${q.at}`))
    const out = pg.batch(statements, { db: 'random' })
    let onlyAt = base + queries.length
    queries.forEach((q, k) => {
      const all = planKind(out[base + k], indexColumns)
      seenKinds.add(all)
      const mine = KIND[q.mine.verdict]
      const label = `${JSON.stringify(indexes)} ${q.sql} -> mine ${q.mine.verdict}`
      if (mine === 'scan') assert.equal(all, 'scan', `${label}: PostgreSQL found an index that serves it`)
      else {
        const only = planKind(out[onlyAt++], indexColumns)
        single++
        assert.equal(only, mine, `${label}: the index the analysis chose does not serve the filter alone`)
        // with every index present the planner may prefer a cheaper path; for an equality prefix it must still pick one
        if (mine === 'indexed') assert.equal(all, 'indexed', `${label}: PostgreSQL did not use an equality prefix`)
        else if (all !== mine) costDependent++
      }
      compared++
    })
  }
  assert.equal(compared, 1500)
  assert.ok(single > 600, `${single} claims checked against a table that has only the chosen index`)
  assert.ok(costDependent > 0, 'range-only is cost dependent: with all indexes present the planner sometimes prefers another path')
  assert.deepEqual([...seenKinds].sort(), ['indexed', 'range-only', 'scan'])
})

test('property: a "covered" order needs no sort and a "partial" order an incremental sort in PostgreSQL, on a table with only the chosen index', { skip }, () => {
  let seed = 424242
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const cols = ['a', 'b', 'c', 'd', 'e']
  pg.createDb('sorts')
  const counts = { covered: 0, partial: 0 }
  for (let round = 0; round < 50; round++) {
    const indexes = []
    for (let i = Math.floor(rand() * 4); i >= 0; i--) {
      const n = 1 + Math.floor(rand() * 3)
      const columns = []
      while (columns.length < n) { const c = pick(cols); if (!columns.includes(c)) columns.push(c) }
      indexes.push({ columns, unique: false, partial: false })
    }
    const cases = []
    for (let k = 0; k < 40; k++) {
      const branch = { eq: [], range: [], text: [], relation: [], partial: false }
      for (const c of cols) { const r = rand(); if (r < 0.3) branch.eq.push(c); else if (r < 0.4) branch.range.push(c) }
      const orderBy = [pick(cols), ...(rand() < 0.5 ? [pick(cols)] : [])].filter((c, i, all) => all.indexOf(c) === i)
      const mine = coverageMod.evaluateBranch(branch, orderBy, indexes)
      if (mine.index && (mine.sort === 'covered' || mine.sort === 'partial')) cases.push({ mine, sql: dollars(sqliteMod.sqlForBranch('t', branch, orderBy)), at: indexes.indexOf(mine.index), orderBy, branch })
    }
    const chosen = [...new Set(cases.map((c) => c.at))]
    const statements = ['DROP TABLE IF EXISTS t', `CREATE TABLE t (${cols.map((c) => `${c} text`).join(', ')})`,
      `INSERT INTO t SELECT ${cols.map((c, k) => `(g * ${k + 3} % 400)::text`).join(', ')} FROM generate_series(1, 20000) g`]
    for (const n of chosen) statements.push(`DROP TABLE IF EXISTS t_only_${n}`, `CREATE TABLE t_only_${n} AS SELECT * FROM t`, `CREATE INDEX t_only_${n}_i ON t_only_${n} (${indexes[n].columns.join(', ')})`, `ANALYZE t_only_${n}`)
    // "Can the index deliver the order" is not "does the planner like it": with a wide range it may prefer a bitmap scan and a sort.
    // Forbidding sequential scans, bitmap scans and (for the covered claim) full sorts leaves only plans that use the index's order.
    const explain = (c) => `EXPLAIN (GENERIC_PLAN, FORMAT JSON) ${c.sql.replace('FROM "t"', `FROM "t_only_${c.at}"`)}`
    const coveredCases = cases.filter((c) => c.mine.sort === 'covered')
    const partialCases = cases.filter((c) => c.mine.sort === 'partial')
    statements.push('SET enable_seqscan = off', 'SET enable_bitmapscan = off', 'SET enable_sort = off')
    const base = statements.length
    for (const c of coveredCases) statements.push(explain(c))
    statements.push('SET enable_sort = on')
    const partialBase = statements.length
    for (const c of partialCases) statements.push(explain(c))
    const out = pg.batch(statements, { db: 'sorts' })
    const results = [...coveredCases.map((c, k) => [c, out[base + k]]), ...partialCases.map((c, k) => [c, out[partialBase + k]])]
    results.forEach(([c, plan]) => {
      const sort = planSort(plan)
      const label = `index ${c.mine.index.columns} filter eq ${c.branch.eq} range ${c.branch.range} order ${c.orderBy}: ${c.sql}`
      if (c.mine.sort === 'covered') assert.equal(sort, 'none', `covered but PostgreSQL sorts (${sort}): ${label}`)
      else assert.equal(sort, 'incremental', `partial but PostgreSQL does ${sort}: ${label}`)
      counts[c.mine.sort]++
    })
  }
  assert.ok(counts.covered > 100 && counts.partial > 30, JSON.stringify(counts))
})
