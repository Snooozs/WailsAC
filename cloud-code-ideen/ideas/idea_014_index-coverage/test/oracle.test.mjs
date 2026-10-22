// Differential tests against an independent planner: the same indexes are created in SQLite and EXPLAIN QUERY PLAN
// decides whether a query shape searches an index. PostgreSQL's planner is not SQLite's; the btree prefix rule is shared.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzeMod, coverageMod, queriesMod, realPanel, schemaMod, sqliteMod, ts } from './load.mjs'

const panel = realPanel()
const skip = !panel && 'Panel sources not found'
const KIND = { point: 'indexed', indexed: 'indexed', 'range-only': 'range-only', scan: 'scan', unfiltered: 'scan' }

test('property: on random index sets and random query shapes the verdict equals what SQLite does (1500 cases)', () => {
  let seed = 20261022
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const cols = ['a', 'b', 'c', 'd', 'e']
  const schema = { models: { T: { name: 'T', table: 'T', client: 't', fields: Object.fromEntries(cols.map((c) => [c, { name: c, type: 'String', list: false, optional: false, relation: false, fkFields: [], onDelete: null }])), indexes: [] } }, enums: [] }
  let compared = 0
  let sortChecked = 0
  let sorted = 0
  let partialChecked = 0
  let rightPart = 0
  let partialSkipped = 0
  let pointSorts = 0
  const kinds = new Set()
  for (let round = 0; round < 60; round++) {
    const indexes = []
    for (let i = Math.floor(rand() * 4); i >= 0; i--) {
      const n = 1 + Math.floor(rand() * 3)
      const columns = []
      while (columns.length < n) { const c = pick(cols); if (!columns.includes(c)) columns.push(c) }
      indexes.push({ columns, unique: rand() < 0.3, partial: rand() < 0.15 })
    }
    const db = sqliteMod.buildDatabase(schema, { T: indexes })
    for (let k = 0; k < 25; k++) {
      const branch = { eq: [], range: [], text: [], relation: [], partial: false }
      for (const c of cols) { const r = rand(); if (r < 0.3) branch.eq.push(c); else if (r < 0.4) branch.range.push(c); else if (r < 0.46) branch.text.push(c) }
      const orderBy = rand() < 0.35 ? [pick(cols), ...(rand() < 0.5 ? [pick(cols)] : [])].filter((c, i, all) => all.indexOf(c) === i) : []
      // The kind is compared without ORDER BY: with one, SQLite may prefer walking an ordered index over a range search, a planner choice
      // that says nothing about whether the filter is served.
      const plan = sqliteMod.planOf(db, sqliteMod.sqlForBranch('T', branch, []))
      const mine = coverageMod.evaluateBranch(branch, orderBy, indexes)
      const expected = KIND[mine.verdict]
      kinds.add(`${expected}`)
      assert.equal(plan.kind, expected, `${JSON.stringify(indexes)} ${sqliteMod.sqlForBranch('T', branch, [])} -> mine ${mine.verdict}, sqlite: ${plan.text}`)
      const ordered = orderBy.length ? sqliteMod.planOf(db, sqliteMod.sqlForBranch('T', branch, orderBy)) : null
      // SQLite chooses by its own cost model; to ask "does the index the analysis chose give the order" it is told to use exactly that index
      const forced = mine.index && mine.sort !== 'none' && mine.sort !== 'needed' ? sqliteMod.planOf(db, sqliteMod.sqlForBranch('T', branch, orderBy, sqliteMod.indexName('T', indexes, mine.index))) : null
      if (mine.sort === 'covered') {
        sortChecked++
        assert.equal(ordered.tempSort || ordered.rightPartSort, false, `${JSON.stringify(indexes)} ${sqliteMod.sqlForBranch('T', branch, orderBy)}: mine says the order comes from the index, sqlite sorts: ${ordered.text}`)
        if (mine.verdict === 'point') pointSorts++
        if (forced) assert.equal(forced.tempSort || forced.rightPartSort, false, `forced index: ${forced.text}`)
      }
      if (mine.sort === 'partial') {
        partialChecked++
        assert.equal(forced.tempSort, false, `${JSON.stringify(indexes)} ${sqliteMod.sqlForBranch('T', branch, orderBy)}: mine says the chosen index gives the start of the order, sqlite sorts everything even when forced to use it: ${forced.text}`)
        assert.equal(forced.rightPartSort, true, `${JSON.stringify(indexes)} ${sqliteMod.sqlForBranch('T', branch, orderBy, sqliteMod.indexName('T', indexes, mine.index))} (mine: ${JSON.stringify(mine)}): the rest of the order is sorted within the index order, plan: ${forced.text}`)
      }
      if (ordered?.tempSort) sorted++
      if (ordered?.rightPartSort) rightPart++
      if (indexes.some((i) => i.partial && i.columns.every((c) => branch.eq.includes(c)))) partialSkipped++
      compared++
    }
  }
  assert.equal(compared, 1500)
  assert.ok(sortChecked >= 30, `${sortChecked} covered sorts checked`)
  assert.ok(sorted >= 30, `${sorted} cases in which SQLite really had to sort: the ORDER BY reaches the oracle`)
  assert.ok(partialChecked >= 10, `${partialChecked} partial sorts checked`)
  assert.ok(rightPart >= 10, `${rightPart} cases in which SQLite sorted only the right part of the ORDER BY: the oracle sees those too`)
  assert.ok(pointSorts >= 5, `${pointSorts} point lookups with an ORDER BY: SQLite needs no sort for them either`)
  assert.ok(partialSkipped >= 20, `${partialSkipped} cases in which a partial index could have been (wrongly) used`)
  assert.deepEqual([...kinds].sort(), ['indexed', 'range-only', 'scan'], 'all three outcomes occur')
})

