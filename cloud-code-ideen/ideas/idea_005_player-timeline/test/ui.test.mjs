import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../../tools/serve.mjs'
import { launchChromium } from '../../../tools/browser.mjs'
import { stripDirectory } from '../../../tools/strip-ts.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const workspace = resolve(here, '../../..')
const shots = join(workspace, 'reports', 'idea_005')

test('web prototype: timeline, filters, viewer redaction, failure state (real Chromium)', async (t) => {
  stripDirectory(join(here, '../src'), join(here, '../web/dist'))
  const launched = await launchChromium()
  if (launched.skip) return t.skip(launched.skip)
  const { browser } = launched
  const server = await startServer(workspace)
  const errors = []
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    const url = `http://127.0.0.1:${server.port}/ideas/idea_005_player-timeline/web/index.html`
    await page.goto(url)
    await page.waitForSelector('.session')
    mkdirSync(shots, { recursive: true })

    // admin: reason visible, beta caution on the first ban, session grouping, evasion hint
    assert.equal(await page.locator('section.session').count(), 6)
    assert.match(await page.textContent('[data-id="ban:ban_1"]'), /bullet proof active/)
    assert.match(await page.textContent('[data-id="ban:ban_1"]'), /Beta detection/)
    assert.match(await page.textContent('[data-id="ban:ban_1"]'), /first seen after this ban/)
    assert.match(await page.textContent('[data-id="ban:ban_2"]'), /31 min into the session/)
    assert.match(await page.textContent('[data-id="ban:ban_2"] time'), /^2026-10-18 21:31Z$/, 'times keep their minutes')
    assert.match(await page.textContent('section.session[data-id="s5"] > button.head'), /2026-10-18 21:00Z → 2026-10-18 21:31Z/)
    assert.match(await page.textContent('[data-id="ban:ban_2"]'), /vertical-rate 31\.2/)
    await page.screenshot({ path: join(shots, 'desktop-admin.png'), fullPage: true })

    // filters
    await page.click('button[data-kind="log"]')
    assert.equal(await page.locator('.event[data-kind="log"]').count(), 0)
    assert.equal(await page.getAttribute('button[data-kind="log"]', 'aria-pressed'), 'false')
    await page.click('button[data-kind="log"]')
    await page.selectOption('#severity', 'detection')
    assert.deepEqual(await page.locator('.event[data-kind="log"]').evaluateAll((n) => n.map((x) => x.dataset.severity).sort()), ['critical', 'detection', 'detection'])
    await page.selectOption('#severity', 'all')

    // collapse a session with the keyboard
    const head = page.locator('section.session[data-id="s5"] > button.head')
    await head.focus()
    await page.keyboard.press('Enter')
    assert.equal(await page.getAttribute('section.session[data-id="s5"]', 'data-collapsed'), 'true')
    assert.equal(await head.getAttribute('aria-expanded'), 'false')
    await page.keyboard.press('Enter')

    // member: the production serializers redacted reason and detection details, nothing re-appears
    await page.click('#as-member')
    await page.waitForFunction(() => !document.body.textContent.includes('bullet proof active'))
    const body = await page.textContent('body')
    for (const secret of ['bullet proof active', 'vertical rate', 'vertical-rate', 'proof flags changed']) assert.ok(!body.includes(secret), `leaked ${secret}`)
    assert.match(await page.textContent('[data-id="ban:ban_2"]'), /Reason hidden for your role/)
    assert.equal(await page.locator('.event[data-kind="audit"]').count(), 0)
    await page.screenshot({ path: join(shots, 'desktop-member.png'), fullPage: true })

    // a failed load shows an error, not an empty page
    await page.route('**/fixtures/player-admin.json', (route) => route.fulfill({ status: 500, body: 'boom' }))
    await page.click('#as-admin')
    await page.waitForSelector('#load-error')
    assert.match(await page.textContent('#load-error'), /could not be loaded: HTTP 500/)
    await page.unroute('**/fixtures/player-admin.json')

    // narrow screen
    await page.setViewportSize({ width: 375, height: 900 })
    await page.click('#as-admin')
    await page.waitForSelector('.session')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow <= 0, `horizontal overflow at 375px: ${overflow}px`)
    await page.screenshot({ path: join(shots, 'mobile-admin.png'), fullPage: true })
    assert.deepEqual(errors.filter((e) => !/status of 500|Failed to load resource/.test(e)), [])
  } finally {
    await browser.close()
    await server.close()
  }
})
