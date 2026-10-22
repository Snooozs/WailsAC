import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coverageMod } from './load.mjs'

const idx = (columns, unique = false, extra = {}) => ({ columns, unique, ...extra })
const branch = (b) => ({ eq: [], range: [], text: [], relation: [], partial: false, ...b })
const ev = (b, indexes, orderBy = []) => coverageMod.evaluateBranch(branch(b), orderBy, indexes)

test('the prefix rule: an index helps only through its leading columns', () => {
  const indexes = [idx(['a', 'b', 'c'])]
  assert.equal(ev({ eq: ['a'] }, indexes).verdict, 'indexed')
  assert.equal(ev({ eq: ['a', 'b'] }, indexes).eqPrefix, 2)
  assert.equal(ev({ eq: ['b'] }, indexes).verdict, 'scan', 'the second column alone does not help')
  assert.equal(ev({ eq: ['a', 'c'] }, indexes).eqPrefix, 1, 'a gap stops the prefix')
  assert.equal(ev({ eq: ['c', 'b', 'a'] }, indexes).eqPrefix, 3, 'the order of the predicates does not matter')
})

test('a unique index fully constrained is a point lookup; a partly constrained one is not', () => {
  assert.equal(ev({ eq: ['id'] }, [idx(['id'], true, { primary: true })]).verdict, 'point')
  assert.equal(ev({ eq: ['a'] }, [idx(['a', 'b'], true)]).verdict, 'indexed')
  assert.equal(ev({ eq: ['a', 'b'] }, [idx(['a', 'b'], true)]).verdict, 'point')
})

test('a range on the leading column is range-only; a range after an equality prefix is still indexed', () => {
  assert.equal(ev({ range: ['t'] }, [idx(['t'])]).verdict, 'range-only')
  assert.equal(ev({ range: ['t'] }, [idx(['x', 't'])]).verdict, 'scan')
  assert.equal(ev({ eq: ['x'], range: ['t'] }, [idx(['x', 't'])]).verdict, 'indexed')
})

test('contains/startsWith never use an index; with an equality prefix the index narrows first', () => {
  assert.equal(ev({ text: ['name'] }, [idx(['name'])]).verdict, 'scan')
  assert.equal(ev({ eq: ['a'], text: ['name'] }, [idx(['a'])]).verdict, 'indexed')
  assert.equal(ev({ text: ['name'] }, [idx(['name'])]).text, true)
})

test('ORDER BY: covered when the columns right after the equality prefix are the ordering, needed otherwise', () => {
  const indexes = [idx(['lic', 'at'])]
  assert.equal(ev({ eq: ['lic'] }, indexes, ['at']).sort, 'covered')
  assert.equal(ev({ eq: ['lic'] }, indexes, ['other']).sort, 'needed')
  assert.equal(ev({ eq: ['lic'] }, indexes, []).sort, 'none')
  assert.equal(ev({ eq: ['x'] }, indexes, ['at']).sort, 'needed', 'no usable index, a sort is needed')
  assert.equal(ev({ eq: ['lic'] }, [idx(['lic', 'at', 'z'])], ['at', 'z']).sort, 'covered')
  assert.equal(ev({ eq: ['lic'] }, [idx(['lic', 'at'])], ['at', 'z']).sort, 'partial', 'the index gives the start of the order')
})

test('a query with OR branches: the sort is needed if any branch needs it, covered when all that have one are covered', () => {
  const indexes = [idx(['lic', 'at']), idx(['x'])]
  const q = (branches, orderBy) => coverageMod.evaluateQuery({ branches: branches.map(branch), orderBy }, indexes)
  assert.equal(q([{ eq: ['lic'] }, { eq: ['x'] }], ['at']).sort, 'needed')
  assert.equal(q([{ eq: ['lic'] }, { eq: ['lic'] }], ['at']).sort, 'covered')
  assert.equal(q([{ eq: ['lic'] }, { eq: ['x'] }], []).sort, 'none')
  assert.equal(q([{ eq: ['lic'] }], []).sort, 'none')
})

