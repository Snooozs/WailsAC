import { test } from 'node:test'
import assert from 'node:assert/strict'
import { columnType, fieldNames, hasRelationAttribute, missingFields, modelNamed, parseSchema, relations } from './load.mjs'

const rels = (text) => relations(parseSchema(text)).map((r) => `${r.model}.${r.field}->${r.target}:${r.onDelete}`)

const PARENT = 'model P {\n  id String @id\n}\n'

test('relations: only the side that owns the foreign key, with the action the schema asks for', () => {
  assert.deepEqual(rels(`${PARENT}model C {
    id String @id
    pId String
    p P @relation(fields: [pId], references: [id], onDelete: Cascade)
    ps P[] @relation("back")
    q P? @relation("other")
  }`), ['C.p->P:Cascade'])
})

test('relations: without onDelete a required relation restricts and an optional one sets null', () => {
  assert.deepEqual(rels(`${PARENT}model C {
    id String @id
    a String
    b String?
    pa P @relation("a", fields: [a], references: [id])
    pb P? @relation("b", fields: [b], references: [id])
  }`), ['C.pa->P:Restrict', 'C.pb->P:SetNull'])
})

test('relations: an action that is not an identifier is read as the default', () => {
  assert.deepEqual(rels(`${PARENT}model C {\n  id String @id\n  a String\n  pa P @relation(fields: [a], references: [id], onDelete: "Cascade")\n}`), ['C.pa->P:Restrict'])
})

test('relations: a type that is not a model is no relation', () => {
  assert.deepEqual(rels('model C {\n  id String @id\n  a String\n  g Ghost @relation(fields: [a], references: [id], onDelete: Cascade)\n}'), [])
  assert.deepEqual(rels('enum E {\n  X\n}\nmodel C {\n  id String @id\n  a String\n  e E @relation(fields: [a], references: [id])\n}'), [])
})

test('relations: every owning field of every model is listed, in schema order', () => {
  assert.deepEqual(rels(`${PARENT}model C {\n  id String @id\n  a String\n  b String\n  pa P @relation("a", fields: [a], references: [id])\n  pb P @relation("b", fields: [b], references: [id], onDelete: SetNull)\n}\nmodel D {\n  id String @id\n  a String\n  pa P @relation(fields: [a], references: [id], onDelete: NoAction)\n}`), ['C.pa->P:Restrict', 'C.pb->P:SetNull', 'D.pa->P:NoAction'])
})

test('model helpers: field names of a model that is not there are empty, missing fields are listed in order, relations and column types are printed', () => {
  const schema = parseSchema('model A {\n  id String @id\n  b Int?\n  c String[]\n  d P @relation(fields: [b], references: [id])\n}\nmodel P {\n  id String @id\n}')
  assert.deepEqual(fieldNames(modelNamed(schema, 'A')), ['id', 'b', 'c', 'd'])
  assert.deepEqual(fieldNames(modelNamed(schema, 'Nope')), [])
  assert.equal(modelNamed(schema, 'Nope'), undefined)
  assert.deepEqual(missingFields(modelNamed(schema, 'A'), ['c', 'x', 'id', 'y']), ['x', 'y'])
  assert.deepEqual(missingFields(modelNamed(schema, 'Nope'), ['id']), ['id'])
  assert.deepEqual(missingFields(modelNamed(schema, 'A'), []), [])
  assert.deepEqual(modelNamed(schema, 'A').fields.map(columnType), ['String', 'Int?', 'String[]', 'P'])
  assert.equal(hasRelationAttribute(modelNamed(schema, 'A')), true)
  assert.equal(hasRelationAttribute(modelNamed(schema, 'P')), false)
})
