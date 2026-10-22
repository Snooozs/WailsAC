// Slow (about a minute): every change of mutation-list.mjs must make at least one test fail. Run on its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MUTATIONS } from './mutation-list.mjs'
import { runMutations } from './mutation-run.mjs'

test(`every one of ${MUTATIONS.length} deliberate breaks of the gate runner is caught`, { timeout: 1_800_000 }, () => {
  assert.deepEqual(runMutations(), [])
})
