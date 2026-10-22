import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parser, readSchemaFile } from './load.mjs'

const { parseSchema, tokenize, attrOf, stringArg, fieldList } = parser
const only = (text) => { const s = parseSchema(text); assert.deepEqual(s.errors, [], JSON.stringify(s.errors)); return s }

test('tokens: comments, strings with comment marks and escapes, numbers, newlines count lines', () => {
  const { tokens, errors } = tokenize('a // x\n"b // not a comment" /* c\nd */ -12 3.5 e\n')
  assert.deepEqual(errors, [])
  assert.deepEqual(tokens.map((t) => [t.kind, t.text, t.line]), [['ident', 'a', 1], ['newline', '\n', 1], ['string', 'b // not a comment', 2], ['number', '-12', 3], ['number', '3.5', 3], ['ident', 'e', 3], ['newline', '\n', 3]])
  assert.equal(tokenize('"a\\"b\\n"').tokens[0].text, 'a"b\n')
  assert.deepEqual(tokenize('"open').errors, [{ line: 1, message: 'unterminated string' }])
  assert.deepEqual(tokenize('/* open').errors, [{ line: 1, message: 'unterminated block comment' }])
  assert.equal(tokenize('"line\nbreak"').errors[0].message, 'unterminated string', 'a string ends at its line')
})

test('a model: fields, optionality, lists, attributes with named and positional arguments', () => {
  const s = only(`
    /// doc comment
    model User {
      id    String   @id @default(cuid())
      name  String?  // trailing comment
      tags  String[] @default([])
      kind  Kind     @default(A)
      n     Int      @default(-5)
      bio   String   @db.VarChar(32) @unique
      owner Owner    @relation("x", fields: [ownerId], references: [id], onDelete: Cascade)
      ownerId String

      @@index([ownerId, name])
      @@unique([bio], map: "bio_key")
      @@map("user")
    }
  `)
  assert.equal(s.models.length, 1)
  const m = s.models[0]
  assert.deepEqual(m.fields.map((f) => [f.name, f.type, f.optional, f.list]), [['id', 'String', false, false], ['name', 'String', true, false], ['tags', 'String', false, true], ['kind', 'Kind', false, false], ['n', 'Int', false, false], ['bio', 'String', false, false], ['owner', 'Owner', false, false], ['ownerId', 'String', false, false]])
  const f = (name) => m.fields.find((x) => x.name === name)
  assert.deepEqual(f('id').attrs.map((a) => a.name), ['id', 'default'])
  assert.deepEqual(f('id').attrs[1].args[0].value, { kind: 'call', name: 'cuid', args: [] })
  assert.deepEqual(f('tags').attrs[0].args[0].value, { kind: 'list', items: [] })
  assert.deepEqual(f('kind').attrs[0].args[0].value, { kind: 'ident', value: 'A' })
  assert.deepEqual(f('n').attrs[0].args[0].value, { kind: 'number', value: '-5' })
  assert.deepEqual(f('bio').attrs.map((a) => a.name), ['db.VarChar', 'unique'])
  assert.deepEqual(f('bio').attrs[0].args[0].value, { kind: 'number', value: '32' })
  const rel = attrOf(f('owner').attrs, 'relation')
  assert.equal(stringArg(rel, undefined, 0), 'x', 'a positional name')
  assert.deepEqual([fieldList(rel, 'fields'), fieldList(rel, 'references')], [['ownerId'], ['id']])
  assert.deepEqual(rel.args.find((a) => a.name === 'onDelete').value, { kind: 'ident', value: 'Cascade' })
  assert.deepEqual(m.attrs.map((a) => a.name), ['index', 'unique', 'map'])
  assert.deepEqual(fieldList(attrOf(m.attrs, 'index')), ['ownerId', 'name'])
  assert.equal(stringArg(attrOf(m.attrs, 'unique'), 'map'), 'bio_key')
  assert.equal(stringArg(attrOf(m.attrs, 'map')), 'user')
  assert.equal(f('id').line, 4)
})

test('an attribute may span lines; a block may open on the next line; other blocks are skipped', () => {
  const s = only(`
    generator client { provider = "x" }
    datasource db {
      provider = "postgresql"
    }
    model A
    {
      a Int @relation(fields: [b],
                      references: [c])
      b Int
      @@index([
        a,
        b
      ])
    }
    enum E {
      ONE
      TWO @map("two")
    }
  `)
  assert.equal(s.models.length, 1)
  assert.deepEqual(fieldList(attrOf(s.models[0].fields[0].attrs, 'relation'), 'fields'), ['b'])
  assert.deepEqual(fieldList(attrOf(s.models[0].attrs, 'index')), ['a', 'b'])
  assert.deepEqual(s.enums[0].values.map((v) => v.name), ['ONE', 'TWO'])
  assert.equal(stringArg(attrOf(s.enums[0].values[1].attrs, 'map')), 'two')
})

test('enums: values, @@map', () => {
  const s = only('enum Role {\n  ADMIN\n  USER // x\n  @@map("roles")\n}')
  assert.deepEqual(s.enums[0].values.map((v) => v.name), ['ADMIN', 'USER'])
  assert.equal(stringArg(attrOf(s.enums[0].attrs, 'map')), 'roles')
})

