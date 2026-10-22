import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EXTENSIONS, mentionedIn, memoryRepo, readsIn, scanReads } from './load.mjs'

const one = (text) => readsIn('f.ts', text)

test('readsIn: bare, nullish default, falsy default, with the fallback text', () => {
  assert.deepEqual(one('const a = process.env.A'), [{ file: 'f.ts', line: 1, text: 'const a = process.env.A', name: 'A', form: 'bare', fallback: null }])
  assert.equal(one('x = process.env.A ?? "d"')[0].form, 'nullish-default')
  assert.equal(one('x = process.env.A ?? "d"')[0].fallback, '"d"')
  assert.equal(one('x = process.env.A || 3000')[0].form, 'falsy-default')
  assert.equal(one('x = process.env.A || 3000;')[0].fallback, '3000')
  assert.equal(one('x = process.env.A ?? "d", y')[0].fallback, '"d"')
  assert.equal(one('f(process.env.A ?? "d")')[0].fallback, '"d"')
})

test('readsIn: methods between the variable and its fallback do not hide the fallback', () => {
  const r = one('x = process.env.A?.trim() ?? "d"')[0]
  assert.equal(r.form, 'nullish-default')
  assert.equal(r.fallback, '"d"')
  assert.equal(one('x = process.env.A.toLowerCase().trim() || "d"')[0].form, 'falsy-default')
  assert.equal(one('x = process.env.A.length')[0].form, 'bare')
  assert.equal(one('x = process.env.A === "1"')[0].form, 'bare')
  assert.equal(one('x = process.env.A ? 1 : 2')[0].form, 'bare')
})

test('readsIn: spaces around a bracket key or no spaces around the operator change nothing; a property of the value is not a fallback of it', () => {
  assert.deepEqual(one('process.env[ "A" ]').map((r) => r.name), ['A'])
  assert.deepEqual(one("process.env[\t'B'\t] ?? 1").map((r) => `${r.name}:${r.form}`), ['B:nullish-default'])
  const tight = one('x=process.env.A??"d"')[0]
  assert.deepEqual([tight.form, tight.fallback], ['nullish-default', '"d"'])
  assert.equal(one('x = process.env.A.length || 5')[0].form, 'bare')
  assert.equal(one('x = process.env.A.length ?? 5')[0].form, 'bare')
  assert.equal(one('x = process.env.A.trim() || 5')[0].form, 'falsy-default')
})

test('readsIn: the source line and the fallback come back trimmed', () => {
  const r = one('    const a = process.env.A ?? "d"   ;   ')[0]
  assert.equal(r.text, 'const a = process.env.A ?? "d"   ;')
  assert.equal(r.fallback, '"d"')
})

test('readsIn: a fallback longer than 60 characters is cut, a long source line is cut at 160', () => {
  const long = 'y'.repeat(100)
  assert.equal(one(`x = process.env.A ?? "${long}"`)[0].fallback.length, 60)
  assert.equal(one(`const veryLong = ${'z'.repeat(300)} + process.env.A`)[0].text.length, 160)
})

test('readsIn: quoted bracket access is a read of that name, a computed key is dynamic', () => {
  assert.deepEqual(one('process.env["A_B"]').map((r) => r.name), ['A_B'])
  assert.deepEqual(one("process.env['C'] ?? 1").map((r) => `${r.name}:${r.form}`), ['C:nullish-default'])
  assert.deepEqual(one('process.env[name]').map((r) => `${r.name}:${r.form}`), ['<computed>:dynamic'])
  assert.deepEqual(one('process.env[`PREFIX_${n}`]').map((r) => r.form), ['dynamic'])
  assert.deepEqual(one('const env = process.env'), [])
  assert.deepEqual(one('process.envelope.A'), [])
})

test('readsIn: lower case names are not environment variables of this project', () => {
  assert.deepEqual(one('process.env.lower'), [])
  assert.deepEqual(one('process.env.Mixed'), [])
  assert.deepEqual(one('process.env.A_b'), [])
  assert.deepEqual(one('process.env.A1_B2').map((r) => r.name), ['A1_B2'])
})

test('readsIn: line numbers are one-based and right over many lines and several reads per line', () => {
  const text = 'a\nb\nconst x = process.env.A, y = process.env.B ?? 1\n\n\nprocess.env.C\n'
  const reads = one(text)
  assert.deepEqual(reads.map((r) => `${r.name}@${r.line}`), ['A@3', 'B@3', 'C@6'])
  assert.equal(reads[2].text, 'process.env.C')
  assert.equal(reads[0].text, 'const x = process.env.A, y = process.env.B ?? 1')
  assert.equal(one('process.env.A')[0].line, 1)
  assert.equal(one('\nprocess.env.A')[0].line, 2)
  const many = Array.from({ length: 40 }, (_, i) => (i === 33 ? 'process.env.LATE' : `line ${i}`)).join('\n')
  assert.equal(one(many)[0].line, 34)
})

