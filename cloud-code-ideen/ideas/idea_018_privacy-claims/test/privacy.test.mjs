import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fingerprint, itemsOf, textOf } from './load.mjs'

const sections = [
  { title: '1. First', items: ['one a', 'one b'] },
  { title: '2. Second', items: ['two a'] },
  { title: '10. Tenth', items: ['ten a'] },
]

test('sentences get the id section.position, taken from the number in the title', () => {
  assert.deepEqual(itemsOf(sections).map((i) => [i.id, i.section, i.index, i.text]), [['1.1', 1, 1, 'one a'], ['1.2', 1, 2, 'one b'], ['2.1', 2, 1, 'two a'], ['10.1', 10, 1, 'ten a']])
  assert.deepEqual(itemsOf([{ title: 'No number', items: ['x'] }, { title: 'Also none', items: ['y', 'z'] }]).map((i) => i.id), ['1.1', '2.1', '2.2'], 'a title without a number falls back to its position')
  assert.deepEqual(itemsOf([{ title: 'Annex 5. Not a section number', items: ['x'] }, { title: 'Part 3.1 intro', items: ['y'] }]).map((i) => i.id), ['1.1', '2.1'], 'only a number at the very start of the title counts')
  assert.deepEqual(itemsOf([]), [])
})

test('a fingerprint changes with the words and not with the spacing', () => {
  assert.equal(fingerprint('We keep it.'), fingerprint('  We   keep\n it.  '))
  assert.notEqual(fingerprint('We keep it.'), fingerprint('We keep it'))
  assert.notEqual(fingerprint('We keep it.'), fingerprint('we keep it.'))
  assert.match(fingerprint('x'), /^[0-9a-f]{12}$/)
  const [a, b] = itemsOf(sections)
  assert.notEqual(a.fp, b.fp)
  assert.equal(a.fp, fingerprint('one a'))
})

test('textOf takes one sentence by id, a whole section by "n.", or several', () => {
  const items = itemsOf(sections)
  assert.equal(textOf(items, '1.2'), 'one b')
  assert.equal(textOf(items, '1.'), 'one a\none b')
  assert.equal(textOf(items, '1.', '2.1'), 'one a\none b\ntwo a')
  assert.equal(textOf(items, '1'), '', 'a bare number is neither an id nor a section')
  assert.equal(textOf(items, '10.'), 'ten a', '"1." must not also pick up section 10')
  assert.equal(textOf(items, '3.'), '')
  assert.equal(textOf(items), '')
})
