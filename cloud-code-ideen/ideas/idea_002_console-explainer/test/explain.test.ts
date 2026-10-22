import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOGUE, type Entry } from '../src/catalogue.ts'
import { cleanLine, collapseWhitespace } from '../src/clean.ts'
import { explainLog } from '../src/explain.ts'
import { findDriftedEntries } from '../src/drift.ts'
import { SAMPLES } from './samples.ts'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const sources = {
  'server.lua': readFileSync(resolve(repo, 'Wails/stuff/server/server.lua'), 'utf8'),
  'ingress.js': readFileSync(resolve(repo, 'Wails/stuff/server/ingress.js'), 'utf8'),
}

test('cleaning removes colour codes, timestamps, the Wails tag and the Panel category', () => {
  assert.deepEqual(cleanLine('[ 04:03:34 ] ^0[^1Wails^0] ^1hello^7'), { text: 'hello', hadWailsTag: true, panelCategory: undefined })
  assert.equal(cleanLine('2026-10-22 04:03:34 [Wails] x').text, 'x')
  assert.equal(cleanLine('\u001b[31m[Wails] red\u001b[0m').text, 'red')
  assert.deepEqual(cleanLine('[Protection gate] paused'), { text: 'paused', hadWailsTag: false, panelCategory: 'Protection gate' })
  assert.equal(collapseWhitespace('[WailsAC]\nSecure  client\n\ttransport failed.'), '[WailsAC] Secure client transport failed.')
})

