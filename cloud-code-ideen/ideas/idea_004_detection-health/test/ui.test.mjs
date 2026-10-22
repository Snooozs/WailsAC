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
const shots = join(workspace, 'reports', 'idea_004')

test('web prototype: signals, sorting, filters, fleet view, load failure (real Chromium)', async (t) => {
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
    await page.goto(`http://127.0.0.1:${server.port}/ideas/idea_004_detection-health/web/index.html`)
    await page.waitForSelector('tbody tr')
    mkdirSync(shots, { recursive: true })

    const first = await page.locator('tbody tr').first().getAttribute('data-type')
    assert.equal(first, 'AntiNoCombatDamages', 'the noisy Beta detection is listed first')
    assert.equal(await page.locator('tr[data-type="AntiNoCombatDamages"]').getAttribute('data-attention'), 'review')
    assert.match(await page.textContent('tr[data-type="AntiNoCombatDamages"]'), /Beta/)
    assert.match(await page.textContent('tr[data-type="AntiVehicleModifications"]'), /off/)
    assert.equal(await page.locator('tr[data-type="Manuell"]').count(), 0, 'owner-made bans are left out')
    assert.equal(await page.locator('tr[data-type="SpeedHack"]').getAttribute('data-attention'), 'insufficient-data')
    assert.match(await page.getAttribute('tr[data-type="NoClip"] svg.spark', 'aria-label'), /^Bans per week, oldest first: (\d+, ){7}\d+$/)
    await page.screenshot({ path: join(shots, 'desktop.png'), fullPage: true })

    // sorting by the Bans column toggles direction and announces it
    await page.click('th button[data-sort="total"]')
    assert.equal(await page.getAttribute('th:has(button[data-sort="total"])', 'aria-sort'), 'ascending')
    assert.equal(await page.locator('tbody tr').first().getAttribute('data-type'), 'SpeedHack')
    await page.click('th button[data-sort="total"]')
    assert.equal(await page.locator('tbody tr').first().getAttribute('data-type'), 'NoClip')

    // attention filter and empty state
    await page.click('button[data-attention="review"]')
    assert.deepEqual(await page.locator('tbody tr').evaluateAll((n) => n.map((x) => x.dataset.type)), ['AntiNoCombatDamages'])
    await page.selectOption('#window', '7')
    assert.ok((await page.locator('tbody tr').count()) <= 1)
    await page.click('button[data-attention="watch"]')
    await page.selectOption('#window', '58')
    await page.click('button[data-attention="all"]')

    // the period changes the numbers
    const before = await page.textContent('tr[data-type="NoClip"] td:nth-child(2)')
    await page.selectOption('#window', '7')
    const after = await page.textContent('tr[data-type="NoClip"] td:nth-child(2)')
    assert.ok(Number(after) < Number(before), `7 days (${after}) should have fewer bans than 58 days (${before})`)
    await page.selectOption('#window', '30')

    // fleet view shows counts only
    await page.click('#fleet')
    assert.equal(await page.getAttribute('#fleet', 'aria-pressed'), 'true')
    assert.match(await page.textContent('#caption'), /counts only, no player data/)
    assert.equal(await page.locator('tbody tr').first().getAttribute('data-type'), 'AntiNoCombatDamages')
    assert.doesNotMatch(await page.textContent('table'), /\bp\d+\b/, 'the fleet table must not contain player ids')
    await page.screenshot({ path: join(shots, 'desktop-fleet.png'), fullPage: true })

    // a failed load shows an error, not an empty table
    const page2 = await browser.newPage()
    await page2.route('**/fixtures/bans.json', (route) => route.fulfill({ status: 500, body: 'boom' }))
    await page2.goto(`http://127.0.0.1:${server.port}/ideas/idea_004_detection-health/web/index.html`)
    await page2.waitForSelector('#load-error')
    assert.match(await page2.textContent('#load-error'), /could not be loaded: HTTP 500/)
    assert.equal(await page2.locator('tbody tr').count(), 0)
    await page2.close()

    await page.setViewportSize({ width: 375, height: 900 })
    await page.click('#fleet')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow <= 0, `the page (not just the table wrapper) overflows at 375px: ${overflow}px`)
    await page.screenshot({ path: join(shots, 'mobile.png'), fullPage: true })
    assert.deepEqual(errors.filter((e) => !/status of 500|Failed to load resource/.test(e)), [])
  } finally {
    await browser.close()
    await server.close()
  }
})
