import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adviseIp, canonicalizeIp, parseIpv6, serializeIpv6 } from '../src/ip-advisor.ts'
// @ts-expect-error plain .mjs helper
import { importPanelModule } from '../../../tools/load-panel-module.mjs'

const real = await importPanelModule('Panel/packages/crypto/src/index.ts', {
  stubs: { '@node-rs/argon2': 'export const hash = () => { throw new Error("argon2 stub") }; export const verify = hash' },
})
const reference = (value: string): string | null => real.canonicalizeIpAddress(value)
const mine = (value: string): string | null => canonicalizeIp(value)?.canonical ?? null

// Deterministic PRNG so a failure is reproducible.
function prng(seed: number) {
  let s = seed >>> 0
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32)
}

test('differential: canonicalization equals the production function on a fixed corpus', () => {
  const corpus = [
    '1.2.3.4', ' 1.2.3.4 ', '01.2.3.4', '1.2.3', '1.2.3.4.5', '256.1.1.1', '1.2.3.-4', '0.0.0.0', '255.255.255.255',
    '::', '::1', '::ffff:1.2.3.4', '::ffff:0102:0304', '::FFFF:1.2.3.4', '0:0:0:0:0:ffff:1.2.3.4', '::1.2.3.4',
    '2001:db8::1', '2001:DB8:0:0:0:0:0:1', '2001:db8:0:0:1:0:0:1', '2001:db8::1:0:0:1', '1:0:0:2:0:0:0:3',
    'fe80::1%eth0', 'fe80::1', 'fc00::1', 'ff02::1', '1::2::3', ':::', '1:2:3:4:5:6:7:8', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7::',
    '::1:2:3:4:5:6:7', '12345::1', 'g::1', '1.2.3.4:30120', '[::1]', 'localhost', 'example.com', '', '   ', '1..2.3', '2001:db8::',
    '0::0', '0:0:0:0:0:0:0:1', '::2', '64:ff9b::1.2.3.4', '2a00:1450:4001:81b::200e',
  ]
  for (const value of corpus) assert.equal(mine(value), reference(value), `input ${JSON.stringify(value)}`)
})

test('differential: randomized IPv4 and IPv6 strings (seeded) agree with production', () => {
  const rand = prng(20261022)
  const pick = (n: number) => Math.floor(rand() * n)
  const hex = (digits: number) => Array.from({ length: digits }, () => '0123456789abcdefABCDEF'[pick(22)]).join('')
  let compared = 0
  let valid4 = 0
  let valid6 = 0
  for (let i = 0; i < 4000; i++) {
    const kind = pick(5)
    let value: string
    if (kind === 0) value = Array.from({ length: 4 }, () => String(pick(300))).join('.')
    else if (kind === 1) value = Array.from({ length: 8 }, () => hex(1 + pick(4))).join(':')
    else if (kind === 2) {
      const left = Array.from({ length: pick(5) }, () => hex(1 + pick(4))).join(':')
      const right = Array.from({ length: pick(5) }, () => hex(1 + pick(4))).join(':')
      value = `${left}::${right}`
    } else if (kind === 3) {
      const zeros = Array.from({ length: 8 }, () => (rand() < 0.6 ? '0' : hex(1 + pick(2)))).join(':')
      value = zeros
    } else value = `::ffff:${Array.from({ length: 4 }, () => String(pick(256))).join('.')}`
    assert.equal(mine(value), reference(value), `input ${JSON.stringify(value)}`)
    const result = canonicalizeIp(value)
    if (result?.family === 4) valid4++
    else if (result) valid6++
    compared++
  }
  assert.equal(compared, 4000)
  // Guard against a vacuous test: agreement on "both reject" proves nothing.
  assert.ok(valid4 >= 400 && valid6 >= 400, `too few valid samples: v4=${valid4} v6=${valid6}`)
})

test('serializer compresses the leftmost longest zero run only when it has two groups', () => {
  assert.equal(serializeIpv6([0x2001, 0xdb8, 0, 0, 1, 0, 0, 1]), '2001:db8::1:0:0:1')
  assert.equal(serializeIpv6([1, 0, 2, 0, 3, 0, 4, 0]), '1:0:2:0:3:0:4:0')
  assert.equal(serializeIpv6([0, 0, 0, 0, 0, 0, 0, 0]), '::')
  assert.deepEqual(parseIpv6('::1'), [0, 0, 0, 0, 0, 0, 0, 1])
})

