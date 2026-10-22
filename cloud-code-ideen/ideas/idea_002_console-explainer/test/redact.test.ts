import { test } from 'node:test'
import assert from 'node:assert/strict'
import { redact } from '../src/redact.ts'

function prng(seed: number) {
  let s = seed >>> 0
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32)
}

const restore = (text: string, mapping: Record<string, string>) =>
  Object.entries(mapping).reduce((out, [placeholder, original]) => out.split(placeholder).join(original), text)

test('typical console excerpt: private data goes, support-relevant data stays', () => {
  const input = [
    '[ 04:03:40 ] [Wails] Detected public IP: 203.0.113.7.',
    'Player connected license:0123456789abcdef0123456789abcdef01234567 steam:110000112345678 discord:123456789012345678 ip:198.51.100.23',
    'Same player again from 198.51.100.23, ban id BAN-ID: 8f14e45f-ceea-4d12-9d0e-0a1b2c3d4e5f',
    'resource version 0.4.51 started at 04:03:41 on port 30120',
    'The Player Some Name Was manually banned for cheating',
    'webhook https://discord.com/api/webhooks/123456789012345678/AbCdEf_ghIJ-klMNopQRstuVWxyz0123456789 failed',
    'mail admin@example.org path C:\\Users\\Jane\\Desktop\\server and /home/jane/fx',
    'download https://panel.example/x?token=SECRET123&ok=1 with Authorization: Bearer abcdefghijklmnop',
  ].join('\n')
  const { text, mapping } = redact(input)
  for (const secret of ['203.0.113.7', '198.51.100.23', '0123456789abcdef0123456789abcdef01234567', '110000112345678', '123456789012345678', 'Some Name', 'AbCdEf_ghIJ', 'admin@example.org', 'Jane', 'jane', 'SECRET123', 'abcdefghijklmnop']) {
    assert.ok(!text.includes(secret), `leaked ${secret}\n${text}`)
  }
  for (const kept of ['8f14e45f-ceea-4d12-9d0e-0a1b2c3d4e5f', '0.4.51', '04:03:41', '30120', 'BAN-ID', 'ok=1', 'steam:', 'license:']) assert.ok(text.includes(kept), `lost ${kept}\n${text}`)
  // the same address maps to the same placeholder everywhere
  assert.equal(text.match(/<ip-\d+>/g)!.filter((p) => mapping[p] === '198.51.100.23').length, 2)
})

test('keepServerIp keeps only the address printed after "Detected public IP"', () => {
  const input = 'Detected public IP: 203.0.113.7. and a player at 203.0.113.99 and again 203.0.113.7 in a log'
  const kept = redact(input, { keepServerIp: true }).text
  assert.ok(kept.includes('Detected public IP: 203.0.113.7.'))
  assert.ok(!kept.includes('203.0.113.99'))
  assert.ok(kept.includes('and again 203.0.113.7 in a log'), 'the same server address stays readable everywhere')
  assert.ok(!redact(input).text.includes('203.0.113.7'))
})

test('IPv6, mapped addresses and look-alikes', () => {
  const { text } = redact('v6 2a00:1450:4001:81b::200e and fe80::1 and 2001:db8:0:0:0:0:0:1 loopback ::1 time 12:34:56 clock 04:03')
  assert.ok(!/2a00:1450|fe80::1|2001:db8/.test(text), text)
  assert.ok(text.includes('::1'))
  assert.ok(text.includes('12:34:56') && text.includes('04:03'))
  const octets = redact('version 10.0.19045.3 and ip 1.2.3.4 and 999.1.1.1')
  assert.ok(!octets.text.includes('1.2.3.4'))
  assert.ok(octets.text.includes('999.1.1.1'), 'not an address, nothing to hide')
})

test('property: random sensitive values never survive, and redaction is reversible and idempotent', () => {
  const rand = prng(20261022)
  const pick = (n: number) => Math.floor(rand() * n)
  const hex = (digits: number) => Array.from({ length: digits }, () => '0123456789abcdef'[pick(16)]).join('')
  for (let i = 0; i < 1500; i++) {
    const ip = `${1 + pick(223)}.${pick(256)}.${pick(256)}.${1 + pick(254)}`
    const steam = String(76561190000000000 + pick(1e9))
    const lic = hex(40)
    const token = hex(32 + pick(33))
    const discord = String(100000000000000000 + pick(9e15))
    const email = `u${hex(6)}@example.org`
    const lines = [
      `connect ${ip} port ${pick(65535)} at 0${pick(10)}:${10 + pick(50)}:${10 + pick(50)}`,
      `ids steam:${steam} license:${lic} discord:${discord}`,
      `token ${token}`,
      `contact ${email}`,
    ]
    const input = lines.join('\n')
    const { text, mapping } = redact(input)
    for (const secret of [ip, steam, lic, token, discord, email]) assert.ok(!text.includes(secret), `leaked ${secret} in ${text}`)
    assert.equal(restore(text, mapping), input, 'mapping must restore the original')
    assert.equal(redact(text).text, text, 'second pass must change nothing')
  }
})

