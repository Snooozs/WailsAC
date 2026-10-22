// The contract reader is broken on purpose in temporary copies of src/, and the other tests must fail against each copy.
// (The command line tool imports src/ directly and is not part of this run.)
import { test } from 'node:test'
import { runMutations } from './mutation-run.mjs'
import { MUTATIONS } from './mutation-list.mjs'

const files = ['parsers', 'reads', 'contract', 'report', 'input', 'repo', 'real'].map((n) => new URL(`./${n}.test.mjs`, import.meta.url).pathname)

test(`every one of ${MUTATIONS.length} deliberate breaks of the environment contract reader is caught by the other tests`, { timeout: 7_200_000 }, async () => {
  await runMutations(MUTATIONS, files, 'contract tests')
})
