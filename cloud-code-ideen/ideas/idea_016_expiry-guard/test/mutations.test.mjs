// The expiry rules and the notice planner are broken on purpose in temporary copies of src/ and proposal/, and the other tests
// must fail against each copy. A mutation nobody notices means a test is missing or the code is dead. The Chromium test is
// not part of this run (it reads the real src/ through strip-ts).
import { test } from 'node:test'
import { runMutations } from './mutation-run.mjs'
import { MUTATIONS } from './mutation-list.mjs'

const names = ['expiry', 'notices', 'consistency', 'proposal']
const files = names.map((n) => new URL(`./${n}.test.mjs`, import.meta.url).pathname)

test(`every one of ${MUTATIONS.length} deliberate breaks of the expiry guard is caught by the other tests`, { timeout: 3_600_000 }, async () => {
  await runMutations(MUTATIONS, files, 'tests')
})