test('placeholders stay stable inside one call and differ between values', () => {
  const { text } = redact('a 8.8.8.8 b 8.8.4.4 c 8.8.8.8')
  assert.equal(text, 'a <ip-1> b <ip-2> c <ip-1>')
})

test('empty, huge and hostile input', () => {
  assert.equal(redact('').text, '')
  const started = Date.now()
  redact('1.2.3.4 '.repeat(50_000))
  redact(':'.repeat(100_000))
  redact('a:'.repeat(50_000) + 'b')
  redact(('0123456789abcdef'.repeat(8) + ' ').repeat(5_000))
  assert.ok(Date.now() - started < 4000, `took ${Date.now() - started} ms`)
  assert.equal(redact('<img src=x onerror=alert(1)>').text, '<img src=x onerror=alert(1)>', 'text is returned as text; escaping is the renderer\'s job')
})

test('property: random IPv6 addresses (full and compressed spelling) never survive', () => {
  const rand = prng(7)
  const pick = (n: number) => Math.floor(rand() * n)
  const compress = (groups: string[]): string => {
    let best = -1
    let length = 0
    for (let i = 0; i < 8; ) {
      if (groups[i] !== '0') { i++; continue }
      let j = i
      while (j < 8 && groups[j] === '0') j++
      if (j - i > length) { best = i; length = j - i }
      i = j
    }
    if (length < 2) return groups.join(':')
    const left = groups.slice(0, best).join(':')
    const right = groups.slice(best + length).join(':')
    return `${left}::${right}`
  }
  let compressedSeen = 0
  for (let i = 0; i < 1500; i++) {
    const groups = Array.from({ length: 8 }, () => (rand() < 0.4 ? '0' : (1 + pick(0xfffe)).toString(16)))
    // never ::1 or ::, which are deliberately kept
    if (groups.slice(0, 7).every((g) => g === '0') && (groups[7] === '0' || groups[7] === '1')) continue
    const spelled = [groups.join(':'), compress(groups), compress(groups).toUpperCase()]
    for (const address of spelled) {
      const { text, mapping } = redact(`peer ${address} connected; peer=${address}.`)
      assert.ok(!text.toLowerCase().includes(address.toLowerCase()), `leaked ${address}: ${text}`)
      assert.equal(restore(text, mapping), `peer ${address} connected; peer=${address}.`)
      if (address.includes('::')) compressedSeen++
    }
  }
  assert.ok(compressedSeen > 500, `only ${compressedSeen} compressed samples`)
})

test('the console sentence "Detected public IP: <ipv6>." is handled with and without keepServerIp', () => {
  const line = '[Wails] Detected public IP: 2a00:1450:4001:81b::200e. '
  assert.ok(!redact(line).text.includes('2a00:1450'))
  assert.ok(redact(line, { keepServerIp: true }).text.includes('Detected public IP: 2a00:1450:4001:81b::200e.'))
})

test('player names are replaced in every template where Wails prints them (coloured and plain)', () => {
  const lines = [
    '^1BANNED^7 Zoë "Zed" Example ^8|^7 Category ^8|^7 BAN-ID: 8f14e45f-ceea-4d12-9d0e-0a1b2c3d4e5f',
    'BANNED (offline, queued) Plain Name | Category | BAN-ID: 8f14e45f-ceea-4d12-9d0e-0a1b2c3d4e5f',
    '^1BLOCKED BAN EVASION^7 Evader One ^8|^7 identifier match',
    '^3Joiner Name^7 [12] joined the server.',
    '[ 04:03:44 ] Leaver Name [7] disconnected.',
    '^3Rejected Name^7 [3] connection rejected: VPN',
    'The Player Cmd Name Was manually banned for cheating',
    'Unbanned Cmd Name.',
  ].join('\n')
  const { text, mapping } = redact(lines)
  for (const name of ['Zoë "Zed" Example', 'Plain Name', 'Evader One', 'Joiner Name', 'Leaver Name', 'Rejected Name', 'Cmd Name']) assert.ok(!text.includes(name), `leaked ${name}\n${text}`)
  assert.ok(text.includes('BAN-ID: 8f14e45f-ceea-4d12-9d0e-0a1b2c3d4e5f'), 'the ban id stays')
  assert.ok(text.includes('[12] joined the server.') && text.includes('[7] disconnected.') && text.includes('04:03:44'))
  assert.equal(restore(text, mapping), lines)
})

test('a name that appears outside the known templates is NOT detected (documented limit)', () => {
  assert.ok(redact('chat: Example Player says hello').text.includes('Example Player'))
})
