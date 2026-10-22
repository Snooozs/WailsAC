// Slow (about ten minutes): every change of mutation-list.mjs must make at least one test fail. Run on its own:
//   node --no-warnings --test ideas/idea_022_redis-oracle/test/mutations.test.mjs        (MUTATION_ONLY="file|name;file|name" for a subset)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MUTATIONS } from './mutation-list.mjs'
import { runMutations } from './mutation-run.mjs'
import { redisAvailable } from './support.mjs'

test(`every one of ${MUTATIONS.length} deliberate breaks of the Redis code is caught by the real-Redis tests`, { skip: !redisAvailable() && 'no local redis-server', timeout: 3_600_000 }, () => {
  const only = process.env.MUTATION_ONLY ? new Set(process.env.MUTATION_ONLY.split(';')) : undefined
  const { survivors } = runMutations({ only })
  assert.deepEqual(survivors, [], `mutations that no test noticed: ${survivors.join('; ')}`)
})
