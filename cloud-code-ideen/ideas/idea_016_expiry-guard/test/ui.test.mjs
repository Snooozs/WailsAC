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
const shots = join(workspace, 'reports', 'idea_016')

test('web prototype: stages, zones, team view and the message plan (real Chromium, invented data)', async (t) => {
  stripDirectory(join(here, '../src'), join(here, '../web/dist'))
  const launched = await launchChromium()
  if (launched.skip) return t.skip(launched.skip)
  const { browser } = launched
  const server = await startServer(workspace)
  const errors = []
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/New_York' })
    const page = await context.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(`http://127.0.0.1:${server.port}/ideas/idea_016_expiry-guard/web/index.html`)
    await page.waitForSelector('html[data-ready="1"]')
    mkdirSync(shots, { recursive: true })

    const level = (id) => page.locator(`li.server[data-id="${id}"]`).getAttribute('data-level')
    const text = (selector) => page.locator(selector).innerText()

    // the viewer's own zone is the default and is named as such
    assert.equal(await page.locator('#zone').inputValue(), 'America/New_York')
    assert.match(await text('#zone option:checked'), /America\/New_York \(this browser\)/)
    assert.match(await text('#clock'), /^Simulated time: Oct 22, 2026, 12:00 UTC \(Oct 22, 2026, 08:00 EDT\)$/)
    await page.getByLabel('Time zone of the viewer').selectOption('UTC')
    assert.equal(await text('#clock'), 'Simulated time: Oct 22, 2026, 12:00 UTC')

    // stages at the invented "now"
    const expected = { lic_trial_a: 'notice', lic_trial_b: 'notice', lic_pro: 'notice', lic_warning: 'warning', lic_hostile: 'warning', lic_urgent: 'urgent', lic_expired: 'expired', lic_old: 'expired', lic_far: 'ok', lic_lifetime: 'lifetime', lic_banned: 'banned' }
    for (const [id, want] of Object.entries(expected)) assert.equal(await level(id), want, id)
    assert.equal(await page.locator('li.server').count(), 11)
    assert.deepEqual(await page.locator('li.server').evaluateAll((n) => n.map((x) => x.dataset.id)).then((ids) => ids.slice(0, 3)), ['lic_old', 'lic_expired', 'lic_urgent'], 'nearest end first, the oldest expired first')
    assert.equal(await text('li.server[data-id="lic_urgent"] .headline'), 'Expires in 20 hours')
    assert.match(await text('li.server[data-id="lic_expired"] .detail'), /Protection for this server has stopped\. Open a ticket in our Discord/)
    assert.doesNotMatch(await text('li.server[data-id="lic_expired"]'), /renew|extend/i, 'a renewal is not an extension; the page must not promise either')

    // the banner names the license that matters most and counts the others
    assert.match(await text('#banner'), /Mirror Park Heists: Expired 2 days ago/)
    assert.match(await text('#banner'), /6 more licenses are also due/)
    assert.equal(await page.locator('#banner').getAttribute('data-level'), 'expired')
    await page.screenshot({ path: join(shots, 'owner-desktop.png'), fullPage: true })

    // free text is text
    const hostile = await page.locator('li.server[data-id="lic_hostile"] h3').textContent()
    assert.equal(hostile, '@everyone <b>bold</b> [x](http://evil.example) evil', 'markup stays text, and the direction override is gone so the last word is not shown reversed')
    assert.equal(await page.locator('#cards b, #cards a, #cards script, #cards img').count(), 0)

    // end times: UTC first, the viewer's zone in brackets
    assert.equal(await text('li.server[data-id="lic_trial_a"] .end'), 'Ends Oct 31, 2026, 22:59 UTC')
    await page.getByLabel('Time zone of the viewer').selectOption('Europe/Berlin')
    assert.equal(await text('li.server[data-id="lic_trial_a"] .end'), 'Ends Oct 31, 2026, 22:59 UTC (Oct 31, 2026, 23:59 GMT+1)')
    await page.getByLabel('Time zone of the viewer').selectOption('UTC')

    // the end of the trial campaign, to the millisecond
    await page.getByLabel('Jump to').selectOption('trial-14')
    assert.equal(await level('lic_trial_a'), 'notice')
    await page.getByLabel('Jump to').selectOption('trial-1h')
    assert.equal(await level('lic_trial_a'), 'urgent')
    assert.equal(await text('li.server[data-id="lic_trial_a"] .headline'), 'Expires in 1 hour')
    await page.getByLabel('Jump to').selectOption('trial-exact')
    assert.equal(await text('li.server[data-id="lic_trial_a"] .headline'), 'Expires now')
    assert.equal(await level('lic_trial_a'), 'urgent', 'at the exact millisecond the license still counts, like the ingress')
    assert.equal(await page.locator('#notices li[data-id="lic_trial_a"]').getAttribute('data-stage'), '1')
    await page.getByLabel('Jump to').selectOption('trial-after')
    assert.equal(await level('lic_trial_a'), 'expired')
    assert.equal(await text('li.server[data-id="lic_trial_a"] .headline'), 'Expired just now')
    assert.equal(await page.locator('#notices li[data-id="lic_trial_a"]').getAttribute('data-stage'), '0')
    assert.match(await text('#banner'), /(Los Santos Roleplay|Vinewood Streets): Expired just now/)
    await page.screenshot({ path: join(shots, 'trial-ended.png'), fullPage: true })
    await page.getByLabel('Jump to').selectOption('base')

    // the clock slider moves the simulation
    const move = (hours) => page.locator('#shift').evaluate((input, h) => { input.value = String(h); input.dispatchEvent(new Event('input', { bubbles: true })) }, hours)
    await move(48)
    assert.equal(await level('lic_urgent'), 'expired')
    assert.equal(await text('li.server[data-id="lic_urgent"] .headline'), 'Expired 28 hours ago')
    await move(0)
    assert.equal(await level('lic_urgent'), 'urgent')

    // the message plan, and that marking it sent is remembered
    assert.deepEqual(await page.locator('#notices li.notice').evaluateAll((n) => n.map((x) => `${x.dataset.stage}:${x.dataset.id}`)), ['0:lic_expired', '1:lic_urgent', '7:lic_warning', '7:lic_hostile', '14:lic_trial_a', '14:lic_trial_b', '14:lic_pro'])
    assert.equal(await page.locator('#notices li[data-id="lic_old"], #notices li[data-id="lic_far"], #notices li[data-id="lic_lifetime"], #notices li[data-id="lic_banned"]').count(), 0)
    const hostileTitle = await text('#notices li[data-id="lic_hostile"] h3')
    assert.ok(!hostileTitle.includes('@everyone'), 'no mention can fire')
    assert.ok(!hostileTitle.includes('<b>') || hostileTitle.includes('\\<b\\>'), 'markup is escaped')
    await page.locator('#notices li[data-id="lic_hostile"] summary').click()
    assert.match(await text('#notices li[data-id="lic_hostile"] pre'), /"parse": \[\]/)
    assert.equal(await page.locator('#notices b, #notices a, #notices img').count(), 0)
    await page.getByRole('button', { name: 'Mark these as sent' }).click()
    assert.equal(await text('#notices'), 'Nothing to send.')
    assert.equal(await page.getByRole('button', { name: 'Mark these as sent' }).isDisabled(), true)
    assert.match(await text('#sent-count'), /^7 stages recorded as sent/)
    await move(24)
    assert.deepEqual(await page.locator('#notices li.notice').evaluateAll((n) => n.map((x) => `${x.dataset.stage}:${x.dataset.id}`)), ['0:lic_urgent'], 'only the license whose stage changed')
    await move(0)
    assert.equal(await text('#notices'), 'Nothing to send.')
    await page.getByRole('button', { name: 'Forget what was sent' }).click()
    assert.equal(await page.locator('#notices li.notice').count(), 7)
    assert.equal(await text('#sent-count'), '')

    // the team view
    await page.getByRole('radio', { name: 'Wails team' }).check()
    assert.equal(await page.locator('#owner-view').isHidden(), true)
    assert.equal(await text('#banner'), '', 'the owner banner is not shown to the team')
    const rowIds = () => page.locator('#staff-table tbody tr').evaluateAll((n) => n.map((x) => x.dataset.id))
    assert.deepEqual(await rowIds(), ['lic_expired', 'lic_urgent', 'lic_warning', 'lic_hostile', 'lic_trial_a', 'lic_trial_b', 'lic_pro'])
    await page.getByLabel('Window around now').selectOption('7')
    assert.deepEqual(await rowIds(), ['lic_expired', 'lic_urgent', 'lic_warning', 'lic_hostile'])
    await page.getByLabel('Window around now').selectOption('30')
    assert.deepEqual((await rowIds()).slice(0, 2), ['lic_old', 'lic_expired'], 'a license that ended exactly 30 days ago is inside a 30-day window')
    assert.equal(await page.getByRole('table').locator('tbody tr[data-id="lic_lifetime"], tbody tr[data-id="lic_banned"], tbody tr[data-id="lic_far"]').count(), 0)
    await page.getByLabel('Window around now').selectOption('14')
    assert.equal(await text('#staff-table tbody tr[data-id="lic_urgent"] td:nth-child(4)'), '20 hours')
    assert.equal(await text('#staff-table tbody tr[data-id="lic_expired"] td:nth-child(4)'), '2 days ago')
    await page.screenshot({ path: join(shots, 'staff-desktop.png'), fullPage: true })

    // narrow screens: no sideways scrolling of the page, in both views
    await page.setViewportSize({ width: 375, height: 800 })
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok((await overflow()) <= 0, `staff view overflows by ${await overflow()}px`)
    await page.screenshot({ path: join(shots, 'staff-mobile.png'), fullPage: true })
    await page.getByRole('radio', { name: 'Server owner' }).check()
    assert.ok((await overflow()) <= 0, `owner view overflows by ${await overflow()}px`)
    await page.screenshot({ path: join(shots, 'owner-mobile.png'), fullPage: true })

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    await server.close()
  }
})
