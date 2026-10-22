import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHost, scriptText } from '../src/host.mjs'

const WEBHOOK = 'https://discord.example/api/webhooks/2/made-up'
const INGRESS = 'https://ingress.wailsac.eu/readyz'
const INGRESS_LOCAL = 'http://127.0.0.1:3002/readyz'
const API = 'https://api.wailsac.eu/healthz'
const SITE = 'https://wailsac.eu/'

/** A host in which the uptime check can be run any number of times, with the world (`down`, `fail`) changed between runs. */
function world(extra = {}) {
  const h = createHost({ webhook: WEBHOOK, down: [], ...extra })
  const state = join(h.dir, 'state')
  const envFile = join(h.dir, 'env.production')
  writeFileSync(envFile, `DISCORD_WEBHOOK_SERVER="${WEBHOOK}"\n`)
  const api = {
    h, state,
    stateOf: (name) => (existsSync(join(state, name)) ? readFileSync(join(state, name), 'utf8').trim() : null),
    set: (patch) => h.setFixture({ ...h.fixture(), ...patch }),
    run: (env = {}) => h.run(scriptText('uptime-check.sh'), { env: { ENV_FILE: envFile, STATE_DIR: state, ...env } }),
    webhooks: () => (h.fixture().log ?? []).filter((l) => l.kind === 'webhook').map((l) => l.value),
    embed: (i = -1) => api.webhooks().at(i).embeds[0],
  }
  return api
}

test('everything up: no message, a state of "0 0 0" for each check', async () => {
  const w = world()
  try {
    const r = await w.run()
    assert.equal(r.code, 0, r.stderr)
    assert.deepEqual(w.webhooks(), [])
    for (const name of ['Ingress', 'API', 'Website']) assert.equal(w.stateOf(name), '0 0 0')
  } finally { w.h.cleanup() }
})

test('one failed check is only counted; the second in a row raises one alarm with @everyone; later checks stay quiet', async () => {
  const w = world()
  try {
    w.set({ down: [INGRESS] })
    await w.run()
    assert.deepEqual(w.webhooks(), [])
    assert.match(w.stateOf('Ingress'), /^1 [1-9]\d{9} 0$/)
    await w.run()
    assert.equal(w.webhooks().length, 1)
    const hook = w.webhooks()[0]
    assert.equal(hook.content, '@everyone')
    assert.equal(hook.embeds[0].title, 'Ingress is DOWN')
    assert.equal(hook.embeds[0].color, 15548997)
    assert.match(w.stateOf('Ingress'), /^2 [1-9]\d{9} 1$/)
    await w.run(); await w.run()
    assert.equal(w.webhooks().length, 1, 'no repeat while it stays down')
    assert.match(w.stateOf('Ingress'), /^4 \d+ 1$/)
  } finally { w.h.cleanup() }
})

test('the alarm says what failed, whether the container answers locally, and what an ingress outage costs', async () => {
  const w = world()
  try {
    w.set({ down: [INGRESS] })
    await w.run(); await w.run()
    const description = w.embed().description
    assert.match(description, new RegExp(`^${INGRESS.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} failed 2 checks in a row: curl: \\(22\\) The requested URL returned error: 503`))
    assert.match(description, /\nContainer answers locally, so the problem is Cloudflare or Apache\.\nCustomer servers drop all players after 2 minutes without the ingress\.$/)
    w.set({ down: [INGRESS, INGRESS_LOCAL], log: [] })
    mkdirSync(w.state, { recursive: true }); writeFileSync(join(w.state, 'Ingress'), '0 0 0\n')
    await w.run(); await w.run()
    assert.match(w.embed().description, /\nContainer does not answer locally either\.\nCustomer servers drop all players/)
  } finally { w.h.cleanup() }
})

test('the API and the website have no local address to ask and no ingress sentence', async () => {
  const w = world()
  try {
    w.set({ down: [API, SITE] })
    await w.run(); await w.run()
    assert.deepEqual(w.webhooks().map((x) => x.embeds[0].title).sort(), ['API is DOWN', 'Website is DOWN'])
    for (const x of w.webhooks()) assert.ok(!/locally|drop all players/.test(x.embeds[0].description))
  } finally { w.h.cleanup() }
})

