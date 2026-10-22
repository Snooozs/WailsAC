import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../../tools/serve.mjs'
import { launchChromium } from '../../../tools/browser.mjs'
import { stripDirectory } from '../../../tools/strip-ts.mjs'
import { exportChunks, parseExportRequest } from '../src/export.ts'
import { BAN_ORDER, LOG_ORDER, banWhere, logWhere } from '../src/where.ts'
import { findMany } from './support.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const workspace = resolve(here, '../../..')
const shots = join(workspace, 'reports', 'idea_010')
const PAGE = '/ideas/idea_010_tier-export/web/index.html'
const data = JSON.parse(readFileSync(join(here, '../fixtures/data.json'), 'utf8'))
const NOW = new Date(data.now)

function pythonRows(text) {
  const dir = mkdtempSync(join(tmpdir(), 'export-ui-'))
  try {
    writeFileSync(join(dir, 'in.csv'), text, 'utf8')
    const run = spawnSync('python3', ['-I', '-c', 'import csv, json, sys\nwith open(sys.argv[1], newline="", encoding="utf-8-sig") as f:\n    print(json.dumps(list(csv.reader(f, strict=True)), ensure_ascii=False))', join(dir, 'in.csv')], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    return JSON.parse(run.stdout)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

/** What the file must contain, computed in Node from the same fixture with the unmodified export code. */
async function expected(inputRequest, tier) {
  const viewer = { adminTier: tier === 'admin' }
  const parsed = parseExportRequest(inputRequest, viewer)
  assert.ok(parsed.ok, JSON.stringify(parsed))
  const { request } = parsed
  const rows = data[request.dataset][tier].map((r) => ({ ...r, licenseId: data.server.id }))
  const read = async (cursor, take) => findMany(rows, { where: request.dataset === 'bans' ? banWhere(data.server.id, request, NOW, cursor) : logWhere(data.server.id, request, cursor), orderBy: request.dataset === 'bans' ? BAN_ORDER : LOG_ORDER, take })
  let text = ''
  for await (const chunk of exportChunks({ request, now: NOW, read })) text += chunk
  return text
}

test('web prototype: tiers, filters, preview, downloads equal the library output, errors, 375 px (real Chromium)', async (t) => {
  stripDirectory(join(here, '../src'), join(here, '../web/dist'))
  const launched = await launchChromium()
  if (launched.skip) return t.skip(launched.skip)
  const { browser } = launched
  const server = await startServer(workspace)
  const errors = []
  const base = `http://127.0.0.1:${server.port}${PAGE}`
  try {
    mkdirSync(shots, { recursive: true })
    const context = await browser.newContext({ viewport: { width: 1100, height: 1000 }, acceptDownloads: true })
    const page = await context.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(base)
    await page.waitForSelector('#preview tbody tr')

    // owner: everything available
    assert.equal(await page.locator('#columns input').count(), 13)
    assert.equal(await page.locator('#columns input:disabled').count(), 0)
    assert.equal(await page.textContent('#count'), '400')
    assert.equal(await page.locator('#preview tbody tr').count(), 5)
    assert.equal(await page.isEnabled('#download'), true)
    assert.equal(await page.textContent('#server'), data.server.name)
    await page.screenshot({ path: join(shots, 'owner-bans.png') })

    // member: the reason column and network identifiers are locked and say why
    await page.click('#as-member')
    assert.equal(await page.locator('#columns input:disabled').count(), 1)
    const locked = page.locator('#columns label[data-locked="true"]')
    assert.match(await locked.textContent(), /Reason.*Needs the Manage admins permission/)
    assert.equal(await page.isDisabled('#network'), true)
    assert.match(await page.textContent('#net-lock'), /Manage admins/)
    assert.match(await page.textContent('#column-hint'), /1 column left out for your role\. They are not in the file/)
    assert.ok(!(await page.textContent('#preview')).includes('SECRET-REASON'))
    await page.screenshot({ path: join(shots, 'member-bans.png') })

    // downloads equal the library output computed in Node, and an independent CSV reader accepts them
    const download = async () => { const [d] = await Promise.all([page.waitForEvent('download'), page.click('#download')]); const stream = await d.createReadStream(); const chunks = []; for await (const c of stream) chunks.push(c); return { name: d.suggestedFilename(), text: Buffer.concat(chunks).toString('utf8') } }

    const memberFile = await download()
    assert.match(memberFile.name, /^wails_bans_Demo-Server-Los-Santos-Roleplay_2026-10-22\.csv$/)
    assert.equal(memberFile.text, await expected({ dataset: 'bans' }, 'member'))
    assert.ok(!memberFile.text.includes('SECRET-REASON') && !memberFile.text.split('\r\n')[0].includes('Reason'))
    assert.ok(!/(^|[ ,"])(ip|hwid):SYNTH/i.test(memberFile.text), 'no network identifiers by default')
    const memberRows = pythonRows(memberFile.text)
    assert.equal(memberRows.length, 401)
    const dangerous = /^[\t\r\n\u00a0 ]*[=+\-@]/
    assert.ok(memberRows.every((r) => r.every((c) => !dangerous.test(c) && !c.startsWith('\t') && !c.startsWith('\r'))), 'no cell can start a formula')
    const names = memberRows.slice(1).map((r) => r[1])
    assert.ok(names.some((n) => n.startsWith("'=HYPERLINK")) && names.some((n) => n === "'-2+3") && names.some((n) => n === "'+1+1"), 'hostile player names are guarded')
    assert.match(await page.textContent('#message'), /wails_bans_.*: 400 rows, [\d.]+ KB\./)
    await page.screenshot({ path: join(shots, 'after-download.png') })

    await page.click('#as-owner')
    await page.check('#network')
    await page.check('#bom')
    const ownerFile = await download()
    assert.equal(ownerFile.text, await expected({ dataset: 'bans', includeNetworkIdentifiers: true, bom: true }, 'admin'))
    assert.equal(ownerFile.text.charCodeAt(0), 0xfeff)
    assert.ok(ownerFile.text.includes('SECRET-REASON-0'))
    assert.ok(/ip:SYNTH-IP/.test(ownerFile.text) && /hwid:SYNTH-HWID/.test(ownerFile.text))
    assert.equal(pythonRows(ownerFile.text)[0].join('|'), 'Ban id|Player|State|Detection|Reason|Banned at|Expires at|Banned by|Revoked at|Revoked by|Identifiers|Rule version|Has evidence')

    // filters: state and dates
    await page.uncheck('#network')
    await page.selectOption('#state', 'revoked')
    const revoked = Number(await page.textContent('#count'))
    const revokedFile = await download()
    assert.equal(revokedFile.text, await expected({ dataset: 'bans', state: 'revoked', bom: true }, 'admin'))
    assert.equal(pythonRows(revokedFile.text).length, revoked + 1)
    assert.ok(pythonRows(revokedFile.text).slice(1).every((r) => r[2] === 'revoked'))
    await page.selectOption('#state', 'all')
    await page.fill('#from', '2026-09-02'); await page.fill('#to', '2026-09-03')
    const ranged = Number(await page.textContent('#count'))
    assert.ok(ranged > 0 && ranged < 400, String(ranged))
    const rangedRows = pythonRows((await download()).text).slice(1)
    assert.ok(rangedRows.every((r) => r[5] >= '2026-09-02' && r[5] < '2026-09-04'), 'every ban is inside the range')

    // reversed range, empty result, row cap
    await page.fill('#from', '2026-09-05'); await page.fill('#to', '2026-09-01')
    assert.match(await page.textContent('#message'), /"To" is before "From"/)
    assert.equal(await page.isDisabled('#download'), true)
    await page.fill('#from', '2030-01-01'); await page.fill('#to', '2030-01-02')
    assert.match(await page.textContent('#message'), /No rows match/)
    assert.equal(await page.isDisabled('#download'), true)
    await page.fill('#from', ''); await page.fill('#to', '')

    // logs: tier redaction per row, JSON Lines
    await page.click('#as-member')
    await page.click('#tab-logs')
    for (const sev of ['detection', 'critical']) await page.check(`input[name="sev"][value="${sev}"]`)
    await page.selectOption('#format', 'jsonl')
    assert.equal(await page.isVisible('#bom-field'), false)
    const memberLogs = await download()
    assert.equal(memberLogs.text, await expected({ dataset: 'logs', format: 'jsonl', severities: ['detection', 'critical'] }, 'member'))
    const lines = memberLogs.text.trim().split('\n').map((l) => JSON.parse(l))
    assert.ok(lines.length > 50 && lines.every((l) => ['detection', 'critical'].includes(l.severity)))
    assert.ok(lines.every((l) => l.message === 'Details nur für Panel-Admins sichtbar'), 'detection and critical details are redacted for a member')
    assert.ok(!memberLogs.text.includes('SECRET-DETAIL'))
    await page.screenshot({ path: join(shots, 'member-logs.png') })
    await page.click('#as-owner')
    const ownerLogs = (await download()).text.trim().split('\n').map((l) => JSON.parse(l))
    assert.ok(ownerLogs.every((l) => l.message.startsWith('SECRET-DETAIL-')), 'the owner gets the details')

    // the row cap
    const capped = await context.newPage()
    await capped.goto(`${base}?cap=100`)
    await capped.waitForSelector('#count')
    assert.match(await capped.textContent('#message'), /400 rows is more than one file can hold \(100\)\. Narrow the date range\./)
    assert.equal(await capped.isDisabled('#download'), true)

    // the data cannot be loaded
    const broken = await context.newPage()
    await broken.goto(`${base}?data=../fixtures/missing.json`)
    await broken.waitForSelector('#message.error')
    assert.match(await broken.textContent('#message'), /could not be prepared: HTTP 404/)
    assert.equal(await broken.isDisabled('#download'), true)

    // narrow screen
    const narrow = await browser.newPage({ viewport: { width: 375, height: 800 } })
    narrow.on('pageerror', (e) => errors.push(e.message))
    await narrow.goto(base)
    await narrow.waitForSelector('#preview tbody tr')
    const overflow = await narrow.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert.ok(overflow <= 0, `page scrolls sideways by ${overflow}px`)
    await narrow.screenshot({ path: join(shots, 'narrow.png'), fullPage: true })

    // the page is operable by keyboard and has names
    const names2 = await page.evaluate(() => [...document.querySelectorAll('button, select, input')].filter((e) => !e.labels?.length && !e.textContent.trim() && !e.getAttribute('aria-label')).map((e) => e.id || e.outerHTML.slice(0, 60)))
    assert.deepEqual(names2, [], 'every control has a name')
    assert.deepEqual(errors.filter((e) => !/404/.test(e)), [], 'no script errors')
  } finally {
    await browser.close()
    await server.close()
  }
})