test('every real query shape: the verdict of each readable OR-branch equals SQLite on the migrated indexes', { skip }, () => {
  const a = analyzeMod.analyze({ ts, ...panel })
  const db = sqliteMod.buildDatabase(a.schema, a.dbIndexes)
  let compared = 0
  let coveredSorts = 0
  const seen = { indexed: 0, 'range-only': 0, scan: 0 }
  for (const l of a.located) {
    l.query.branches.forEach((b, i) => {
      const sql = sqliteMod.sqlForBranch(l.query.model, b, [])
      if (!sql) return
      const plan = sqliteMod.planOf(db, sql)
      if (l.result.branches[i].sort === 'covered') {
        const ordered = sqliteMod.planOf(db, sqliteMod.sqlForBranch(l.query.model, b, l.query.orderBy))
        assert.equal(ordered.tempSort || ordered.rightPartSort, false, `${l.query.file}:${l.query.line}: ordered by ${l.query.orderBy}, sqlite sorts: ${ordered.text}`)
        coveredSorts++
      }
      assert.equal(plan.kind, KIND[l.result.branches[i].verdict], `${l.query.file}:${l.query.line} ${l.query.model}: ${sql} -> ${l.result.branches[i].verdict}, sqlite: ${plan.text}`)
      seen[plan.kind]++
      compared++
    })
  }
  assert.ok(compared >= 180, `${compared} branches compared`)
  assert.ok(coveredSorts >= 3, `${coveredSorts} covered sorts checked`)
  assert.ok(seen.indexed > 100 && seen.scan > 20 && seen['range-only'] >= 1, JSON.stringify(seen))
})

test('every real foreign key: "has a leading index" equals SQLite searching the child by that key', { skip }, () => {
  const a = analyzeMod.analyze({ ts, ...panel })
  const db = sqliteMod.buildDatabase(a.schema, a.dbIndexes)
  assert.equal(a.foreignKeys.length, 33)
  for (const fk of a.foreignKeys) {
    const sql = `SELECT * FROM "${fk.model}" WHERE ${fk.columns.map((c) => `"${c}" = ?`).join(' AND ')}`
    const plan = sqliteMod.planOf(db, sql)
    assert.equal(plan.kind === 'indexed', fk.indexed, `${fk.model}.${fk.columns}: ${plan.text}`)
  }
})

test('the oracle is not vacuous: it tells a served filter from an unserved one on the same table', () => {
  const schema = schemaMod.parseSchema('model T {\n  id String @id\n  a String\n  b String\n  @@index([a, b])\n}')
  const db = sqliteMod.buildDatabase(schema, { T: [{ columns: ['id'], unique: true, primary: true }, { columns: ['a', 'b'], unique: false }] })
  assert.equal(sqliteMod.planOf(db, 'SELECT * FROM "T" WHERE "a" = ?').kind, 'indexed')
  assert.equal(sqliteMod.planOf(db, 'SELECT * FROM "T" WHERE "b" = ?').kind, 'scan')
  assert.equal(sqliteMod.planOf(db, 'SELECT * FROM "T" WHERE "a" > ?').kind, 'range-only')
  assert.equal(sqliteMod.sqlForBranch('T', { eq: [], range: [], text: [], relation: ['x'], partial: false }, []), null, 'relation filters have no SQL equivalent')
  assert.equal(queriesMod.OPS.has('findMany'), true)
})
