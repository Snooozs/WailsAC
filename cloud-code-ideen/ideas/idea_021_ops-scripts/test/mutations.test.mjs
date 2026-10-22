// Each ops script is broken on purpose in a temporary copy (one change each), and the sandbox tests of that script must fail.
import { test } from 'node:test'
import { runMutations } from './mutation-run.mjs'
import { MUTATIONS } from './mutation-list.mjs'

test(`every one of ${MUTATIONS.length} deliberate breaks of the four ops scripts is caught by their sandbox tests`, { timeout: 7_200_000 }, async () => {
  await runMutations(MUTATIONS, 'ops script tests')
})
