// The parser, the mapping, the comparison and the report are broken on purpose in temporary copies of src/, and the other
// tests must fail against each copy. The PostgreSQL tests are not part of this run (mutations-pg.test.mjs breaks the parts
// only they can see: the catalog query, the replay and the orchestration).
import { test } from 'node:test'
import { runMutations } from './mutation-run.mjs'
import { MUTATIONS } from './mutation-list.mjs'

const files = ['parse', 'expected', 'diff', 'report'].map((n) => new URL(`./${n}.test.mjs`, import.meta.url).pathname)

test(`every one of ${MUTATIONS.length} deliberate breaks of the schema drift tool is caught by the pure tests`, { timeout: 3_600_000 }, async () => {
  await runMutations(MUTATIONS, files, 'pure tests')
})
