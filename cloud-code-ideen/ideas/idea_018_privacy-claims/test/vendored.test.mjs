import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const here = new URL('../src/prisma-schema.ts', import.meta.url)
const original = new URL('../../idea_017_schema-drift/src/prisma-schema.ts', import.meta.url)

test('the schema parser here is byte for byte the one of idea_017 (it is copied so this idea stands alone)', { skip: !existsSync(original) && 'idea_017 is not there' }, () => {
  assert.equal(readFileSync(here, 'utf8'), readFileSync(original, 'utf8'))
})
