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
const shots = join(workspace, 'reports', 'idea_002')

test('web prototype: explanation, redaction and safe rendering (real Chromium)', async (t) => {
  stripDirectory(join(here, '../src'), join(here, '../web/dist'))
  const launched = await launchChromium()
  if (launched.skip) return t.skip(launched.skip)
  const { browser } = launched
  const server = await startServer(workspace)
  const errors = []
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(`http://127.0.0.1:${server.port}/ideas/idea_002_console-explainer/web/index.html`)
    mkdirSync(shots, { recursive: true })

    await page.click('#example')
    const ids = await page.locator('li.group').evaluateAll((nodes) => nodes.map((n) => n.dataset.id))
    assert.deepEqual(ids, ['X002', 'X020', 'X093', 'X003', 'X021'])
    assert.match(await page.locator('li.group[data-id="X021"] .facts').textContent(), /ip: 203\.0\.113\.7/)
    assert.match(await page.locator('li.group[data-id="X002"] .facts').textContent(), /add_unsafe_worker_permission "Wails"/)
    const redacted = await page.textContent('#redacted')
    for (const secret of ['203.0.113.7', '198.51.100.23', '0123456789abcdef', '110000112345678']) assert.ok(!redacted.includes(secret), `leaked ${secret}`)
    await page.check('#keepip')
    assert.ok((await page.textContent('#redacted')).includes('Detected public IP: 203.0.113.7.'))
    assert.ok(!(await page.textContent('#redacted')).includes('198.51.100.23'))
    await page.screenshot({ path: join(shots, 'desktop.png'), fullPage: true })

    // Hostile text is rendered as text, in the explanation and in the redacted copy.
    await page.fill('#log', '[Wails] <img src=x onerror="window.__pwned=1">\n[Wails] Server tamper detected: <script>window.__pwned=2</script>')
    await page.click('#explain')
    assert.equal(await page.evaluate(() => window.__pwned), undefined)
    assert.equal(await page.locator('#result img, #result script, #redacted img, #redacted script').count(), 0)
    assert.ok((await page.textContent('#unknown')).includes('<img src=x'))

    await page.fill('#log', 'nothing to see here')
    await page.click('#explain')
    assert.equal(await page.locator('#nothing').count(), 1)

    await page.setViewportSize({ width: 375, height: 900 })
    await page.click('#example')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow <= 0, `horizontal overflow at 375px: ${overflow}px`)
    await page.screenshot({ path: join(shots, 'mobile.png'), fullPage: true })
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    await server.close()
  }
})