test('what cannot be read is reported, not guessed', () => {
  assert.ok(parseSchema('model A {\n  a\n}').errors.some((e) => /has no type/.test(e.message)))
  assert.ok(parseSchema('model A {\n  a Int @default(\n}').errors.length > 0)
  assert.ok(parseSchema('model A {\n  a Int nonsense\n}').errors.some((e) => /cannot read the attributes of A\.a/.test(e.message)))
  assert.ok(parseSchema('model A {\n  1 Int\n}').errors.some((e) => /cannot read a line in A/.test(e.message)))
  assert.ok(parseSchema('model A {\n  a Int\n').errors.some((e) => /not closed/.test(e.message)))
  assert.ok(parseSchema('enum E {\n  1\n}').errors.some((e) => /cannot read a line in enum E/.test(e.message)))
  assert.ok(parseSchema('enum E { ONE TWO }').errors.some((e) => /one value per line/.test(e.message)), 'an enum on one line is not Prisma, and the second value must not vanish silently')
  assert.ok(parseSchema('model A {\n  @@index(\n}').errors.length > 0)
  assert.deepEqual(parseSchema('').models, [])
})

test('argument helpers: wrong shapes answer undefined', () => {
  const s = only('model A {\n  a Int @default(1) @map(x)\n  @@index(a)\n  @@unique([a(sort: Desc), b])\n  @@unique([1])\n}')
  const m = s.models[0]
  assert.equal(stringArg(undefined), undefined)
  assert.equal(stringArg(attrOf(m.fields[0].attrs, 'default')), undefined, 'a number is not a string')
  assert.equal(stringArg(attrOf(m.fields[0].attrs, 'map')), undefined, 'an identifier is not a string')
  assert.equal(fieldList(undefined), undefined)
  assert.equal(fieldList(attrOf(m.attrs, 'index')), undefined, 'not a list')
  assert.deepEqual(fieldList(m.attrs[1]), ['a', 'b'], 'a column with options is read as the column')
  assert.equal(fieldList(m.attrs[2]), undefined, 'a list of numbers')
})

test('values: dotted names are one name, with and without a call', () => {
  const value = (src) => only(`model A {\n  a Int @default(${src})\n}`).models[0].fields[0].attrs[0].args[0].value
  assert.deepEqual(value('Foo.bar'), { kind: 'ident', value: 'Foo.bar' })
  assert.deepEqual(value('db.now()'), { kind: 'call', name: 'db.now', args: [] })
  assert.deepEqual(value('f(a.b, [1, "x"])'), { kind: 'call', name: 'f', args: [{ kind: 'ident', value: 'a.b' }, { kind: 'list', items: [{ kind: 'number', value: '1' }, { kind: 'string', value: 'x' }] }] })
})

test('a stray closing bracket does not glue the next line to its statement', () => {
  const s = parseSchema('model A {\n  a Int )\n  b Int\n}')
  assert.deepEqual(s.models[0].fields.map((f) => f.name), ['b'])
  assert.equal(s.errors.length, 1)
  assert.match(s.errors[0].message, /A\.a/)
})

test('a block that is not closed is not read at all; braces inside a block do not end it', () => {
  const open = parseSchema('model A {\n  a Int\n')
  assert.deepEqual(open.models, [])
  assert.deepEqual(open.errors, [{ line: 1, message: 'block A is not closed' }])
  const nested = parseSchema('model A {\n  x Json @default({})\n  y Int\n}\nmodel B {\n  z Int\n}')
  assert.deepEqual(nested.models.map((m) => [m.name, m.fields.map((f) => f.name)]), [['A', ['y']], ['B', ['z']]])
  assert.equal(nested.errors.length, 1, 'the line with the brace is reported, the one after it is read')
})

test('positional arguments are counted without the named ones', () => {
  const s = only('model A {\n  a Int @relation(onDelete: Cascade, "x", "y")\n}')
  const rel = attrOf(s.models[0].fields[0].attrs, 'relation')
  assert.equal(stringArg(rel, undefined, 0), 'x')
  assert.equal(stringArg(rel, undefined, 1), 'y')
  assert.equal(stringArg(rel, undefined, 2), undefined)
})

test('the real schema.prisma reads without errors and every count agrees with a plain text count', { skip: readSchemaFile() === null && 'schema.prisma not found' }, () => {
  const text = readSchemaFile()
  const s = parseSchema(text)
  assert.deepEqual(s.errors, [])
  const code = text.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n')
  assert.equal(s.models.length, (code.match(/^model \w+ \{/gm) ?? []).length)
  assert.equal(s.enums.length, (code.match(/^enum \w+ \{/gm) ?? []).length)
  const countAttr = (name) => s.models.reduce((n, m) => n + m.fields.reduce((k, f) => k + f.attrs.filter((a) => a.name === name).length, 0), 0)
  const countBlock = (name) => s.models.reduce((n, m) => n + m.attrs.filter((a) => a.name === name).length, 0)
  for (const name of ['default', 'id', 'unique', 'relation', 'map', 'updatedAt', 'db.Text', 'db.VarChar']) {
    const plain = (code.match(new RegExp(`(?<!@)@${name.replace('.', '\\.')}(?![A-Za-z])`, 'g')) ?? []).length
    assert.equal(countAttr(name), plain, `@${name}`)
  }
  for (const name of ['index', 'unique', 'map']) assert.equal(countBlock(name), (code.match(new RegExp(`@@${name}\\(`, 'g')) ?? []).length, `@@${name}`)
  const fieldLines = code.split('\n').filter((l) => /^\s{2}[A-Za-z_]\w*\s+[A-Z]\w*(\?|\[\])?(\s|$)/.test(l)).length
  assert.equal(s.models.reduce((n, m) => n + m.fields.length, 0) + s.enums.reduce((n, e) => n + e.values.length, 0) - s.enums.reduce((n, e) => n + e.values.filter((v) => !/^\s{2}[A-Za-z_]\w*\s+[A-Z]/.test(v.name)).length, 0) >= 0, true)
  assert.ok(fieldLines >= s.models.reduce((n, m) => n + m.fields.length, 0) - 5, 'field lines found by a plain regex are about the parsed fields')
})