test('classification and advice for the mistakes customers actually make', () => {
  const kind = (value: string) => adviseIp(value).klass
  assert.equal(kind('203.0.113.7'), 'documentation')
  assert.equal(kind('8.8.8.8'), 'public')
  assert.equal(kind('192.168.1.20'), 'private')
  assert.equal(kind('10.1.2.3'), 'private')
  assert.equal(kind('172.16.0.1'), 'private')
  assert.equal(kind('172.32.0.1'), 'public')
  assert.equal(kind('100.64.0.1'), 'cgnat')
  assert.equal(kind('100.128.0.1'), 'public')
  assert.equal(kind('127.0.0.1'), 'loopback')
  assert.equal(kind('::1'), 'loopback')
  assert.equal(kind('169.254.10.1'), 'link-local')
  assert.equal(kind('0.0.0.0'), 'unspecified')
  assert.equal(kind('::'), 'unspecified')
  assert.equal(kind('224.0.0.1'), 'multicast')
  assert.equal(kind('255.255.255.255'), 'broadcast')
  assert.equal(kind('fc00::1'), 'unique-local')
  assert.equal(kind('fe80::1'), 'link-local')
  assert.equal(kind('2001:db8::1'), 'documentation')
  assert.equal(kind('2a00:1450:4001:81b::200e'), 'public')
  assert.equal(kind('::ffff:192.168.1.1'), 'private', 'IPv4-mapped addresses are judged as IPv4, like the Panel stores them')
  assert.equal(adviseIp('8.8.8.8').level, 'good')
  assert.equal(adviseIp('0.0.0.0').level, 'error')
  assert.equal(adviseIp('192.168.1.20').level, 'warn')
})

test('cleanup of pasted values matches what a customer would copy from the console', () => {
  const withPort = adviseIp('8.8.8.8:30120')
  assert.equal(withPort.canonical, '8.8.8.8')
  assert.ok(withPort.notes.some((n) => /port :30120/.test(n)))
  assert.equal(adviseIp('[2a00:1450:4001:81b::200e]:30120').canonical, '2a00:1450:4001:81b::200e')
  assert.equal(adviseIp('http://8.8.8.8:30120/info.json').canonical, '8.8.8.8')
  const trailing = adviseIp('8.8.8.8.')
  assert.equal(trailing.canonical, '8.8.8.8')
  assert.ok(trailing.notes.some((n) => /trailing dot/.test(n)))
  const host = adviseIp('play.example.com')
  assert.equal(host.canonical, null)
  assert.ok(host.notes.some((n) => /hostname/.test(n)))
  assert.ok(adviseIp('010.0.0.1').notes.some((n) => /leading zeros/.test(n)))
  assert.ok(adviseIp('fe80::1%eth0').notes.some((n) => /zone id/.test(n)))
  assert.equal(adviseIp('').level, 'error')
  assert.equal(adviseIp('   ').canonical, null)
})

test('every advice mentions the weekly change lock, except when nothing can be pinned', () => {
  for (const value of ['8.8.8.8', '192.168.0.2', '100.64.0.9', '2a00:1450:4001:81b::200e']) {
    assert.ok(adviseIp(value).notes.some((n) => /once every 7 days/.test(n)), value)
  }
  assert.equal(adviseIp('nonsense').canonical, null)
})

test('what the advisor accepts is exactly what the Panel would store', () => {
  for (const value of ['8.8.8.8', '::ffff:8.8.8.8', '2A00:1450:4001:81B::200E', '::1']) {
    assert.equal(adviseIp(value).canonical, reference(value), value)
  }
})

test('range boundaries are exact on both sides', () => {
  const kind = (value: string) => adviseIp(value).klass
  const table: [string, string][] = [
    ['100.63.255.255', 'public'], ['100.64.0.0', 'cgnat'], ['100.127.255.255', 'cgnat'], ['100.128.0.0', 'public'],
    ['172.15.255.255', 'public'], ['172.16.0.0', 'private'], ['172.31.255.255', 'private'], ['172.32.0.0', 'public'],
    ['192.167.255.255', 'public'], ['192.168.0.0', 'private'], ['192.168.255.255', 'private'], ['192.169.0.0', 'public'],
    ['9.255.255.255', 'public'], ['10.0.0.0', 'private'], ['10.255.255.255', 'private'], ['11.0.0.0', 'public'],
    ['126.255.255.255', 'public'], ['127.0.0.0', 'loopback'], ['127.255.255.255', 'loopback'], ['128.0.0.0', 'public'],
    ['169.253.255.255', 'public'], ['169.254.0.0', 'link-local'], ['169.254.255.255', 'link-local'], ['169.255.0.0', 'public'],
    ['198.17.255.255', 'public'], ['198.18.0.0', 'reserved'], ['198.19.255.255', 'reserved'], ['198.20.0.0', 'public'],
    ['223.255.255.255', 'public'], ['224.0.0.0', 'multicast'], ['239.255.255.255', 'multicast'], ['240.0.0.0', 'reserved'],
    ['255.255.255.254', 'reserved'], ['255.255.255.255', 'broadcast'], ['0.255.255.255', 'unspecified'], ['1.0.0.0', 'public'],
    ['192.0.2.1', 'documentation'], ['198.51.100.9', 'documentation'], ['203.0.113.255', 'documentation'], ['203.0.114.0', 'public'],
  ]
  for (const [value, expected] of table) assert.equal(kind(value), expected, value)
  const v6: [string, string][] = [
    ['fbff::1', 'reserved'], ['fc00::', 'unique-local'], ['fdff::1', 'unique-local'], ['fe00::1', 'reserved'],
    ['fe80::', 'link-local'], ['febf::1', 'link-local'], ['fec0::1', 'reserved'], ['feff::1', 'reserved'], ['ff00::1', 'multicast'],
    ['2000::1', 'public'], ['3fff::1', 'public'], ['4000::1', 'reserved'], ['2001:db8:ffff::1', 'documentation'], ['2001:db9::1', 'public'],
  ]
  for (const [value, expected] of v6) assert.equal(kind(value), expected, value)
})
