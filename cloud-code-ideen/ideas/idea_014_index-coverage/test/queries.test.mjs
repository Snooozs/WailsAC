import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SAMPLE_SCHEMA, queriesMod, schemaMod, ts } from './load.mjs'

const schema = schemaMod.parseSchema(SAMPLE_SCHEMA)
const extract = (body) => queriesMod.extractQueries(ts, `async function f(db) {\n${body}\n}`, 'x.ts', schema)
const one = (body) => { const q = extract(body); assert.equal(q.length, 1, body); return q[0] }
const shape = (b) => ({ eq: [...b.eq].sort(), range: [...b.range].sort(), text: [...b.text].sort(), relation: [...b.relation].sort(), partial: b.partial })

test('a Prisma call is found by receiver, model client name and operation; other calls are not queries', () => {
  assert.equal(extract('await db.item.findMany({ where: { ownerId } });').length, 1)
  assert.equal(extract('await tx.item.count({ where: { kind } });').length, 1)
  assert.equal(extract('await db.item.create({ data: {} });').length, 0, 'create has no where')
  assert.equal(extract('await other.item.findMany({ where: { ownerId } });').length, 0, 'receiver is not a database client')
  assert.equal(extract('await db.nothing.findMany({ where: { a } });').length, 0, 'unknown model')
  assert.equal(extract('await db.item.findMany({ where: { ownerId } }); await db.owner.findUnique({ where: { id } });').length, 2)
  const q = one('await db.item.findFirst({ where: { ownerId } });')
  assert.deepEqual([q.model, q.op, q.file, q.line], ['Item', 'findFirst', 'x.ts', 2])
})

test('equality, range, text, null and shorthand values', () => {
  const b = one(`await db.item.findMany({ where: { ownerId, kind: "A", note: null, createdAt: { gte: d, lt: e }, name: { contains: s, mode: "insensitive" } } });`).branches
  assert.equal(b.length, 1)
  assert.deepEqual(shape(b[0]), { eq: ['kind', 'note', 'ownerId'], range: ['createdAt'], text: ['name'], relation: [], partial: false })
  assert.deepEqual(shape(one('await db.item.findMany({ where: { kind: { in: ks } } });').branches[0]).eq, ['kind'])
  assert.deepEqual(shape(one('await db.item.findMany({ where: { kind: { equals: k } } });').branches[0]).eq, ['kind'])
  assert.deepEqual(shape(one('await db.item.findMany({ where: { name: { startsWith: "x" } } });').branches[0]).text, ['name'])
  assert.deepEqual(shape(one('await db.item.findMany({ where: { name: { not: "x" } } });').branches[0]), { eq: [], range: [], text: [], relation: [], partial: false }, 'not-equal is not indexable and not unknown')
  assert.deepEqual(shape(one('await db.item.findMany({ where: { name: { endsWith: "x" } } });').branches[0]).text, ['name'])
  assert.deepEqual(shape(one('await db.item.findMany({ where: { createdAt: { gte: d } } });').branches[0]).range, ['createdAt'])
  assert.deepEqual(shape(one('await db.item.findMany({ where: { createdAt: { gt: d } } });').branches[0]).range, ['createdAt'])
  assert.deepEqual(shape(one('await db.item.findMany({ where: { createdAt: { lte: d } } });').branches[0]).range, ['createdAt'])
  assert.deepEqual(shape(one('await db.item.findMany({ where: { createdAt: { lt: d } } });').branches[0]).range, ['createdAt'])
})

test('an operator the extractor does not know makes the filter unknown instead of pretending it is absent', () => {
  assert.equal(shape(one('await db.item.findMany({ where: { name: { has: "x" } } });').branches[0]).partial, true)
  assert.equal(shape(one('await db.item.findMany({ where: { name: { mode: "insensitive" } } });').branches[0]).partial, false, 'mode alone changes nothing')
  assert.equal(shape(one('await db.item.findMany({ where: { name: { not: "x", mode: "insensitive" } } });').branches[0]).partial, false)
  assert.equal(shape(one('await db.item.findMany({ where: { name: { contains: "x", has: "y" } } });').branches[0]).partial, false, 'one readable operator is enough')
})

