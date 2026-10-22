import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evidenceFor, fsRepo, isTestFile, lineOf, memoryRepo } from './load.mjs'

test('lineOf is the 1-based line of the first match, and 0 when there is none', () => {
  const text = 'a\nb needle\nc\nneedle'
  assert.equal(lineOf(text, /needle/), 2)
  assert.equal(lineOf(text, /^needle/m), 4)
  assert.equal(lineOf(text, /absent/), 0)
  assert.equal(lineOf('needle', /needle/), 1)
  assert.equal(lineOf('', /x/), 0)
})

test('evidence names the file and the line and shows the line trimmed and cut', () => {
  const e = evidenceFor('f.ts', 'x\n    const a = 1;   \ny', /const a/)
  assert.deepEqual(e, { file: 'f.ts', line: 2, text: 'const a = 1;' })
  assert.equal(evidenceFor('f.ts', 'x', /y/), null)
  assert.equal(evidenceFor('f.ts', `${'z'.repeat(300)}`, /z/).text.length, 160)
})

test('test files are told apart by their name', () => {
  for (const name of ['a.test.ts', 'a.spec.js', 'dir/a.test.mjs', 'x.test.tsx']) assert.equal(isTestFile(name), true, name)
  for (const name of ['a.ts', 'attest.ts', 'a.test.json', 'a.tests.ts', 'testing.js']) assert.equal(isTestFile(name), false, name)
})

test('a repository made of strings reads, lists below a directory by extension, and leaves tests out', () => {
  const repo = memoryRepo({ 'a/x.ts': '1', 'a/y.js': '2', 'a/z.md': '3', 'a/x.test.ts': '4', 'ab/x.ts': '5', 'a/sub/q.ts': '6' })
  assert.equal(repo.read('a/x.ts'), '1')
  assert.equal(repo.read('nope'), null)
  assert.deepEqual(repo.list('a', ['.ts']), ['a/sub/q.ts', 'a/x.ts'])
  assert.deepEqual(repo.list('a/', ['.ts', '.js']), ['a/sub/q.ts', 'a/x.ts', 'a/y.js'])
  assert.deepEqual(repo.list('b', ['.ts']), [])
})

test('the file system repository does the same on real files and skips dependency, build and test directories', () => {
  const dir = mkdtempSync(join(tmpdir(), 'privacy-repo-'))
  try {
    for (const path of ['src/a.ts', 'src/b.test.ts', 'src/node_modules/m.ts', 'src/dist/d.ts', 'src/test/t.ts', 'src/tests/t2.ts', 'src/__tests__/t3.ts', 'src/sub/c.js', 'src/readme.md', 'src/a.ts.bak', 'src/b.tsx.orig']) {
      mkdirSync(join(dir, path, '..'), { recursive: true })
      writeFileSync(join(dir, path), path)
    }
    const repo = fsRepo(dir)
    assert.deepEqual(repo.list('src', ['.ts', '.js']), ['src/a.ts', 'src/sub/c.js'])
    assert.equal(repo.read('src/a.ts'), 'src/a.ts')
    assert.equal(repo.read('src/missing.ts'), null)
    assert.deepEqual(repo.list('nowhere', ['.ts']), [])
    assert.deepEqual(repo.list('src/', ['.md']), ['src/readme.md'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the file system listing is sorted whatever order the file system answers in', () => {
  const dir = mkdtempSync(join(tmpdir(), 'privacy-repo-order-'))
  try {
    const letters = 'zyxwvutsrqponmlkjihgfedcba'.split('')
    for (const letter of letters) { mkdirSync(join(dir, `src/${letter}`), { recursive: true }); writeFileSync(join(dir, `src/${letter}/f.ts`), letter) }
    for (const letter of letters) writeFileSync(join(dir, `src/${letter}.ts`), letter)
    const listed = fsRepo(dir).list('src', ['.ts'])
    assert.equal(listed.length, 52)
    assert.deepEqual(listed, [...listed].sort())
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