test('recovery posts "back up" without a mention, with the minutes down rounded up, and resets the state', async () => {
  const w = world()
  try {
    mkdirSync(w.state, { recursive: true })
    writeFileSync(join(w.state, 'Ingress'), `7 ${Math.floor(Date.now() / 1000) - 601} 1\n`)
    await w.run()
    assert.equal(w.webhooks().length, 1)
    const hook = w.webhooks()[0]
    assert.equal(hook.content, '')
    assert.equal(hook.embeds[0].title, 'Ingress is back up')
    assert.equal(hook.embeds[0].color, 3066993)
    assert.match(hook.embeds[0].description, /is reachable again after ~11 min\.$/)
    assert.equal(w.stateOf('Ingress'), '0 0 0')
  } finally { w.h.cleanup() }
})

test('an endpoint that answers with an HTTP error counts as down', async () => {
  const w = world()
  try { w.set({ http500: [API] }); await w.run(); await w.run(); assert.equal(w.webhooks().length, 1); assert.match(w.embed().description, /error: 500/) } finally { w.h.cleanup() }
})

test('the start of an outage is noted once and kept while it lasts', async () => {
  const w = world()
  try {
    mkdirSync(w.state, { recursive: true })
    const started = Math.floor(Date.now() / 1000) - 600
    writeFileSync(join(w.state, 'API'), `1 ${started} 0\n`)
    w.set({ down: [API] })
    await w.run()
    assert.equal(w.stateOf('API'), `2 ${started} 1`)
    await w.run()
    assert.equal(w.stateOf('API'), `3 ${started} 1`)
  } finally { w.h.cleanup() }
})

test('a single failure followed by success is forgotten without a message', async () => {
  const w = world()
  try {
    w.set({ down: [API] }); await w.run()
    w.set({ down: [] }); await w.run()
    assert.deepEqual(w.webhooks(), [])
    assert.equal(w.stateOf('API'), '0 0 0')
  } finally { w.h.cleanup() }
})

test('when the webhook refuses the alarm, the next run tries again; when it refuses "back up", the state is kept so that it is retried', async () => {
  const w = world()
  try {
    w.set({ down: [SITE], fail: { webhook: true } })
    await w.run(); await w.run()
    assert.deepEqual(w.webhooks(), [])
    assert.match(w.stateOf('Website'), /^2 \d+ 0$/, 'not marked as alerted')
    w.set({ fail: {} })
    await w.run()
    assert.equal(w.webhooks().length, 1, 'the alarm goes out on the next run')
    w.set({ down: [], fail: { webhook: true } })
    await w.run()
    assert.match(w.stateOf('Website'), /^3 \d+ 1$/, 'still "alerted": the recovery message is owed')
    w.set({ fail: {} })
    await w.run()
    assert.equal(w.webhooks().length, 2)
    assert.equal(w.stateOf('Website'), '0 0 0')
  } finally { w.h.cleanup() }
})

test('FAIL_THRESHOLD=1 alarms on the first failure, 3 on the third', async () => {
  const one = world()
  try { one.set({ down: [API] }); await one.run({ FAIL_THRESHOLD: '1' }); assert.equal(one.webhooks().length, 1) } finally { one.h.cleanup() }
  const three = world()
  try { three.set({ down: [API] }); await three.run({ FAIL_THRESHOLD: '3' }); await three.run({ FAIL_THRESHOLD: '3' }); assert.equal(three.webhooks().length, 0); await three.run({ FAIL_THRESHOLD: '3' }); assert.equal(three.webhooks().length, 1) } finally { three.h.cleanup() }
})

test('checks are independent: one endpoint down does not touch the state of the others', async () => {
  const w = world()
  try {
    w.set({ down: [API] }); await w.run(); await w.run()
    assert.equal(w.stateOf('Ingress'), '0 0 0'); assert.equal(w.stateOf('Website'), '0 0 0')
    assert.match(w.stateOf('API'), /^2 \d+ 1$/)
  } finally { w.h.cleanup() }
})

test('a missing webhook in the env file is an error that names the file', async () => {
  const w = world()
  try {
    writeFileSync(join(w.h.dir, 'env.production'), 'OTHER=1\n')
    const r = await w.run()
    assert.equal(r.code, 1)
    assert.match(r.stderr, /DISCORD_WEBHOOK_SERVER missing in .*env\.production/)
    assert.equal(w.stateOf('Ingress'), null)
  } finally { w.h.cleanup() }
})

test('KNOWN LIMIT: the check runs on the host it watches (stated in the script): a dead host sends nothing', async () => {
  assert.match(scriptText('uptime-check.sh'), /a dead host sends nothing/)
})