test('a type assertion, parentheses, satisfies and a non-null assertion do not hide the where', () => {
  for (const wrapped of ['{ ownerId } as Foo', '({ ownerId })', '({ ownerId }) as const', '{ ownerId } satisfies Foo', 'maybe!']) {
    const b = one(`await db.item.findMany({ where: ${wrapped} });`).branches[0]
    assert.equal(b.partial, wrapped === 'maybe!', wrapped)
    if (wrapped !== 'maybe!') assert.deepEqual(shape(b).eq, ['ownerId'], wrapped)
  }
})

test('where: undefined is no filter; a computed key is not readable', () => {
  assert.deepEqual(shape(one('await db.item.findMany({ where: undefined });').branches[0]), { eq: [], range: [], text: [], relation: [], partial: false })
  const computed = shape(one('await db.item.findMany({ where: { ownerId, [field]: value } });').branches[0])
  assert.deepEqual([computed.eq, computed.partial], [['ownerId'], true])
})

test('the number of OR/AND combinations is capped at 16; more than that is one unknown branch', () => {
  const pairs = (n) => Array.from({ length: n }, (_, i) => `{ OR: [{ a${i}: 1 }, { b${i}: 2 }] }`).join(', ')
  assert.equal(one(`await db.item.findMany({ where: { AND: [${pairs(4)}] } });`).branches.length, 16)
  const over = one(`await db.item.findMany({ where: { AND: [${pairs(5)}] } });`).branches
  assert.equal(over.length, 1)
  assert.equal(over[0].partial, true)
  const cond = one(`await db.item.findMany({ where: { OR: [${Array.from({ length: 17 }, (_, i) => `{ c${i} }`).join(', ')}] } });`).branches
  assert.deepEqual([cond.length, cond[0].partial], [1, true], '17 alternatives are over the cap too')
})

test('AND merges, OR makes one branch per alternative, NOT is ignored, nesting multiplies', () => {
  const and = one(`await db.item.findMany({ where: { AND: [{ ownerId }, { kind }] } });`).branches
  assert.deepEqual(and.map((b) => shape(b).eq), [['kind', 'ownerId']])
  const or = one(`await db.item.findMany({ where: { ownerId, OR: [{ expiresAt: null }, { createdAt: { gt: d } }] } });`).branches
  assert.deepEqual(or.map(shape).map((b) => [b.eq, b.range]), [[['expiresAt', 'ownerId'], []], [['ownerId'], ['createdAt']]])
  const not = one(`await db.item.findMany({ where: { ownerId, NOT: { kind: "A" } } });`).branches
  assert.deepEqual(not.map(shape), [{ eq: ['ownerId'], range: [], text: [], relation: [], partial: false }], 'NOT adds nothing and does not make the filter unknown')
  const nested = one(`await db.item.findMany({ where: { OR: [{ a: 1 }, { b: 2 }], AND: [{ OR: [{ c: 3 }, { d: 4 }] }] } });`).branches
  assert.equal(nested.length, 4)
})

test('spread, conditional and opaque where: what is visible is kept, the rest is marked partial', () => {
  assert.equal(shape(one('await db.item.findMany({ where: { ownerId, ...extra } });').branches[0]).partial, true)
  assert.deepEqual(shape(one('await db.item.findMany({ where: { ownerId, ...(flag ? { kind } : {}) } });').branches.map((b) => b)[0]).partial, false, 'a literal conditional spread is read, not unknown')
  assert.equal(one('await db.item.findMany({ where: { ownerId, ...(flag ? { kind } : {}) } });').branches.length, 2)
  const cond = one('await db.item.findMany({ where: search ? { AND: [base, { name: { contains: search } }] } : base });').branches
  assert.equal(cond.length, 2)
  assert.ok(cond.every((b) => b.partial), 'a variable `base` is unknown in both branches')
  assert.equal(one('await db.item.findMany({ where });').branches[0].partial, true, 'a shorthand `where` is a variable')
  assert.equal(one('await db.item.findMany({ where });').opaque, false, 'only a call without an object argument is opaque')
  assert.equal(one('await db.item.findMany(args);').opaque, true)
  assert.equal(one('await db.item.findMany(args);').branches[0].partial, true, 'unreadable arguments are unknown, not unfiltered')
  assert.deepEqual(shape(one('await db.item.findMany({ where: { ...a, ...b, ...c, ...d, ...e } });').branches[0]).partial, true)
})