test('readsIn: parameter style reads need their own pattern and do not double count process.env', () => {
  const text = 'function f(env = process.env) {\n  return env.A ?? "x"\n}\nconst g = process.env.B\nconst h = obj.env.C\nconst i = myenv.D\n'
  assert.deepEqual(readsIn('c.js', text).map((r) => r.name), ['B'])
  const params = scanReads(memoryRepo({ 'd/c.js': text, 'd/other.js': 'const a = env.Z\nconst b = process.env.Y\n' }), ['d'], EXTENSIONS, ['d/c.js'])
  assert.deepEqual(params.map((r) => `${r.file}:${r.name}`), ['d/c.js:B', 'd/c.js:A', 'd/other.js:Y'])
  assert.equal(params.find((r) => r.name === 'A').form, 'nullish-default')
  assert.deepEqual(scanReads(memoryRepo({ 'd/c.js': 'env.Mixed + env.UP_low + env.OK' }), ['d'], EXTENSIONS, ['d/c.js']).map((r) => r.name), ['OK'])
})

test('scanReads: walks the given folders and the given extensions only, tests excluded, unreadable files skipped', () => {
  const repo = memoryRepo({
    'a/one.ts': 'process.env.ONE', 'a/sub/two.js': 'process.env.TWO', 'a/three.css': 'process.env.THREE', 'a/four.test.ts': 'process.env.FOUR',
    'b/five.ts': 'process.env.FIVE', 'ab/six.ts': 'process.env.SIX',
  })
  assert.deepEqual(scanReads(repo, ['a'], EXTENSIONS).map((r) => r.name), ['ONE', 'TWO'])
  assert.deepEqual(scanReads(repo, ['a', 'b'], EXTENSIONS).map((r) => r.name), ['ONE', 'TWO', 'FIVE'])
  assert.deepEqual(scanReads(repo, ['a'], ['.css']).map((r) => r.name), ['THREE'])
  assert.deepEqual(scanReads(repo, ['missing'], EXTENSIONS), [])
  const gaps = { read: () => null, list: () => ['x.ts'] }
  assert.deepEqual(scanReads(gaps, ['x'], EXTENSIONS), [])
  const partly = { read: (path) => (path === 'x/a.ts' ? null : 'process.env.LATER'), list: () => ['x/a.ts', 'x/b.ts'] }
  assert.deepEqual(scanReads(partly, ['x'], EXTENSIONS).map((r) => r.file), ['x/b.ts'])
})

test('mentionedIn: a whole word only, with file and line of the first mention', () => {
  const repo = memoryRepo({ 'src/a.ts': 'const SEEN_NOT_X = 1\nconst X_SEEN = 2\nconst a = [\n  NAME, 2]\n', 'src/b.ts': 'NAME\n' })
  assert.deepEqual(mentionedIn(repo, ['src'], EXTENSIONS, 'NAME'), { file: 'src/a.ts', line: 4, text: 'NAME, 2]' })
  assert.equal(mentionedIn(repo, ['src'], EXTENSIONS, 'SEEN'), null)
  assert.equal(mentionedIn(repo, ['src'], EXTENSIONS, 'NOPE'), null)
  assert.equal(mentionedIn(repo, ['elsewhere'], EXTENSIONS, 'NAME'), null)
  assert.equal(mentionedIn(repo, ['src'], EXTENSIONS, 'ME'), null)
  assert.equal(mentionedIn(repo, ['src'], EXTENSIONS, 'NAM'), null)
  assert.deepEqual(mentionedIn(memoryRepo({ 'p/x.ts': 'NAME=1' }), ['p'], EXTENSIONS, 'NAME').line, 1)
  assert.equal(mentionedIn({ read: () => null, list: () => ['x.ts'] }, ['x'], EXTENSIONS, 'NAME'), null)
  const partly = { read: (path) => (path === 'x/a.ts' ? null : '  NAME here'), list: () => ['x/a.ts', 'x/b.ts'] }
  assert.deepEqual(mentionedIn(partly, ['x'], EXTENSIONS, 'NAME'), { file: 'x/b.ts', line: 1, text: 'NAME here' })
})
