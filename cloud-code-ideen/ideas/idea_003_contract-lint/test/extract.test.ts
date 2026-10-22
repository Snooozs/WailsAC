import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blankComments, blockAfter, bracketBlock, numberAfter, quotedStrings, topLevelKeys, setDiff } from '../src/extract.ts'

test('comments are blanked but strings that look like comments survive', () => {
  const js = blankComments(`const a = 'http://x'; // trailing 'quote'\n/* block ' */ const b = "//";`, 'js')
  assert.ok(js.includes("'http://x'"))
  assert.ok(js.includes('"//"'))
  assert.ok(!js.includes('trailing'))
  const lua = blankComments(`local s = "a -- b" -- comment 'x'\nlocal t = 1 --[[ multi\nline ]] local u = 2`, 'lua')
  assert.ok(lua.includes('"a -- b"'))
  assert.ok(!lua.includes('comment'))
  assert.ok(lua.includes('local u = 2'))
  assert.equal(js.length, `const a = 'http://x'; // trailing 'quote'\n/* block ' */ const b = "//";`.length)
})

test('bracket blocks respect strings and nesting', () => {
  const clean = "x = { a = '}', b = { c = 1 }, d = \"{\" } tail"
  assert.equal(bracketBlock(clean, clean.indexOf('{')), " a = '}', b = { c = 1 }, d = \"{\" ")
  assert.equal(bracketBlock('( unbalanced', 0), null)
})

test('blockAfter finds a Set literal and ignores commented-out entries', () => {
  const src = `const S = new Set([\n  'a',\n  // 'hidden',\n  'b', /* 'c' */\n]);`
  assert.deepEqual(quotedStrings(blockAfter(src, /const S\s*=\s*new Set\(\s*\[/, 'js', '[') ?? ''), ['a', 'b'])
  assert.equal(blockAfter(src, /const MISSING\s*=/, 'js'), null)
})

test('topLevelKeys ignores nested keys, comments and prose', () => {
  const js = blockAfter(`const K = Object.freeze({\n  one: Object.freeze({ nested: 1 }),\n  // fake: 2\n  'two': 2,\n  three: [1, { deep: 3 }],\n});`, /const K\s*=\s*Object\.freeze\(\s*\{/, 'js', '{') ?? ''
  assert.deepEqual(topLevelKeys(js, 'js'), ['one', 'two', 'three'])
  const lua = blockAfter(`local T = {\n  a = function(x)\n    local inner = { z = 1 }\n    return x\n  end,\n  b = 2,\n  ['c'] = 3,\n}`, /local T\s*=\s*\{/, 'lua', '{') ?? ''
  assert.deepEqual(topLevelKeys(lua, 'lua'), ['a', 'b', 'c'])
})

test('numberAfter accepts plain products only', () => {
  assert.equal(numberAfter('const N = 24 * 1024 * 1024;', /const N\s*=\s*([^;]+);/, 'js'), 25165824)
  assert.equal(numberAfter('const N = 2 ** 10;', /const N\s*=\s*([^;]+);/, 'js'), null)
  assert.equal(numberAfter('const N = compute();', /const N\s*=\s*([^;]+);/, 'js'), null)
})

test('setDiff is order independent and deduplicates', () => {
  assert.deepEqual(setDiff(['b', 'a', 'a'], ['c']), ['a', 'b'])
})