test('relation fields are relation filters, not columns; compound unique selectors expand', () => {
  assert.deepEqual(shape(one('await db.item.findMany({ where: { ownerId, owner: { email } } });').branches[0]), { eq: ['ownerId'], range: [], text: [], relation: ['owner'], partial: false }, 'a relation field is never an equality on a column')
  const named = queriesMod.extractQueries(ts, 'async function f(db) {\n await db.link.findUnique({ where: { pair: { a, b } } });\n}', 'y.ts', schemaMod.parseSchema('model Link {\n  a String\n  b String\n  @@unique([a, b], name: "pair")\n}'))
  assert.deepEqual(shape(named[0].branches[0]).eq, ['a', 'b'], 'a compound unique with an explicit name')
  assert.deepEqual(shape(one('await db.item.findMany({ where: { owner: { is: { email } } } });').branches[0]), { eq: [], range: [], text: [], relation: ['owner'], partial: false })
  assert.deepEqual(shape(one('await db.owner.findMany({ where: { items: { some: { kind } } } });').branches[0]).relation, ['items'])
  assert.deepEqual(shape(one('await db.item.findUnique({ where: { ownerId_name: { ownerId, name } } });').branches[0]).eq, ['name', 'ownerId'])
  assert.deepEqual(shape(one('await db.tag.findUnique({ where: { itemId_label: { itemId, label } } });').branches[0]).eq, ['itemId', 'label'])
})

test('orderBy keys (object or array, first key of each) and take', () => {
  const q = one('await db.item.findMany({ where: { ownerId }, orderBy: { createdAt: "desc" }, take: 5 });')
  assert.deepEqual([q.orderBy, q.take], [['createdAt'], true])
  assert.deepEqual(one('await db.item.findMany({ where: { ownerId }, orderBy: [{ kind: "asc" }, { createdAt: "desc" }] });').orderBy, ['kind', 'createdAt'])
  assert.deepEqual([one('await db.item.findMany({ where: { ownerId } });').orderBy, one('await db.item.findMany({ where: { ownerId } });').take], [[], false])
  assert.deepEqual(one('await db.item.findMany({ where: { ownerId }, orderBy: { createdAt: "desc" } });').orderBy, ['createdAt'], 'a single object, not an array')
  assert.equal(one('await db.item.findMany({ take: 1 });').take, true)
  assert.equal(one('await db.item.findMany({ take: n });').take, true, 'a variable limit is still a limit')
})

test('one-to-many relations loaded through include or select are recorded, nested ones too; to-one relations and scalars are not', () => {
  const loads = (body) => one(body).loads.map((l) => `${l.parent}.${l.field}->${l.child}`)
  assert.deepEqual(loads('await db.owner.findMany({ include: { items: true } });'), ['Owner.items->Item'])
  assert.deepEqual(loads('await db.owner.findMany({ select: { id: true, items: { select: { id: true } } } });'), ['Owner.items->Item'])
  assert.deepEqual(loads('await db.owner.findMany({ include: { items: { include: { tags: true } } } });'), ['Owner.items->Item', 'Item.tags->Tag'], 'nested')
  assert.deepEqual(loads('await db.item.findMany({ include: { owner: { include: { items: true } } } });'), ['Owner.items->Item'], 'a to-one relation is walked through but not recorded itself')
  assert.deepEqual(loads('await db.item.findMany({ include: { owner: true } });'), [])
  assert.deepEqual(loads('await db.item.findMany({ where: { ownerId }, select: { id: true, name: true } });'), [])
  assert.deepEqual(loads('await db.owner.findMany({ include: { items: true }, where: { items: { some: { kind } } } });'), ['Owner.items->Item'], 'a relation filter in where is not a load')
  assert.deepEqual(loads('await db.owner.findMany({ where: { items: { some: { kind } } } });'), [])
  assert.deepEqual(loads('await db.owner.findMany({ include });'), [], 'an include held in a variable is not read')
  assert.deepEqual(loads('await db.owner.findMany(args);'), [])
})

test('no where at all is one empty branch; update/delete/upsert with where are read too', () => {
  assert.deepEqual(shape(one('await db.item.findMany();').branches[0]), { eq: [], range: [], text: [], relation: [], partial: false })
  assert.deepEqual(shape(one('await db.item.updateMany({ where: { kind }, data: {} });').branches[0]).eq, ['kind'])
  assert.deepEqual(shape(one('await db.item.upsert({ where: { id }, create: {}, update: {} });').branches[0]).eq, ['id'])
  assert.deepEqual(shape(one('await db.item.delete({ where: { id } });').branches[0]).eq, ['id'])
})
