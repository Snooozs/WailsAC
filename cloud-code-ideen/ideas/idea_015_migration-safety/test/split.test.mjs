import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sqlMod } from './load.mjs'

const { splitStatements, tokenize } = sqlMod
const texts = (sql) => splitStatements(sql).statements.map((s) => s.text)

test('plain statements are split at semicolons and keep their text', () => {
  assert.deepEqual(texts('SELECT 1;\nSELECT 2;'), ['SELECT 1', 'SELECT 2'])
})

test('a last statement without a semicolon still counts, empty statements do not', () => {
  assert.deepEqual(texts('SELECT 1;;\n;SELECT 2'), ['SELECT 1', 'SELECT 2'])
  assert.deepEqual(texts('  \n -- only a comment\n'), [])
})

test('semicolons inside single quotes, doubled quotes, escape strings and dollar quotes do not split', () => {
  assert.equal(texts("SELECT 'a;b'; SELECT 2").length, 2)
  assert.equal(texts("SELECT 'it''s; here'; SELECT 2").length, 2)
  assert.deepEqual(texts("SELECT E'a\\';b'; SELECT 2"), ["SELECT E'a\\';b'", 'SELECT 2'])
  assert.equal(texts("SELECT E'\\\\'; SELECT 2").length, 2)
  assert.equal(texts('SELECT $$a;b$$; SELECT 2').length, 2)
  assert.equal(texts('SELECT $t$ $$ ; $t$; SELECT 2').length, 2)
  assert.equal(texts('DO $$ BEGIN PERFORM 1; PERFORM 2; END $$; SELECT 2').length, 2)
})

test('a backslash is only an escape in E strings', () => {
  assert.equal(texts("SELECT 'a\\'; SELECT 2").length, 2)
})

test('a dollar sign inside an identifier does not open a dollar quote, a positional parameter is not one either', () => {
  assert.equal(texts('SELECT 1 AS a$$b$$c; SELECT 2').length, 2)
  assert.equal(texts('SELECT $1; SELECT 2').length, 2)
  assert.equal(texts('SELECT 1 AS a$$b; SELECT 2 AS c$$d').length, 2, 'an identifier that contains $$ is not a dollar quote')
})

test('comments hide semicolons: line comments, block comments, nested block comments', () => {
  assert.equal(texts('SELECT 1 -- ; here\n; SELECT 2').length, 2)
  assert.equal(texts('SELECT 1 /* ; */; SELECT 2').length, 2)
  assert.equal(texts('/* a /* nested ; */ still ; comment */ SELECT 1; SELECT 2').length, 2)
})

test('quoted identifiers hide semicolons and quotes', () => {
  assert.equal(texts('SELECT 1 AS "a;b"; SELECT 2').length, 2)
  assert.equal(texts('SELECT 1 AS "a"";b"; SELECT 2').length, 2)
})

test('a BEGIN ATOMIC function body is one statement, CASE ... END inside it does not end it', () => {
  const sql = 'CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; SELECT 2 + CASE WHEN true THEN 1 ELSE 0 END; END; SELECT 3'
  assert.equal(texts(sql).length, 2)
  assert.equal(texts('CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; END; SELECT BEGIN_X FROM t').length, 2)
})

test('BEGIN ATOMIC outside CREATE FUNCTION is not special', () => {
  assert.equal(texts('SELECT 1 AS begin_atomic; SELECT 2').length, 2)
  assert.equal(texts('SELECT begin atomic; SELECT 2').length, 2)
})

test('unterminated constructs are reported', () => {
  for (const sql of ["SELECT 'abc", 'SELECT $$abc', 'SELECT /* abc', 'SELECT "abc']) assert.ok(splitStatements(sql).errors.length > 0, sql)
})

test('lines are 1-based and follow multi-line tokens', () => {
  const r = splitStatements("-- header\nSELECT 'a\nb';\n\nSELECT 2;")
  assert.deepEqual(r.statements.map((s) => [s.startLine, s.endLine]), [[2, 3], [5, 5]])
  const c = splitStatements('/* a\nb\nc */\nSELECT 1;\n-- x\nSELECT 2')
  assert.deepEqual(c.statements.map((s) => s.startLine), [4, 6], 'lines inside a block comment count')
  assert.equal(c.comments[1].line, 5)
  const w = splitStatements('SELECT 1;\n\n\n  SELECT 2')
  assert.equal(w.statements[1].startLine, 4, 'blank lines count')
})

test('leading comments belong to the statement they precede', () => {
  const r = splitStatements('-- one\nSELECT 1;\n-- two\n/* three */\nSELECT 2;')
  assert.deepEqual(r.statements.map((s) => s.leading.map((c) => c.text)), [['-- one'], ['-- two', '/* three */']])
  assert.equal(r.comments.length, 3)
})

test('a comment inside a statement is not a leading comment of the next one', () => {
  const r = splitStatements('SELECT 1 /* inner */ ;\nSELECT 2')
  assert.deepEqual(r.statements.map((s) => s.leading.length), [0, 0])
  assert.equal(r.comments.length, 1)
})

test('identOf folds unquoted names to lower case and keeps quoted names exact', () => {
  const t = tokenize('Foo "Bar" "a""b"').tokens.filter((x) => x.kind !== 'space')
  assert.deepEqual(t.map(sqlMod.identOf), ['foo', 'Bar', 'a"b'])
})

test('stringValue reads standard strings and dollar quotes', () => {
  const t = tokenize("'it''s' $x$a'b$x$ E'q'").tokens.filter((x) => x.kind !== 'space')
  assert.deepEqual(t.map(sqlMod.stringValue), ["it's", "a'b", 'q'])
})

test('splitTopLevel ignores commas inside parentheses, brackets and braces', () => {
  const t = tokenize("a, f(b, c), ARRAY[1, 2], 'x,y'").tokens.filter((x) => x.kind !== 'space')
  assert.equal(sqlMod.splitTopLevel(t).length, 4)
  const braces = tokenize('a, {b, c}, d').tokens.filter((x) => x.kind !== 'space')
  assert.equal(sqlMod.splitTopLevel(braces).length, 3)
  const brackets = tokenize('a, ARRAY[b, c], d').tokens.filter((x) => x.kind !== 'space')
  assert.equal(sqlMod.splitTopLevel(brackets).length, 3)
  const parens = tokenize('a, f(b, c), d').tokens.filter((x) => x.kind !== 'space')
  assert.equal(sqlMod.splitTopLevel(parens).length, 3)
  assert.equal(sqlMod.splitTopLevel(tokenize('a; b, c').tokens.filter((x) => x.kind !== 'space'), ';').length, 2)
})