test('an ORDER BY column that an equality fixes does not need the index to give the order', () => {
  const keyset = [idx(['lic', 'at', 'id'])]
  assert.equal(ev({ eq: ['lic', 'at'], range: ['id'] }, keyset, ['at', 'id']).sort, 'covered', 'at is constant, the index continues with id')
  assert.equal(ev({ eq: ['lic'], range: ['at'] }, keyset, ['at', 'id']).sort, 'covered')
  assert.equal(ev({ eq: ['lic'] }, [idx(['lic', 'at'])], ['lic', 'at']).sort, 'covered', 'the equality column may appear in the ORDER BY')
  assert.equal(ev({ eq: ['x'] }, [idx(['other'])], ['x']).sort, 'covered', 'nothing to sort by when every ordering column is constant, even without a usable index')
  assert.equal(ev({ eq: ['lic'] }, [idx(['lic', 'at'])], ['at', 'id']).sort, 'partial', 'a free column after the covered one is sorted within ties')
  assert.equal(ev({ eq: ['lic', 'id'] }, [idx(['lic', 'at'])], ['id', 'at']).sort, 'covered')
  assert.equal(ev({ eq: ['b'], range: ['d'] }, [idx(['d', 'b', 'a'])], ['d', 'a']).sort, 'covered', 'an equality column in the middle of the index does not break the order')
  assert.equal(ev({ eq: ['a', 'c'] }, [idx(['a', 'b', 'c', 'o'])], ['b', 'o']).sort, 'covered', 'the same after an equality prefix: (a, b, c, o) with a and c fixed orders by b, o')
  assert.equal(ev({ eq: ['a'] }, [idx(['a', 'b', 'c', 'o'])], ['b', 'o']).sort, 'partial', 'but c is free here, so only b is given')
})

test('ORDER BY: partial when the index gives the start of the order and the rest is a sort within ties', () => {
  const indexes = [idx(['lic', 'at'])]
  assert.equal(ev({ eq: ['lic'] }, indexes, ['at', 'id']).sort, 'partial')
  assert.equal(ev({ eq: ['lic'] }, indexes, ['at']).sort, 'covered')
  assert.equal(ev({ eq: ['lic'] }, indexes, ['id', 'at']).sort, 'needed', 'the start of the order is not the index')
  assert.equal(ev({ eq: ['lic'] }, indexes, ['x', 'y']).sort, 'needed')
  const q = (branches, orderBy) => coverageMod.evaluateQuery({ branches: branches.map(branch), orderBy }, [idx(['lic', 'at']), idx(['x'])])
  assert.equal(q([{ eq: ['lic'] }], ['at', 'id']).sort, 'partial')
  assert.equal(q([{ eq: ['lic'] }, { eq: ['x'] }], ['at', 'id']).sort, 'needed', 'one branch with a full sort makes the query need one')
  assert.equal(q([{ eq: ['lic'] }, { eq: ['lic'] }], ['at']).sort, 'covered')
  const partialIndex = idx(['a', 'o'], false, { name: 'partialIdx' })
  const plain = idx(['a', 'z'], false, { name: 'plain' })
  assert.equal(ev({ eq: ['a'] }, [plain, partialIndex], ['o', 'id']).index.name, 'partialIdx', 'an index that gives the start of the order wins over one that gives none')
  const full = idx(['a', 'o', 'id'], false, { name: 'full' })
  assert.equal(ev({ eq: ['a'] }, [partialIndex, full], ['o', 'id']).index.name, 'full', 'covering the whole order beats covering the start')
})

test('a point lookup returns at most one row, so there is nothing to sort', () => {
  const unique = [idx(['id'], true, { primary: true })]
  assert.equal(ev({ eq: ['id'] }, unique, ['createdAt']).sort, 'covered')
  assert.equal(ev({ eq: ['id'] }, unique, []).sort, 'none')
  assert.equal(ev({ eq: ['a'] }, [idx(['a'], false)], ['createdAt']).sort, 'needed', 'a plain index may return many rows')
})

