import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InputError, PATHS, SERVICES, memoryRepo, readInput } from './load.mjs'
import { BOT_EXAMPLE, COMPOSE, EXAMPLE, FILES } from './fixtures.mjs'

test('readInput: compose, example, bot example and the Dockerfiles of the three compose services', () => {
  const { input, notes } = readInput(memoryRepo(FILES))
  assert.deepEqual(Object.keys(input.compose.services), ['postgres', 'server', 'ingress-api', 'web'])
  assert.deepEqual(input.example.map((e) => e.name), ['POSTGRES_PASSWORD', 'DATABASE_URL', 'SECRET_KEY', 'API_URL'])
  assert.deepEqual(input.botExample.map((e) => `${e.name}:${e.commented}`), ['DISCORD_TOKEN:false', 'TICKET_LIMIT:true'])
  assert.deepEqual(Object.keys(input.dockerfiles), SERVICES.filter((s) => s.dockerfile).map((s) => s.dockerfile))
  assert.deepEqual(input.dockerfiles['Panel/apps/web/Dockerfile'], { env: { NODE_ENV: 'production' }, args: ['NEXT_PUBLIC_API_URL'] })
  assert.deepEqual(notes, [])
  assert.equal(input.repo.read(PATHS.example), EXAMPLE)
})

test('readInput: the notes of the compose parser come back, so an unreadable line is not silent', () => {
  const { notes } = readInput(memoryRepo({ ...FILES, [PATHS.compose]: COMPOSE.replace('PORT: "3000"', '??? odd') }))
  assert.equal(notes.length, 1)
  assert.match(notes[0], /not understood/)
})

test('readInput: a missing Dockerfile or bot example is empty, a missing compose file or example is an error naming the file', () => {
  const without = { ...FILES }
  delete without['Panel/apps/web/Dockerfile']
  delete without['discord-bot/.env.example']
  const { input } = readInput(memoryRepo(without))
  assert.deepEqual(input.dockerfiles['Panel/apps/web/Dockerfile'], { env: {}, args: [] })
  assert.deepEqual(input.botExample, [])
  const noCompose = { ...FILES }
  delete noCompose[PATHS.compose]
  assert.throws(() => readInput(memoryRepo(noCompose)), (e) => e instanceof InputError && e.message === `cannot read ${PATHS.compose}`)
  const noExample = { ...FILES }
  delete noExample[PATHS.example]
  assert.throws(() => readInput(memoryRepo(noExample)), (e) => e instanceof InputError && e.message === `cannot read ${PATHS.example}`)
  assert.equal(new InputError('x') instanceof Error, true)
})

test('readInput: a compose file without services is an error that says why', () => {
  assert.throws(() => readInput(memoryRepo({ ...FILES, [PATHS.compose]: 'version: 3\n' })), (e) => e instanceof InputError && e.message === `${PATHS.compose} has no services I can read: no \`services:\` block found`)
  assert.throws(() => readInput(memoryRepo({ ...FILES, [PATHS.compose]: 'services:\n' })), (e) => e instanceof InputError && /has no services I can read: $/.test(e.message))
  assert.equal(BOT_EXAMPLE.includes('DISCORD_TOKEN'), true)
})
