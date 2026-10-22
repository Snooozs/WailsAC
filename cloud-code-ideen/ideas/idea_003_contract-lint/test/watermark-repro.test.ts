// Executes the REAL production decodeDownstreamMessage (read-only, via tools/load-panel-module.mjs)
// and a patched in-memory copy. Evidence level: function execution. Not the full Panel -> Redis ->
// ingress pipeline (that would need Redis and installed dependencies).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error plain .mjs helper
import { importPanelModule } from '../../../tools/load-panel-module.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const deliveryPath = 'Panel/apps/ingress-api/src/downstream-delivery.ts'

const envelope = (event: Record<string, unknown>) =>
  JSON.stringify({
    protocol: 'wails-downstream-delivery-v2',
    delivery: { id: 'a'.repeat(32), ackChannel: `wails:downstream:ack:${'b'.repeat(32)}` },
    target: { generation: '1', ownerToken: 'c'.repeat(64) },
    event,
  })

async function patchedCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'wails-delivery-'))
  const source = readFileSync(resolve(repo, deliveryPath), 'utf8')
  const patched = source.includes('"license_watermark"')
    ? source
    : source.replaceAll('  "console:execute",\n]);', '  "console:execute",\n  "license_watermark",\n]);')
  const target = join(dir, 'downstream-delivery.ts')
  writeFileSync(target, patched)
  return importPanelModule(target)
}

test('control: an acknowledged command type is decoded by the production function', async () => {
  const mod = await importPanelModule(deliveryPath)
  const decoded = mod.decodeDownstreamMessage(envelope({ type: 'console:execute', command: 'status' }))
  assert.equal(decoded?.event.type, 'console:execute')
  assert.equal(decoded?.delivery?.id, 'a'.repeat(32))
})

test('production state of license_watermark: dropped unless patch 0001 is already applied', async (t) => {
  const mod = await importPanelModule(deliveryPath)
  const decoded = mod.decodeDownstreamMessage(envelope({ type: 'license_watermark', value: 'f'.repeat(64) }))
  const alreadyFixed = readFileSync(resolve(repo, deliveryPath), 'utf8').includes('"license_watermark"')
  if (alreadyFixed) {
    t.diagnostic('patch 0001 is already applied in the repository')
    assert.notEqual(decoded, null)
  } else {
    t.diagnostic('BUG PRESENT: decodeDownstreamMessage returns null for license_watermark')
    assert.equal(decoded, null)
  }
})

test('patched copy accepts the watermark push but keeps every other restriction', async () => {
  const mod = await patchedCopy()
  const accepted = mod.decodeDownstreamMessage(envelope({ type: 'license_watermark', value: 'f'.repeat(64) }))
  assert.equal(accepted?.event.type, 'license_watermark')
  assert.equal(accepted?.forwardMessage.includes('protocol'), false, 'the delivery wrapper must be stripped before the FiveM socket')
  assert.equal(mod.decodeDownstreamMessage(envelope({ type: 'not:allowed' })), null)
  // Not a raw wake-up type: an unwrapped watermark message must still be refused.
  assert.equal(mod.decodeDownstreamMessage(JSON.stringify({ type: 'license_watermark', value: 'f'.repeat(64) })), null)
  // A top-level `type` next to a malformed wrapper must not be reinterpreted.
  assert.equal(mod.decodeDownstreamMessage(JSON.stringify({ type: 'license_watermark', protocol: 'x' })), null)
})
