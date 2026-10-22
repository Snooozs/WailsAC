import { test } from 'node:test'
import { runMutations } from './mutation-run.mjs'
import { PG_MUTATIONS } from './mutation-list.mjs'
import { postgresAvailable } from '../../../tools/tmp-postgres.mjs'

const files = [new URL('./pg.test.mjs', import.meta.url).pathname]

test(`every one of ${PG_MUTATIONS.length} deliberate breaks of the catalog query, the replay and the orchestration is caught by the PostgreSQL tests`, { skip: !postgresAvailable() && 'no local PostgreSQL server', timeout: 3_600_000 }, async () => {
  await runMutations(PG_MUTATIONS, files, 'PostgreSQL tests', 2)
})
