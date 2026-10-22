import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FILES, runRules, summarize, type RuleResult } from '../src/rules.ts'
import { fsSources, overlay } from '../src/sources.ts'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const real = fsSources(repo)
const byId = (results: RuleResult[], id: string) => results.find((r) => r.id === id)!
const violations = (results: RuleResult[], id: string) => byId(results, id).findings.filter((f) => f.severity === 'violation')
const blind = (results: RuleResult[], id: string) => byId(results, id).findings.filter((f) => f.severity === 'blind')

/** The change that patches/0001 makes, applied in memory. */
const withWatermarkPatch = (base = real) =>
  overlay(base, {
    [FILES.deliveryTs]: (text) => text.replaceAll('  "console:execute",\n]);', '  "console:execute",\n  "license_watermark",\n]);'),
  })

test('real repo: no rule is blind, and the only violations concern license_watermark', () => {
  const results = runRules(real)
  assert.equal(summarize(results).blind, 0, JSON.stringify(results.flatMap((r) => r.findings.filter((f) => f.severity === 'blind'))))
  for (const result of results) for (const v of result.findings.filter((f) => f.severity === 'violation')) {
    assert.match(v.message, /license_watermark/, `unexpected violation in ${result.id}: ${v.message}`)
  }
})

test('real repo with patch 0001 applied in memory: zero violations, zero blind', () => {
  const summary = summarize(runRules(withWatermarkPatch()))
  assert.deepEqual({ v: summary.violations, b: summary.blind }, { v: 0, b: 0 })
})

test('the patch file only touches the two sets of downstream-delivery.ts', async () => {
  const { readFileSync } = await import('node:fs')
  const patch = readFileSync(resolve(repo, 'cloud-code-ideen/patches/0001-allow-license-watermark-downstream.patch'), 'utf8')
  assert.deepEqual([...patch.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]), [FILES.deliveryTs])
  assert.equal([...patch.matchAll(/^\+  "license_watermark",$/gm)].length, 2)
})

test('known exceptions are reported, not hidden', () => {
  const results = runRules(withWatermarkPatch())
  assert.ok(byId(results, 'C03').findings.some((f) => f.severity === 'known-exception' && /vehicle_lock_request/.test(f.message)))
  assert.ok(byId(results, 'C08').findings.some((f) => f.severity === 'known-exception' && /DisableBypassesForAdmins/.test(f.message)))
})

// ---- mutation tests: every rule must notice a deliberate break of its contract ----------------

const patched = withWatermarkPatch()
const mutate = (file: string, from: string | RegExp, to: string) => {
  // Checked eagerly: a pattern that no longer matches must fail the test, not become a "blind" rule.
  const before = patched.read(file)
  assert.notEqual(before.replace(from, to), before, `mutation did not apply to ${file}: ${String(from)}`)
  return overlay(patched, { [file]: (text) => text.replace(from, to) })
}

test('C01 notices a protocol version bump on one side', () => {
  const r = runRules(mutate(FILES.ingressJs, 'const AUTH_PROTOCOL_VERSION = 5;', 'const AUTH_PROTOCOL_VERSION = 6;'), ['C01'])
  assert.equal(violations(r, 'C01').length, 1)
  assert.equal(violations(runRules(mutate(FILES.serverLua, /protocolVersion ~= 5/, 'protocolVersion ~= 4'), ['C01']), 'C01').length, 1)
})

test('C02 notices drift in each of the three places', () => {
  const hub = runRules(mutate(FILES.hubTs, '  "license_watermark",\n]);', ']);'), ['C02'])
  assert.ok(violations(hub, 'C02').some((v) => /license_watermark/.test(v.message)))
  const push = runRules(mutate(FILES.ingressJs, "    'license_watermark',\n]);", ']);'), ['C02'])
  assert.ok(violations(push, 'C02').some((v) => /not accept it as a push type/.test(v.message)))
  const ack = runRules(mutate(FILES.deliveryTs, /const ACKNOWLEDGEABLE_DOWNSTREAM_TYPES = new Set\(\[\n  "session:invalidate",/, 'const ACKNOWLEDGEABLE_DOWNSTREAM_TYPES = new Set([\n  "nonexistent:type",'), ['C02'])
  assert.ok(violations(ack, 'C02').length >= 1)
})

test('C03 notices a missing kind (incl. the pcall-form sender) and a missing handler', () => {
  const missingKind = runRules(mutate(FILES.ingressJs, /\s+routing_secret_ack: Object\.freeze\(\{[^}]*\}\),/, ''), ['C03'])
  assert.ok(violations(missingKind, 'C03').some((v) => /routing_secret_ack/.test(v.message) && /unsupported_message_type/.test(v.message)))
  const pcallForm = runRules(mutate(FILES.ingressJs, /\s+installed_drop: Object\.freeze\(\{[^}]*\}\),/, ''), ['C03'])
  assert.ok(violations(pcallForm, 'C03').some((v) => /installed_drop/.test(v.message)))
  const noHandler = runRules(mutate(FILES.serverLua, 'secureMessageHandlers.ped_identity = function', 'secureMessageHandlers.ped_identity_x = function'), ['C03'])
  assert.ok(violations(noHandler, 'C03').some((v) => /ped_identity/.test(v.message) && /no handler/.test(v.message)))
  const undocumented = runRules(mutate(FILES.serverLua, 'secureMessageHandlers.ped_identity = function', 'secureMessageHandlers.brand_new_kind = function'), ['C03'])
  assert.ok(violations(undocumented, 'C03').some((v) => /brand_new_kind/.test(v.message)))
})