test('the best of several indexes wins: longer equality prefix, then range, then sort, then unique', () => {
  const short = idx(['a'], false, { name: 'short' })
  const long = idx(['a', 'b'], false, { name: 'long' })
  assert.equal(ev({ eq: ['a', 'b'] }, [short, long]).index.name, 'long')
  assert.equal(ev({ eq: ['a', 'b'] }, [long, short]).index.name, 'long')
  const withSort = idx(['a', 'o'], false, { name: 'withSort' })
  assert.equal(ev({ eq: ['a'] }, [short, withSort], ['o']).index.name, 'withSort')
  const plain = idx(['a', 'z'], false, { name: 'plain' })
  const uniq = idx(['a', 'y'], true, { name: 'uniq' })
  assert.equal(ev({ eq: ['a'] }, [plain, uniq]).index.name, 'uniq', 'a unique index wins an otherwise equal tie')
  assert.equal(ev({ eq: ['a'] }, [uniq, plain]).index.name, 'uniq')
  const ranged = idx(['a', 't'], false, { name: 'ranged' })
  assert.equal(ev({ eq: ['a'], range: ['t'] }, [short, ranged]).index.name, 'ranged', 'a range column after the prefix wins')
  assert.equal(ev({ eq: ['a'] }, [idx(['a', 'o', 'x'], false, { name: 'deep' }), idx(['a', 'x'], false, { name: 'plainSort' })], ['x']).index.name, 'plainSort', 'the index that gives the order wins over the one that does not')
})

test('partial indexes are ignored; relation-only, partial-only and filterless branches get their own verdicts', () => {
  assert.equal(ev({ eq: ['a'] }, [idx(['a'], true, { partial: true })]).verdict, 'scan')
  assert.equal(ev({ relation: ['rel'] }, [idx(['a'])]).verdict, 'relation')
  assert.equal(ev({ partial: true }, [idx(['a'])]).verdict, 'unknown')
  assert.equal(ev({}, [idx(['a'])]).verdict, 'unfiltered')
  assert.equal(ev({ eq: ['zz'] }, []).verdict, 'scan')
  assert.equal(ev({ text: ['name'] }, [idx(['a'])]).verdict, 'scan', 'a text match alone is a filter nobody serves, not an unfiltered read')
  assert.equal(ev({ relation: ['rel'], eq: ['zz'] }, [idx(['a'])]).verdict, 'scan', 'a relation filter next to an unserved column is a scan')
  assert.equal(ev({ partial: true, eq: ['zz'] }, [idx(['a'])]).verdict, 'scan', 'what is visible decides when something is visible')
  assert.equal(ev({ partial: true, eq: ['a'] }, [idx(['a'])]).verdict, 'indexed')
  assert.equal(coverageMod.evaluateBranch(branch({}), [], [idx(['a'])], false).verdict, 'scan', 'unfilteredIsFull = false')
})

test('a query with OR branches is as good as its worst branch', () => {
  const query = { branches: [branch({ eq: ['a'] }), branch({ range: ['t'] }), branch({ eq: ['zz'] })], orderBy: [] }
  const r = coverageMod.evaluateQuery(query, [idx(['a']), idx(['t'])])
  assert.deepEqual(r.branches.map((b) => b.verdict), ['indexed', 'range-only', 'scan'])
  assert.equal(r.verdict, 'scan')
  assert.equal(coverageMod.evaluateQuery({ branches: [branch({ eq: ['a'] }), branch({ eq: ['a'] })], orderBy: [] }, [idx(['a'])]).verdict, 'indexed')
  assert.equal(coverageMod.worst('point', 'scan'), 'scan')
  assert.equal(coverageMod.worst('unfiltered', 'indexed'), 'unfiltered')
})
