// The status file the deploy script writes, read by the page Apache shows while the site is down: the shell and the page's JavaScript
// are two files written by hand that have to agree on field names, units and the meaning of "active". Here the real script writes the
// file mid-deploy (in the sandbox) and the real page (Panel/maintenance/index.html) is opened in Chromium on it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSandbox } from '../src/sandbox.mjs'
import { launchChromium } from '../../../tools/browser.mjs'

const PAGE = readFileSync(new URL('../../../../Panel/maintenance/index.html', import.meta.url), 'utf8')
const launched = await launchChromium()
const skip = launched.skip

/** Runs a deploy until the stand-in holds a call, hands over the status file as it is at that moment, then ends the deploy. */
async function statusDuring({ services, hold }) {
  const sb = createSandbox()
  try {
    const running = sb.run({ services, env: { ...hold, FAKE_HOLD_SECS: '3' } })
    for (let i = 0; i < 500 && !existsSync(join(sb.dir, 'held')); i++) await new Promise((r) => setTimeout(r, 20))
    const file = join(sb.root, 'maintenance', 'status.json')
    assert.ok(existsSync(file), 'the script wrote a status file')
    const raw = readFileSync(file, 'utf8')
    await running
    return raw
  } finally { sb.cleanup() }
}

function site(state) {
  const server = createServer((req, res) => {
    if (req.url.startsWith('/__maintenance/status.json')) {
      if (state.status === null) { res.writeHead(404).end('gone'); return }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(state.status)
    } else if (req.url === '/' || req.url.startsWith('/?')) res.writeHead(state.pageStatus ?? 200, { 'content-type': 'text/html' }).end(PAGE)
    else res.writeHead(404).end()
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((r) => server.close(r)) })))
}

async function open(state) {
  const web = await site(state)
  const page = await launched.browser.newPage()
  await page.goto(web.url)
  await page.waitForFunction(() => document.querySelectorAll('#steps li').length > 0, null, { timeout: 8000 })
  return { page, web, close: async () => { await page.close(); await web.close() } }
}

const text = (page, selector) => page.locator(selector).textContent()
const steps = (page) => page.locator('#steps li').evaluateAll((items) => items.map((li) => ({ cls: li.className, label: li.querySelector('.t').textContent, time: li.querySelector('.time').textContent })))

test('a full deploy in the swap step: the page lists both steps, the swap is active, the estimate is the sum of what is left, the ingress is "reconnecting"', { skip }, async () => {
  const raw = await statusDuring({ hold: { FAKE_HOLD_ON: '--force-recreate' } })
  const data = JSON.parse(raw)
  assert.deepEqual(data.steps.map((s) => s.id), ['swap', 'health'])
  assert.ok(Number.isInteger(data.steps[0].startedAt) && data.steps[0].startedAt > 1_700_000_000, 'startedAt is epoch seconds')
  const { page, close } = await open({ status: raw })
  try {
    assert.deepEqual((await steps(page)).map((s) => [s.cls, s.label, s.time]), [['active', 'Swapping in the new version', 'now'], ['', 'Health check', '']])
    const eta = await text(page, '#eta')
    assert.match(eta, /^0:[0-5]\d$/)
    const seconds = Number(eta.slice(2))
    assert.ok(seconds >= 25 && seconds <= 35, `the estimate (15 s swap + 20 s health, a few spent) is ${eta}`)
    assert.equal(await text(page, '#svcWeb'), 'updating')
    assert.equal(await text(page, '#svcApi'), 'updating')
    assert.equal(await text(page, '#svcGame'), 'reconnecting')
    assert.match(await text(page, '#gameNote'), /reconnect by themselves and keep their players for two minutes/)
    assert.ok(await page.locator('#over').isHidden())
  } finally { await close() }
})

test('in the health step the swap shows its duration, the health check is active and the panel API is online again', { skip }, async () => {
  const raw = await statusDuring({ hold: { FAKE_HOLD_URL: 'http://127.0.0.1:3001/' } })
  const data = JSON.parse(raw)
  assert.ok(data.steps[0].finishedAt >= data.steps[0].startedAt && data.steps[1].startedAt > 0 && data.steps[1].finishedAt === undefined)
  const { page, close } = await open({ status: raw })
  try {
    const list = await steps(page)
    assert.deepEqual(list.map((s) => s.cls), ['done', 'active'])
    assert.match(list[0].time, /^\d+s$/)
    assert.equal(list[1].time, 'now')
    assert.equal(await text(page, '#svcApi'), 'online')
    assert.equal(await text(page, '#svcWeb'), 'updating')
    assert.match(await text(page, '#eta'), /^0:[0-2]\d$/)
  } finally { await close() }
})

test('a deploy of only the web service leaves the API and the game servers "online" with the calm note', { skip }, async () => {
  const raw = await statusDuring({ services: 'web', hold: { FAKE_HOLD_ON: '--force-recreate' } })
  assert.deepEqual(JSON.parse(raw).services, ['web'])
  const { page, close } = await open({ status: raw })
  try {
    assert.equal(await text(page, '#svcWeb'), 'updating')
    assert.equal(await text(page, '#svcApi'), 'online')
    assert.equal(await text(page, '#svcGame'), 'online')
    assert.match(await text(page, '#gameNote'), /Your FiveM servers keep running and stay protected/)
  } finally { await close() }
})

test('a step that has run past its estimate shows the "taking longer" line instead of a negative time', { skip }, async () => {
  const stale = JSON.stringify({ release: 'r', services: ['web'], steps: [{ id: 'swap', label: 'Swapping in the new version', expected: 15, startedAt: Math.floor(Date.now() / 1000) - 120 }, { id: 'health', label: 'Health check', expected: 0 }] })
  const { page, close } = await open({ status: stale })
  try {
    assert.equal(await text(page, '#eta'), '0:00')
    assert.ok(await page.locator('#over').isVisible())
  } finally { await close() }
})

test('when the status file is gone and the address answers, the page says it is back', { skip }, async () => {
  const raw = await statusDuring({ hold: { FAKE_HOLD_ON: '--force-recreate' } })
  const state = { status: raw }
  const { page, close } = await open(state)
  try {
    state.status = null
    await page.waitForFunction(() => document.getElementById('title').textContent === 'Done. Welcome back.', null, { timeout: 8000 })
    assert.equal(await text(page, '#chip'), 'Back online')
  } finally { await close() }
})

test('when the status file is gone and the address does not answer, the page says something is off and keeps checking', { skip }, async () => {
  const state = { status: JSON.stringify({ release: 'r', services: ['web'], steps: [{ id: 'swap', label: 'Swap', expected: 15, startedAt: 1 }] }), pageStatus: 200 }
  const { page, close } = await open(state)
  try {
    state.status = null
    state.pageStatus = 502
    await page.waitForFunction(() => document.getElementById('title').textContent === "Something's off. We're on it.", null, { timeout: 8000 })
    assert.equal(await text(page, '#svcWeb'), 'down')
  } finally { await close() }
})

test('step labels from the status file are shown as text, not as markup', { skip }, async () => {
  const hostile = JSON.stringify({ release: 'r', services: [], steps: [{ id: 'swap', label: '<img src=x onerror="window.__pwned=1">', expected: 1, startedAt: Math.floor(Date.now() / 1000) }] })
  const { page, close } = await open({ status: hostile })
  try {
    assert.equal((await steps(page))[0].label, '<img src=x onerror="window.__pwned=1">')
    assert.equal(await page.evaluate(() => window.__pwned), undefined)
  } finally { await close() }
})

test.after(async () => { await launched.browser?.close() })