test('every catalogue id is unique and every entry has a sample', () => {
  const ids = CATALOGUE.map((e) => e.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual(ids.filter((id) => !(id in SAMPLES)), [])
  assert.deepEqual(Object.keys(SAMPLES).filter((id) => !ids.includes(id)), [])
})

test('every sample is explained as exactly its own entry (no earlier entry steals it)', () => {
  for (const entry of CATALOGUE) {
    const report = explainLog(SAMPLES[entry.id])
    assert.deepEqual(report.groups.map((g) => g.entry.id), [entry.id], `${entry.id}: ${SAMPLES[entry.id]}`)
    assert.equal(report.groups[0].count, 1, entry.id)
  }
})

// ---- drift guard: the explanation must still describe text that the source really contains ----

test('drift guard: every anchor still exists in the shipped source', () => {
  const drifted = findDriftedEntries(sources)
  assert.deepEqual(drifted.map((e) => `${e.id}: ${e.anchor}`), [], 'these messages were reworded or removed in the source; update the catalogue entry and its sample')
})

test('drift guard detects a reworded message and a message that moved to the other file', () => {
  const reworded = { ...sources, 'server.lua': sources['server.lua'].replace('This server license has expired. Renew it in the Wails panel.', 'The license is over.') }
  assert.deepEqual(findDriftedEntries(reworded).map((e) => e.id), ['X023'])
  const moved = { ...sources, 'ingress.js': sources['ingress.js'].replace(': a Wails file is missing or not running.', ': gone.') }
  assert.deepEqual(findDriftedEntries(moved).map((e) => e.id), ['X047'])
  // a printf anchor is found by pattern, and a placeholder-only change is not drift
  const spec = { ...sources, 'server.lua': sources['server.lua'].replace('Shared installer: %d manifest error(s).', 'Shared installer: %s manifest error(s).') }
  assert.deepEqual(findDriftedEntries(spec).map((e) => e.id), [])
})

test('drift guard: every sample contains its entry\'s anchor text (so sample and source cannot diverge silently)', () => {
  for (const entry of CATALOGUE) {
    if (entry.anchor.includes('%')) continue
    // Player texts are stored with their line breaks as FiveM shows them; compare collapsed.
    assert.ok(collapseWhitespace(SAMPLES[entry.id]).includes(entry.anchor) || cleanLine(SAMPLES[entry.id]).text.includes(entry.anchor), `${entry.id}: sample lacks anchor`)
  }
})

test('the supportGateRules texts in server.lua are all in the catalogue (no new Panel notice without an explanation)', () => {
  const block = /supportGateRules = \{([\s\S]*?)\n\}/.exec(sources['server.lua'])?.[1] ?? ''
  const texts = [...block.matchAll(/\{\s*'[^']*',\s*'([^']+)'\s*\}/g)].map((m) => m[1])
  assert.ok(texts.length >= 12, `found ${texts.length} gate texts`)
  const uncovered = texts.filter((text) => !explainLog(`[Protection gate] ${text}`).groups.some((g) => g.entry.audience === 'panel'))
  assert.deepEqual(uncovered, [])
})

test('realistic start-up log: order by severity, captures, counts', () => {
  const log = [
    '[ 04:03:30 ] ^0[^1Wails^0] ^1Wails cannot start until these lines exist before "ensure Wails" in server.cfg:^7',
    '[ 04:03:30 ] ^0[^1Wails^0] ^1  add_unsafe_worker_permission "Wails"^7',
    '[ 04:03:30 ] ^0[^1Wails^0] ^1Restart FXServer after updating server.cfg. A resource restart alone is not sufficient.^7',
    '[ 04:03:40 ] ^0[^1Wails^0] ^1No license is assigned to this server IP. Set this IP on the license in the Wails panel.^7',
    '[ 04:03:40 ] ^0[^1Wails^0] ^1Detected public IP: 203.0.113.7. ^7',
    '[ 04:03:55 ] ^0[^1Wails^0] ^1No license is assigned to this server IP. Set this IP on the license in the Wails panel.^7',
    '[ 04:03:55 ] some other resource: unrelated line',
    '[ 04:04:00 ] ^0[^1Wails^0] ^1Something new that is not in the catalogue yet^7',
  ].join('\n')
  const report = explainLog(log)
  assert.deepEqual(report.groups.map((g) => g.entry.id), ['X002', 'X020', 'X003', 'X021'])
  const noLicense = report.groups.find((g) => g.entry.id === 'X020')!
  assert.equal(noLicense.count, 2)
  assert.deepEqual(noLicense.lines, [4, 6])
  assert.deepEqual(report.groups.find((g) => g.entry.id === 'X021')!.captures, { ip: '203.0.113.7' })
  assert.deepEqual(report.groups.find((g) => g.entry.id === 'X002')!.details, ['add_unsafe_worker_permission "Wails"'])
  assert.deepEqual(report.unrecognizedWails, ['Something new that is not in the catalogue yet'])
  assert.deepEqual(report.stats, { lines: 8, recognizedLines: 6, wailsLines: 7 })
})

test('player reports arrive across lines and are counted per occurrence', () => {
  const report = explainLog('Player A: [WailsAC]\nSecure client transport failed.\nPlease reconnect.\nPlayer B: [WailsAC]\n  Secure client transport failed.\n  Please reconnect.\n')
  assert.deepEqual(report.groups.map((g) => [g.entry.id, g.count]), [['X093', 2]])
})

test('specific entries win over generic ones where both could match', () => {
  assert.deepEqual(explainLog(SAMPLES.X046).groups.map((g) => g.entry.id), ['X046'])
  assert.deepEqual(explainLog(SAMPLES.X045).groups.map((g) => g.entry.id), ['X045'])
  const renamed = explainLog(SAMPLES.X046).groups[0]
  assert.deepEqual(renamed.captures, { name: 'wails' })
})

test('hostile and degenerate input does not hang or crash', () => {
  assert.deepEqual(explainLog('').groups, [])
  const long = '^1'.repeat(50_000) + 'Detected public IP: ' + '9'.repeat(50_000)
  const started = Date.now()
  explainLog(long)
  explainLog(`${'a'.repeat(200_000)}\n`.repeat(50))
  explainLog('Heartbeat could not start ('.repeat(20_000))
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`)
  const html = explainLog('[Wails] <img src=x onerror=alert(1)>')
  assert.deepEqual(html.unrecognizedWails, ['<img src=x onerror=alert(1)>'])
})

test('explanations never describe how detection works (content rule)', () => {
  const forbidden = /\b(heartbeat (?:challenge|key|mac)|poly1305|hmac|native hook|threshold|strike|detection (?:logic|signal)|luraph|aes|sha-?256|upvalue|scheduler|fence|witness)\b/i
  for (const entry of CATALOGUE) {
    const text = [entry.title, entry.cause, ...entry.steps].join(' ')
    assert.ok(!forbidden.test(text), `${entry.id}: ${text.match(forbidden)?.[0]}`)
  }
})

test('catalogue entries reference only doctor ids and entry ids that exist', () => {
  const ids = new Set(CATALOGUE.map((e) => e.id))
  const doctorIds = /^W\d{3}[bc]?$/
  for (const entry of CATALOGUE) {
    for (const id of entry.doctor ?? []) assert.match(id, doctorIds, entry.id)
    for (const ref of [...entry.steps.join(' ').matchAll(/\bX\d{3}\b/g)].map((m) => m[0]).concat([...entry.cause.matchAll(/\bX\d{3}\b/g)].map((m) => m[0]))) {
      assert.ok(ids.has(ref), `${entry.id} points at ${ref}, which does not exist`)
    }
  }
})

test('continuation lines attach to the message above them and nowhere else', () => {
  const log = [
    '^0[^1Wails^0] ^1Wails cannot start until these lines exist before "ensure Wails" in server.cfg:^7',
    '^0[^1Wails^0] ^1  add_unsafe_child_process_permission "Wails"^7',
    '^0[^1Wails^0] ^1  add_unsafe_worker_permission "Wails"^7',
    '^0[^1Wails^0] ^1Unrelated new message^7',
    '^0[^1Wails^0] ^1  add_unsafe_child_process_permission "Elsewhere"^7',
  ].join('\n')
  const report = explainLog(log)
  assert.deepEqual(report.groups[0].details, ['add_unsafe_child_process_permission "Wails"', 'add_unsafe_worker_permission "Wails"'])
  assert.deepEqual(report.unrecognizedWails, ['Unrelated new message', 'add_unsafe_child_process_permission "Elsewhere"'])
})
