// The module has to agree with the Panel on what "expired" means, and the notice copy rests on three facts about the Panel
// (renewing is not extending). The ingress function is executed; the other places are read and pinned, so a change there
// makes this test fail and sends a person back to the wording.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { expiry, iso, rng } from './load.mjs'
import { importPanelModule, repoPath } from '../../../tools/load-panel-module.mjs'

const read = (relative) => { try { return readFileSync(repoPath(relative), 'utf8') } catch { return null } }
const ingressSource = read('Panel/apps/ingress-api/src/lib/license-check.ts')
const skip = ingressSource === null && 'Panel sources not found'

test('the real ingress check and isExpired agree at the boundary and on 300 random offsets', { skip }, async () => {
  const mod = await importPanelModule('Panel/apps/ingress-api/src/lib/license-check.ts', {
    stubs: {
      '@wails/database': 'export const db = { license: { findUnique: async () => globalThis.__license } }',
      '@wails/crypto': `export * from ${JSON.stringify(`file://${repoPath('Panel/packages/crypto/src/index.ts')}`)}`,
      '@node-rs/argon2': 'export const hash = () => { throw new Error("stub") }; export const verify = () => { throw new Error("stub") }; export const Algorithm = {}',
    },
  })
  const T = Date.parse('2026-10-31T22:59:59.000Z')
  mock.timers.enable({ apis: ['Date'], now: T })
  try {
    const check = async (offset) => {
      globalThis.__license = { id: 'l', serverIp: '203.0.113.9', isBanned: false, expiresAt: new Date(T + offset) }
      const result = await mod.findLicenseByCallerIp('203.0.113.9')
      return { result, mine: expiry.isExpired(iso(T + offset), new Date(T)) }
    }
    for (const offset of [-1000, -1, 0, 1, 1000]) {
      const { result, mine } = await check(offset)
      assert.equal(result.ok, !mine, `offset ${offset}`)
      if (!result.ok) assert.equal(result.error, 'license_expired')
    }
    const r = rng(8)
    for (let i = 0; i < 300; i++) {
      const offset = Math.floor((r() - 0.5) * 3e9)
      const { result, mine } = await check(offset)
      assert.equal(result.ok, !mine, `offset ${offset}`)
    }
    globalThis.__license = { id: 'l', serverIp: '203.0.113.9', isBanned: false, expiresAt: null }
    assert.equal((await mod.findLicenseByCallerIp('203.0.113.9')).ok, true, 'lifetime')
  } finally {
    mock.timers.reset()
    delete globalThis.__license
  }
})

test('the other places that decide "expired" are pinned (read, not run)', { skip }, () => {
  const sites = [
    ['Panel/apps/server/src/middleware/api-auth.middleware.ts', 'apiKey.license.expiresAt < new Date()', 'API key use'],
    ['Panel/apps/server/src/routes/customer-discord-ids.ts', 'expiresAt: { gt: now }', 'Customer role in Discord'],
    ['Panel/apps/server/src/lib/license-access.ts', 'OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]', 'is any license usable'],
    ['Panel/apps/server/src/routes/licenses.ts', 'OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]', 'license list filter'],
    ['Panel/apps/ingress-api/src/maintenance.ts', 'OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]', 'metrics and cleanup'],
  ]
  for (const [file, text, what] of sites) {
    const source = read(file)
    assert.ok(source?.includes(text), `${what}: ${file} no longer contains ${text}`)
  }
})

test('the copy "open a ticket" rests on three facts: redeeming creates a license, the IP is unique, clearing it counts as a change', { skip }, () => {
  const redeem = read('Panel/apps/server/src/routes/redeem.ts')
  assert.match(redeem, /db\.license\.create\(/, 'redeeming a code creates a new license')
  assert.doesNotMatch(redeem, /db\.license\.update\(|expiresAt:\s*\{\s*increment/, 'and extends none')
  const licenses = read('Panel/apps/server/src/routes/licenses.ts')
  assert.match(licenses, /error: "ip_already_in_use"/, 'a pinned IP belongs to one license')
  assert.match(licenses, /SERVER_IP_CHANGE_COOLDOWN_MS = 7 \* 24 \* 60 \* 60 \* 1000/, 'one change a week for owners')
  assert.match(licenses, /Clearing counts as a change too/)
  const admin = read('Panel/apps/server/src/routes/admin.ts')
  assert.match(admin, /const base = action === "add" && license\.expiresAt < new Date\(\) \? new Date\(\) : license\.expiresAt/, 'only staff can extend, and an expired license is extended from now')
})
