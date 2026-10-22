// Every rule and every parse path is broken on purpose in a temporary copy of src/, and the other tests must fail
// against it. A mutation nobody notices means a test is missing or the code is dead. The PostgreSQL oracle tests are not
// part of this run (they take a minute each); what only they can see is the lock table, which classify.test.mjs pins.
import { test } from 'node:test'
import { runMutations } from './mutation-run.mjs'
import { MUTATIONS } from './mutation-list.mjs'

const files = ['split', 'classify', 'rules', 'cli', 'preflight'].map((n) => new URL(`./${n}.test.mjs`, import.meta.url).pathname)

test(`every one of ${MUTATIONS.length} deliberate breaks of the migration linter is caught by the other tests`, { timeout: 3_600_000 }, async () => {
  await runMutations(MUTATIONS, files, 'fast tests')
})
