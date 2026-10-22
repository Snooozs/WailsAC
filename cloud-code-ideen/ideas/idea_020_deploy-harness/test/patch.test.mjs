// The script under test is the committed one with two host paths replaced. This test is the proof; it never runs on a mutated copy.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PATCHES, SCRIPT_PATH, patchedScript } from '../src/sandbox.mjs'

test('the sandbox runs the committed deploy script; exactly two lines differ', () => {
  const original = readFileSync(SCRIPT_PATH, 'utf8').split('\n')
  const patched = patchedScript(readFileSync(SCRIPT_PATH, 'utf8')).split('\n')
  assert.equal(patched.length, original.length)
  const differing = original.map((line, i) => [line, patched[i]]).filter(([a, b]) => a !== b)
  assert.equal(differing.length, PATCHES.length)
  assert.deepEqual(differing.map(([a]) => a.trim()), ['ROOT=/srv/wails-panel', '/root/wails-deploy/*) ;;'])
  assert.deepEqual(differing.map(([, b]) => b.trim()), ['ROOT="${SANDBOX_ROOT:?}"', '"$SANDBOX_DEPLOY"/*) ;;'])
})

test('a patch that matches nothing, or twice, is an error and not a silent no-op', () => {
  assert.throws(() => patchedScript('nothing here'), /occurs 0 times/)
  assert.throws(() => patchedScript('ROOT=/srv/wails-panel\n  /root/wails-deploy/*) ;;\n', [['ROOT', 'x']]), /occurs \d+ times/)
})

test('the committed script is not the one the sandbox changes: reading it leaves it as it was', () => {
  const before = readFileSync(SCRIPT_PATH, 'utf8')
  patchedScript(before)
  assert.equal(readFileSync(SCRIPT_PATH, 'utf8'), before)
  assert.ok(before.includes('ROOT=/srv/wails-panel'))
})
