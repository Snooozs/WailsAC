import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../../tools/serve.mjs'
import { launchChromium } from '../../../tools/browser.mjs'
import { stripDirectory } from '../../../tools/strip-ts.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const workspace = resolve(here, '../../..')
const shots = join(workspace, 'reports', 'idea_006')
const PAGE = '/ideas/idea_006_config-history/web/index.html'

test('web prototype: history, filters, viewer masking, completeness, injected text, load failure (real Chromium)', async (t) => {
  stripDirectory(join(here, '../src'), join(here, '../web/dist'))
  const launched = await launchChromium()
  if (launched.skip) return t.skip(launched.skip)
  const { browser } = launched
  const server = await startServer(workspace)
  const errors = []
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(`http://127.0.0.1:${server.port}${PAGE}`)
    await page.waitForSelector('.entry')
    mkdirSync(shots, { recursive: true })

    assert.equal(await page.locator('.entry').count(), 13)
    assert.equal(await page.locator('.entry').first().getAttribute('data-id'), 'evt_013', 'newest first')
    assert.equal(await page.locator('.entry').last().getAttribute('data-status'), 'baseline')
    assert.equal(await page.locator('.entry[data-status="rejected"]').count(), 1)
    assert.match(await page.textContent('.entry[data-status="rejected"]'), /rejected, HTTP 400/)

    // a detection switch carries the ban context, the stale save is marked as restoring
    const switchOn = page.locator('.entry[data-id="evt_003"] .change[data-key="AntiNoCombatDamages"]')
    assert.match(await switchOn.textContent(), /switched on/)
    const fixture = JSON.parse(readFileSync(join(here, '../fixtures/story.json'), 'utf8'))
    const at = Date.parse('2026-10-19T18:02:00.000Z')
    const count = (from, to) => fixture.bans.filter((b) => b.detectionType === 'AntiNoCombatDamages' && Date.parse(b.bannedAt) >= from && Date.parse(b.bannedAt) < to).length
    const expected = `${count(at - 86_400_000, at)}/${count(at, at + 86_400_000 + 1)}`
    assert.match(expected, /^0\/[1-9]/, 'the fixture must show a burst after the switch')
    assert.equal(await switchOn.locator('[data-bans]').getAttribute('data-bans'), expected)
    const stale = page.locator('.entry[data-id="evt_007"]')
    assert.match(await stale.textContent(), /puts back an earlier value/)
    assert.match(await stale.textContent(), /mark/)

    // webhook change is invisible and says so, a cut list is explained, the ignored attempt names owner-level keys only
    assert.equal(await page.locator('.entry[data-id="evt_011"] .change').count(), 0)
    assert.match(await page.textContent('.entry[data-id="evt_011"] [data-note="empty"]'), /Webhook addresses and list entries beyond the 100th are not kept/)
    assert.equal(await page.locator('.entry[data-id="evt_012"] .change').count(), 0, 'the 12 added vehicles lie beyond the 100th entry the ledger keeps')
    assert.match(await page.textContent('.entry[data-id="evt_012"] [data-note="empty"]'), /beyond the 100th/)
    const ignored = await page.textContent('.entry[data-id="evt_004"] [data-note="ignored"]')
    assert.match(ignored, /Ignored Scripts/)
    assert.doesNotMatch(ignored, /Dev Mode/, 'a staff-level attempt is not named to the owner')
    assert.equal(await page.locator('.entry[data-id="evt_004"] [data-note="ignored-staff"]').count(), 0)
    assert.doesNotMatch(await page.textContent('main'), /Saved without changing anything/, 'the ledger cannot tell a no-op from an unrecorded change')

    // Dev Mode is staff-only on the configuration page: the owner learns that a change happened, never which key
    assert.doesNotMatch(await page.textContent('main'), /Dev Mode|Auto Update/)
    assert.match(await page.textContent('.entry[data-id="evt_009"]'), /1 change in this save is not shown to your role/)

    // completeness card
    const owner = await page.textContent('#completeness-card')
    assert.match(owner, /not explained by any saved change: AntiVPN|Anti VPN/i)
    assert.match(owner, /Webhook addresses are never recorded/)
    assert.match(owner, /cut at 100 entries/)
    await page.screenshot({ path: join(shots, 'desktop-owner.png'), fullPage: true })

    // filters
    await page.selectOption('#actor', 'mark')
    assert.deepEqual(await page.locator('.entry').evaluateAll((n) => [...new Set(n.map((x) => x.dataset.actor))]), ['mark'])
    await page.selectOption('#actor', '')
    await page.selectOption('#scope', 'detection')
    assert.ok((await page.locator('.entry').count()) >= 4)
    assert.equal(await page.locator('.change:not([data-kind="on"]):not([data-kind="off"])').count(), 0, 'only detection switches remain')
    await page.selectOption('#scope', '')
    await page.fill('#search', 'ban message')
    assert.deepEqual(await page.locator('.entry').evaluateAll((n) => n.map((x) => x.dataset.id)), ['evt_002'])
    await page.fill('#search', 'nothing-like-this')
    assert.ok(await page.locator('#empty').isVisible())
    await page.fill('#search', '')
    await page.check('#restores')
    assert.deepEqual(await page.locator('.entry').evaluateAll((n) => n.map((x) => x.dataset.id)), ['evt_007'])
    await page.uncheck('#restores')
    await page.uncheck('#rejected')
    assert.equal(await page.locator('.entry[data-status="rejected"]').count(), 0)
    await page.check('#rejected')

    // a delegated member sees no owner-only change, no key name, only a count
    await page.click('#as-member')
    assert.equal(await page.getAttribute('#as-member', 'aria-pressed'), 'true')
    const memberText = await page.textContent('main')
    for (const secret of ['Bypass', 'Staff', 'Ignored Scripts', 'my_menu_resource', 'Allowed Countries', 'Show Ip Address', 'Enable Discord', 'Webhook addresses']) {
      assert.ok(!memberText.includes(secret), `${secret} must not reach a delegated member`)
    }
    assert.match(await page.textContent('#completeness-card'), /\d+ changes? to settings your role cannot see/)
    assert.match(await page.textContent('.entry[data-id="evt_011"] [data-note="empty"]'), /^No change visible to your role/)
    assert.equal(await page.locator('[data-note="ignored"], [data-note="ignored-staff"]').count(), 0, 'a member is told nothing about ignored attempts')
    assert.doesNotMatch(memberText, /Dev Mode|Auto Update/)
    assert.doesNotMatch(memberText, /allowed countries/i, 'the route name of an owner-only save would name the hidden setting')
    assert.match(await page.textContent('#completeness-card'), /Black Listed Vehicles.*Edits beyond the 100th entry/, 'a list the member may edit is explained to the member too')
    assert.match(memberText, /AntiNoCombatDamages|Anti No Combat Damages/)
    await page.screenshot({ path: join(shots, 'desktop-member.png'), fullPage: true })

    // Wails staff see the staff-level key and the staff-level attempt
    await page.click('#as-staff')
    assert.equal(await page.getAttribute('#as-staff', 'aria-pressed'), 'true')
    assert.equal(await page.getAttribute('#as-member', 'aria-pressed'), 'false')
    assert.match(await page.textContent('.entry[data-id="evt_009"]'), /Dev Mode/)
    assert.match(await page.textContent('.entry[data-id="evt_004"] [data-note="ignored-staff"]'), /Dev Mode.*Only Wails staff can change these/)
    assert.match(await page.textContent('.entry[data-id="evt_004"] [data-note="ignored"]'), /Ignored Scripts/)
    await page.click('#as-owner')

    // 375 px: the page itself must not scroll sideways
    await page.setViewportSize({ width: 375, height: 900 })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow <= 0, `page overflows at 375px: ${overflow}px`)
    await page.screenshot({ path: join(shots, 'mobile.png'), fullPage: true })

    // text from the ledger is text: an injected tag is shown, never executed
    const story = JSON.parse(readFileSync(join(here, '../fixtures/story.json'), 'utf8'))
    story.rows.find((r) => r.id === 'evt_002').metadata.body.settings.BanMessage = '<img src=x onerror="window.__xss=1">'
    const page2 = await browser.newPage({ viewport: { width: 1100, height: 900 } })
    await page2.route('**/fixtures/story.json', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(story) }))
    await page2.goto(`http://127.0.0.1:${server.port}${PAGE}`)
    await page2.waitForSelector('.entry')
    assert.equal(await page2.locator('main img').count(), 0)
    assert.equal(await page2.evaluate(() => window.__xss), undefined)
    assert.match(await page2.textContent('.entry[data-id="evt_002"]'), /<img src=x/)
    await page2.close()

    // a failed load says so
    const page3 = await browser.newPage()
    await page3.route('**/fixtures/story.json', (route) => route.fulfill({ status: 500, body: 'boom' }))
    await page3.goto(`http://127.0.0.1:${server.port}${PAGE}`)
    await page3.waitForSelector('#load-error')
    assert.match(await page3.textContent('#load-error'), /could not be loaded: HTTP 500/)
    assert.equal(await page3.locator('.entry').count(), 0)
    await page3.close()

    assert.deepEqual(errors.filter((e) => !/status of 500|Failed to load resource/.test(e)), [])
  } finally {
    await browser.close()
    await server.close()
  }
})
