// The deploy script is broken on purpose in temporary copies (one change each), and the sandbox tests must fail against each copy.
import { test } from 'node:test'
import { runMutations } from './mutation-run.mjs'
import { MUTATIONS } from './mutation-list.mjs'

const files = ['deploy', 'edge'].map((n) => new URL(`./${n}.test.mjs`, import.meta.url).pathname)

test(`every one of ${MUTATIONS.length} deliberate breaks of deploy-remote.sh is caught by the sandbox tests`, { timeout: 7_200_000 }, async () => {
  await runMutations(MUTATIONS, files, 'deploy tests')
})
