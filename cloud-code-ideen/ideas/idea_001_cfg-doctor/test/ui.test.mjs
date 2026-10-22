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
const shots = join(workspace, 'reports', 'idea_001')

test('web prototype: examples render the expected verdicts (real Chromium)', async (t) => {
  stripDirectory(join(here, '../src'), join(here, '../web/dist'))
  const launched = await launchChromium()
  if (launched.skip) return t.skip(launched.skip)
  const { browser } = launched
  const server = await startServer(workspace)
  const errors = []
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(`http://127.0.0.1:${server.port}/ideas/idea_001_cfg-doctor/web/index.html`)
    mkdirSync(shots, { recursive: true })

    await page.click('[data-example="good"]')
    assert.equal(await page.getAttribute('#verdict', 'data-state'), 'ready')
    assert.equal(await page.locator('li.finding').count(), 0)
    assert.equal(await page.locator('#suggested').count(), 0)

    await page.click('[data-example="order"]')
    assert.equal(await page.getAttribute('#verdict', 'data-state'), 'blocked')
    const orderIds = await page.locator('li.finding').evaluateAll((nodes) => nodes.map((n) => n.dataset.id))
    assert.deepEqual(orderIds, ['W002', 'W010b', 'W011b'])
    assert.match(await page.locator('#suggested pre').textContent(), /^add_ace resource\.Wails command allow\n/)
    await page.screenshot({ path: join(shots, 'desktop-order.png'), fullPage: true })

    await page.click('[data-example="worker"]')
    assert.deepEqual(await page.locator('li.finding').evaluateAll((n) => n.map((x) => x.dataset.id)), ['W011'])
    assert.match(await page.locator('code.fix').first().textContent(), /add_unsafe_worker_permission "Wails"/)

    await page.click('[data-example="good"]')
    await page.check('#npc')
    assert.deepEqual(await page.locator('li.finding').evaluateAll((n) => n.map((x) => x.dataset.id)), ['W032'])
    await page.uncheck('#npc')
    assert.equal(await page.locator('li.finding').count(), 0)

    // IP advisor card
    await page.fill('#ip', '192.168.1.20:30120')
    assert.equal(await page.getAttribute('#ip-result', 'data-level'), 'warn')
    assert.match(await page.textContent('#ip-canonical'), /Stored as: 192\.168\.1\.20 \(private\)/)
    assert.match(await page.textContent('#ip-result'), /Removed the port :30120/)
    await page.fill('#ip', '8.8.8.8')
    assert.equal(await page.getAttribute('#ip-result', 'data-level'), 'good')
    await page.fill('#ip', '0.0.0.0')
    assert.equal(await page.getAttribute('#ip-result', 'data-level'), 'error')
    await page.fill('#ip', '<img src=x onerror="window.__pwned2=1">')
    assert.equal(await page.evaluate(() => window.__pwned2), undefined)
    await page.fill('#ip', '')
    assert.equal(await page.locator('#ip-result *').count(), 0)

    // Untrusted text must be rendered as text, never as markup.
    await page.fill('#cfg', 'ensure <img src=x onerror="window.__pwned=1">\n')
    await page.click('#check')
    assert.equal(await page.evaluate(() => window.__pwned), undefined)

    await page.setViewportSize({ width: 375, height: 800 })
    await page.click('[data-example="order"]')
    await page.fill('#ip', '100.64.1.2')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow <= 0, `horizontal overflow at 375px: ${overflow}px`)
    await page.screenshot({ path: join(shots, 'mobile-order.png'), fullPage: true })
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    await server.close()
  }
})