test('C04 notices a different release file set', () => {
  const r = runRules(mutate(FILES.adminTs, '  "web/ui.js",\n] as const;', '  "web/ui.js",\n  "web/extra.js",\n] as const;'), ['C04'])
  assert.ok(violations(r, 'C04').some((v) => /extra\.js/.test(v.message)))
  const watermark = runRules(mutate(FILES.serverLua, "    'fxmanifest.lua',\n}\nlocal UPDATE_ALLOWED_FILES", "    'fxmanifest.lua',\n    'stuff/server/.wails-watermark',\n}\nlocal UPDATE_ALLOWED_FILES"), ['C04'])
  assert.ok(violations(watermark, 'C04').some((v) => /watermark/.test(v.message)))
})

test('C05 notices a bundle limit that no longer matches', () => {
  assert.ok(violations(runRules(mutate(FILES.adminTs, 'const RESOURCE_MAX_BUNDLE_DECODED_BYTES = 18 * 1024 * 1024;', 'const RESOURCE_MAX_BUNDLE_DECODED_BYTES = 20 * 1024 * 1024;'), ['C05']), 'C05').length >= 1)
  assert.ok(violations(runRules(mutate(FILES.ingressJs, 'const MAX_UPDATE_BUNDLE_BASE64_BYTES = 24 * 1024 * 1024;', 'const MAX_UPDATE_BUNDLE_BASE64_BYTES = 40 * 1024 * 1024;'), ['C05']), 'C05').length >= 1)
  assert.ok(violations(runRules(mutate(FILES.ingressJs, 'const MAX_INGRESS_WS_MESSAGE_BYTES = 32 * 1024 * 1024;', 'const MAX_INGRESS_WS_MESSAGE_BYTES = 20 * 1024 * 1024;'), ['C05']), 'C05').some((v) => /no room/.test(v.message)))
})

test('C06 and C07 notice a changed limit on one side', () => {
  assert.equal(violations(runRules(mutate(FILES.handlersTs, 'export const MAX_PLAYER_IDENTIFIERS = 64;', 'export const MAX_PLAYER_IDENTIFIERS = 32;'), ['C06']), 'C06').length, 1)
  assert.equal(violations(runRules(mutate(FILES.clientLua, /(same limit as MAX_POLICY_CONFIGURATION_KEYS[^\n]*\n\s*if count > )1024/, '$1128'), ['C07']), 'C07').length, 1)
})

test('C08 notices a key accepted on only one side', () => {
  const luaMissing = runRules(mutate(FILES.serverLua, '        AutoClientLoader = true,\n', ''), ['C08'])
  assert.ok(violations(luaMissing, 'C08').some((v) => /AutoClientLoader/.test(v.message)))
  const jsExtra = runRules(mutate(FILES.ingressJs, "    'AllowedCountries',\n]);", "    'AllowedCountries',\n    'BrandNewSetting',\n]);"), ['C08'])
  assert.ok(violations(jsExtra, 'C08').some((v) => /BrandNewSetting/.test(v.message)))
})

test('C09 notices a malformed gate', () => {
  const r = runRules(mutate(FILES.typesIndex, 'export const SCREENSHOT_MIN_VERSION = "0.4.51";', 'export const SCREENSHOT_MIN_VERSION = "0.4";'), ['C09'])
  assert.equal(violations(r, 'C09').length, 1)
})

test('a renamed constant makes the rule BLIND, never a silent pass', () => {
  const r = runRules(mutate(FILES.ingressJs, 'const KIND_LIMITS = Object.freeze({', 'const KIND_LIMITS_RENAMED = Object.freeze({'), ['C03'])
  assert.equal(violations(r, 'C03').length, 0)
  assert.ok(blind(r, 'C03').length >= 1)
  const missingFile = runRules({ read: () => { throw new Error('ENOENT') } }, ['C01'])
  assert.ok(blind(missingFile, 'C01').length >= 1)
  assert.equal(summarize(missingFile).blind > 0, true)
})
