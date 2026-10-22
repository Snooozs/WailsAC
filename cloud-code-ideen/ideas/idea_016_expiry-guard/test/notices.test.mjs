import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DAY, expiry, iso, notices, rng } from './load.mjs'

const { planNotices, noticeKey, renderNotice, safeServerName } = notices
const END = Date.parse('2026-10-31T22:59:59.000Z')
const lic = (id = 'l1', over = {}) => ({ id, serverName: `Server ${id}`, licenseType: 'TRIAL', expiresAt: iso(END), ...over })
const at = (ms) => new Date(END - ms)
const stages = (licenses, now, sent = new Set(), options) => planNotices(licenses, now, sent, options).map((n) => n.stage)

test('a notice is due once the license is inside a stage and not before', () => {
  assert.deepEqual(stages([lic()], at(14 * DAY + 1)), [])
  assert.deepEqual(stages([lic()], at(14 * DAY)), [14])
  assert.deepEqual(stages([lic()], at(7 * DAY + 1)), [14])
  assert.deepEqual(stages([lic()], at(7 * DAY)), [7])
  assert.deepEqual(stages([lic()], at(3 * DAY)), [3])
  assert.deepEqual(stages([lic()], at(DAY)), [1])
  assert.deepEqual(stages([lic()], at(0)), [1])
  assert.deepEqual(stages([lic()], at(-1)), [0])
})

test('the notice carries what the message needs and a key built from license, end and stage', () => {
  const [n] = planNotices([lic('abc')], at(5 * DAY), new Set())
  assert.deepEqual(n, { key: `abc|${END}|7`, licenseId: 'abc', serverName: 'Server abc', licenseType: 'TRIAL', expiresAt: iso(END), stage: 7, msLeft: 5 * DAY })
  assert.equal(noticeKey('abc', END, 7), `abc|${END}|7`)
})

test('what was sent is not sent again, and a more urgent stage is still due', () => {
  const sent = new Set([noticeKey('l1', END, 14)])
  assert.deepEqual(stages([lic()], at(10 * DAY), sent), [])
  assert.deepEqual(stages([lic()], at(6 * DAY), sent), [7])
  sent.add(noticeKey('l1', END, 7))
  assert.deepEqual(stages([lic()], at(6 * DAY), sent), [])
  assert.deepEqual(stages([lic()], at(2 * DAY), sent), [3])
})

test('a job that was down sends the current stage once, not the backlog', () => {
  assert.deepEqual(stages([lic()], at(2 * DAY), new Set()), [3])
  assert.deepEqual(stages([lic()], at(-3 * DAY), new Set()), [0])
})

test('a stage already passed in the other direction blocks nothing wrongly: only sent keys of the same end count', () => {
  const sent = new Set([noticeKey('l1', END, 3)])
  assert.deepEqual(stages([lic()], at(6 * DAY), sent), [], 'told at a more urgent stage, a clock that went back says nothing new')
  assert.deepEqual(stages([lic('l1', { expiresAt: iso(END + 30 * DAY) })], at(2 * DAY), sent), [], 'its end is 32 days away, no stage yet')
  assert.deepEqual(stages([lic('l2')], at(2 * DAY), sent), [3], 'another license is unaffected')
})

test('a renewal starts again: the key contains the end', () => {
  const sent = new Set([noticeKey('l1', END, 14), noticeKey('l1', END, 7), noticeKey('l1', END, 3), noticeKey('l1', END, 1), noticeKey('l1', END, 0)])
  const renewed = lic('l1', { expiresAt: iso(END + 30 * DAY) })
  assert.deepEqual(stages([renewed], new Date(END + 20 * DAY), sent), [14])
  assert.deepEqual(stages([lic()], new Date(END + DAY), sent), [], 'the old end is done')
})

test('lifetime, banned, unreadable and long-gone licenses get nothing', () => {
  const now = at(2 * DAY)
  assert.deepEqual(stages([lic('a', { expiresAt: null })], now), [])
  assert.deepEqual(stages([lic('b', { isBanned: true })], now), [])
  assert.deepEqual(stages([lic('c', { expiresAt: 'soon' })], now), [])
  assert.deepEqual(stages([lic()], at(-7 * DAY)), [0], 'seven days after the end is still inside the window')
  assert.deepEqual(stages([lic()], at(-7 * DAY - 1)), [], 'one millisecond later it is not')
  assert.deepEqual(stages([lic()], at(-20 * DAY), new Set(), { expiredWindowDays: 30 }), [0])
  assert.deepEqual(stages([lic()], at(-2 * DAY), new Set(), { expiredWindowDays: 1 }), [])
})

test('output is ordered most urgent first, then nearest end, then id', () => {
  const list = [lic('z', { expiresAt: iso(END) }), lic('a', { expiresAt: iso(END) }), lic('late', { expiresAt: iso(END + DAY) }), lic('gone', { expiresAt: iso(END - 40 * DAY) })]
  const out = planNotices(list, at(-2 * DAY + 12 * 3_600_000), new Set())
  assert.deepEqual(out.map((n) => `${n.licenseId}:${n.stage}`), ['a:0', 'z:0', 'late:0'])
  const mixed = planNotices([lic('s7', { expiresAt: iso(END + 5 * DAY) }), lic('s3', { expiresAt: iso(END + 2 * DAY) }), lic('s14', { expiresAt: iso(END + 12 * DAY) })], new Date(END), new Set())
  assert.deepEqual(mixed.map((n) => n.licenseId), ['s3', 's7', 's14'])
})

test('simulation: a job that runs every 30 minutes for 40 days sends each stage exactly once', () => {
  const sent = new Set()
  const history = []
  for (let t = END - 20 * DAY; t <= END + 10 * DAY; t += 30 * 60_000) {
    for (const n of planNotices([lic()], new Date(t), sent)) { sent.add(n.key); history.push(n.stage) }
  }
  assert.deepEqual(history, [14, 7, 3, 1, 0])
})

test('simulation: random licenses and a flaky job never repeat, never skip ahead, never speak early or too late', () => {
  const r = rng(11)
  const licenses = Array.from({ length: 120 }, (_, i) => lic(`s${i}`, { expiresAt: i % 9 === 0 ? null : iso(END + Math.floor((r() - 0.5) * 50 * DAY)), isBanned: i % 11 === 0, licenseType: ['TRIAL', 'BASIC', 'PRO'][i % 3] }))
  const sent = new Set()
  const seen = new Map()
  let clock = END - 40 * DAY
  const stop = END + 30 * DAY
  let runs = 0
  while (clock < stop) {
    clock += Math.floor((5 + r() * 90) * 60_000) + (r() < 0.02 ? Math.floor(r() * 4 * DAY) : 0)
    runs++
    const out = planNotices(licenses, new Date(clock), sent)
    const perLicense = new Map()
    for (const n of out) {
      perLicense.set(n.licenseId, (perLicense.get(n.licenseId) ?? 0) + 1)
      const lc = licenses.find((l) => l.id === n.licenseId)
      assert.ok(lc.expiresAt !== null && !lc.isBanned, 'only licenses that can end and are not banned')
      assert.ok(!sent.has(n.key), 'never the same key twice')
      assert.equal(n.msLeft, Date.parse(lc.expiresAt) - clock)
      if (n.stage > 0) assert.ok(n.msLeft <= n.stage * DAY && n.msLeft >= 0, `stage ${n.stage} spoken with ${n.msLeft} left`)
      else assert.ok(n.msLeft < 0 && -n.msLeft <= 7 * DAY)
      const history = seen.get(n.licenseId) ?? []
      assert.ok(history.every((s) => s > n.stage), `stages must only get more urgent: ${history} then ${n.stage}`)
      seen.set(n.licenseId, [...history, n.stage])
    }
    for (const [id, count] of perLicense) assert.equal(count, 1, `${id} got ${count} notices in one run`)
    for (const n of out) sent.add(n.key)
  }
  assert.ok(runs > 500, String(runs))
  // a license whose whole life fell inside the run window was told at least once, at its last stage
  const covered = licenses.filter((l) => l.expiresAt !== null && !l.isBanned && Date.parse(l.expiresAt) - 7 * DAY > END - 40 * DAY && Date.parse(l.expiresAt) < END + 20 * DAY)
  assert.ok(covered.length > 30)
  for (const l of covered) assert.ok(seen.has(l.id), l.id)
})

test('the message: title by stage, end time, consequence, where to renew', () => {
  const view = (stage, extra = {}) => renderNotice({ key: 'k', licenseId: 'l', serverName: 'My Server', licenseType: 'TRIAL', expiresAt: iso(END), stage, msLeft: 0, ...extra }, { discordUrl: 'https://discord.gg/example', viewerZone: 'Europe/Berlin' })
  assert.equal(view(14).title, 'The Wails license for My Server ends within 14 days')
  assert.equal(view(7).title, 'The Wails license for My Server ends within 7 days')
  assert.equal(view(3).title, 'The Wails license for My Server ends within 3 days')
  assert.equal(view(1).title, 'The Wails license for My Server ends within 24 hours')
  assert.equal(view(0).title, 'The Wails license for My Server has expired')
  assert.match(view(7).description, /It ends on Oct 31, 2026, 22:59 UTC \(Oct 31, 2026, 23:59 GMT\+1\)\./)
  assert.match(view(7).description, /When it ends, Wails stops protecting this server and connected players are disconnected\./)
  assert.match(view(7).description, /To keep it running, open a ticket in our Discord \(https:\/\/discord\.gg\/example\) before then\./)
  assert.doesNotMatch(view(7).description, /redeem/i, 'redeeming a code creates a second license, it does not extend this one')
  assert.match(view(0).description, /To bring it back, open a ticket in our Discord \(https:\/\/discord\.gg\/example\)\./)
  assert.doesNotMatch(renderNotice({ key: 'k', licenseId: 'l', serverName: 'S', licenseType: 'TRIAL', expiresAt: iso(END), stage: 7, msLeft: 0 }).description, /\(\)|undefined|https/, 'without a link the sentence is whole')
  assert.match(view(0).description, /It ended on Oct 31, 2026, 22:59 UTC/)
  assert.match(view(0).description, /no longer protects this server/)
  assert.doesNotMatch(view(0).description, /When it ends/)
  assert.deepEqual(view(7).webhook.allowed_mentions, { parse: [] })
  assert.equal(view(7).webhook.embeds[0].title, view(7).title)
  assert.equal(view(7).webhook.embeds[0].description, view(7).description)
  assert.equal(view(7).webhook.content, '')
  assert.notEqual(view(14).webhook.embeds[0].color, view(3).webhook.embeds[0].color)
  assert.equal(view(1).webhook.embeds[0].color, view(0).webhook.embeds[0].color)
})

test('the message never explains how anything is detected or protected', () => {
  const words = /instrument|native|replicat|routing|bucket|convar|heartbeat|\bgate\b|onesync|state ?bag|threshold|executor|luraph|obfusc|detect|handshake|integrity/i
  for (const stage of [14, 7, 3, 1, 0]) {
    const text = renderNotice({ key: 'k', licenseId: 'l', serverName: 'S', licenseType: 'TRIAL', expiresAt: iso(END), stage, msLeft: 0 })
    assert.doesNotMatch(`${text.title}\n${text.description}`, words, `stage ${stage}`)
  }
})

test('the server name is attacker text: no mention, link, markdown, control or direction character survives', () => {
  const hostile = ['HTTPS://EVIL.EXAMPLE', 'HtTp://x', '@everyone', '@here', '<@&123456789012345678>', '<@123456789012345678>', '[click](https://evil.example)', 'https://evil.example', '`code`', '**bold**', '__u__', '~~s~~', '||spoiler||', '> quote', 'line1\nline2\r\n@everyone', 'x‮evil', 'a​b', '\u0007bell', '#', '</tag>']
  for (const name of hostile) {
    const safe = safeServerName(name)
    assert.doesNotMatch(safe, /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/, JSON.stringify(name))
    assert.doesNotMatch(safe, /(^|[^\\])[*_~`|>\[\]()<]/, `unescaped markdown in ${JSON.stringify(safe)}`)
    assert.doesNotMatch(safe, /@(?!​)/, `a mention can open in ${JSON.stringify(safe)}`)
    assert.doesNotMatch(safe, /https?:\/\//i, 'a link can open')
    const out = renderNotice({ key: 'k', licenseId: 'l', serverName: name, licenseType: 'TRIAL', expiresAt: iso(END), stage: 7, msLeft: 0 })
    assert.deepEqual(out.webhook.allowed_mentions, { parse: [] })
    assert.ok(out.title.length <= 256 && out.description.length <= 4096)
  }
  assert.equal(safeServerName(''), 'your server')
  assert.equal(safeServerName('   \n\t '), 'your server')
  assert.equal(safeServerName('x'.repeat(500)).length, 64)
  assert.ok(safeServerName('x'.repeat(500)).endsWith('…'))
  assert.equal(safeServerName('Plain Name 123'), 'Plain Name 123')
  assert.equal(safeServerName('Ünïcödé 日本語 🚀'), 'Ünïcödé 日本語 🚀')
})

test('plainServerName: one line of at most 64 characters, cut between code points, no direction override', () => {
  const { plainServerName } = expiry
  assert.equal(plainServerName('Plain Name 123'), 'Plain Name 123')
  assert.equal(plainServerName('  two\n lines\t here '), 'two lines here')
  assert.equal(plainServerName('x‮evil'), 'x evil', 'the override becomes a space instead of reversing what follows')
  assert.equal(plainServerName(''), 'Unnamed server')
  assert.equal(plainServerName(' \n', 'none'), 'none')
  assert.equal(plainServerName('x'.repeat(64)), 'x'.repeat(64), 'exactly 64 is kept whole')
  assert.equal(plainServerName('x'.repeat(65)), `${'x'.repeat(63)}…`)
  assert.equal(Array.from(plainServerName('🚀'.repeat(200))).length, 64)
  assert.equal(plainServerName('🚀'.repeat(64)), '🚀'.repeat(64))
  const stripped = [[0x00, 0x1f], [0x7f, 0x9f], [0x61c, 0x61c], [0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff]]
  for (const [from, to] of stripped) for (let c = from; c <= to; c++) assert.equal(plainServerName(`a${String.fromCharCode(c)}b`), 'a b', `U+${c.toString(16)}`)
  for (const c of [0x21, 0x7e, 0xa1, 0x61b, 0x61d, 0x2060, 0x2065, 0x206a, 0xfefe, 0xff00]) assert.equal(plainServerName(`a${String.fromCharCode(c)}b`), `a${String.fromCharCode(c)}b`, `U+${c.toString(16)} next to a stripped range is an ordinary character`)
  assert.equal(plainServerName('<b>@everyone</b>'), '<b>@everyone</b>', 'escaping is the caller\'s business: a page uses textContent, a message uses safeServerName')
})

test('safeServerName never cuts inside a surrogate pair or an escape (found by looking at the first version)', () => {
  const r = rng(11)
  const alphabet = ['a', 'b', '*', '_', '🚀', '日', '@', '\\', '`', 'https://', ' ', '‮', '\n']
  for (let i = 0; i < 2000; i++) {
    const name = Array.from({ length: Math.floor(r() * 120) }, () => alphabet[Math.floor(r() * alphabet.length)]).join('')
    const safe = safeServerName(name)
    assert.doesNotMatch(safe, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/, `lone surrogate for ${JSON.stringify(name)}`)
    assert.doesNotMatch(safe, /(^|[^\\])(\\\\)*\\(?=…$)/, `dangling backslash for ${JSON.stringify(name)}`)
    assert.doesNotMatch(safe, /(^|[^\\])[*_~`|>\[\]()<]/, `unescaped markdown for ${JSON.stringify(name)}`)
    assert.doesNotMatch(safe, /@(?!​)/)
    assert.equal(safe, safeServerName(name), 'deterministic')
  }
})

test('renderDigest: one message for several licenses, the single case is the plain notice, names stay safe', () => {
  const { renderDigest } = notices
  const mk = (serverName, stage, extra = {}) => ({ key: `k${serverName}${stage}`, licenseId: serverName, serverName, licenseType: 'TRIAL', expiresAt: iso(END), stage, msLeft: 0, ...extra })
  assert.throws(() => renderDigest([]), /at least one/)
  assert.deepEqual(renderDigest([mk('Solo', 7)]), renderNotice(mk('Solo', 7)), 'one license: exactly the normal message')
  const three = renderDigest([mk('Alpha', 7), mk('Beta', 7), mk('Gamma', 7)], { discordUrl: 'https://discord.gg/example', viewerZone: 'Europe/Berlin' })
  assert.equal(three.title, '3 of your Wails licenses need attention')
  assert.match(three.description, /^• \*\*Alpha\*\*: ends on Oct 31, 2026, 22:59 UTC \(Oct 31, 2026, 23:59 GMT\+1\)\n• \*\*Beta\*\*: ends on .*\n• \*\*Gamma\*\*: ends on /)
  assert.match(three.description, /When a license ends, Wails stops protecting that server and connected players are disconnected\./)
  assert.match(three.description, /open a ticket in our Discord \(https:\/\/discord\.gg\/example\)\.$/)
  assert.deepEqual(three.webhook.allowed_mentions, { parse: [] })
  assert.equal(three.webhook.embeds[0].description, three.description)
  assert.equal(three.webhook.embeds[0].color, notices.renderNotice(mk('A', 7)).webhook.embeds[0].color, 'only 7-day stages: the calmer colour')
  assert.equal(renderDigest([mk('A', 14), mk('B', 3)]).webhook.embeds[0].color, notices.renderNotice(mk('A', 3)).webhook.embeds[0].color, 'one urgent license makes the message urgent')
  assert.match(renderDigest([mk('A', 0), mk('B', 14)]).description, /• \*\*A\*\*: ended on Oct 31, 2026, 22:59 UTC\n• \*\*B\*\*: ends on/)
  // hostile names inside the list
  const hostile = renderDigest([mk('@everyone', 7), mk('[x](https://evil.example)', 7), mk('x‮evil', 7), mk('**b**', 7)])
  assert.doesNotMatch(hostile.description, /@(?!​)/)
  assert.doesNotMatch(hostile.description, /https?:\/\//)
  assert.doesNotMatch(hostile.description, /[‪-‮⁦-⁩]/)
  assert.equal(hostile.description.split('\n').filter((l) => l.startsWith('• ')).length, 4)
  // the size limits of an embed hold in the worst case: the cap, the "more" line, every name 64 characters of escapes
  const worst = renderDigest(Array.from({ length: 200 }, (_, i) => mk(`${'*'.repeat(62)}${i}`, 7)), { discordUrl: 'https://discord.gg/example', viewerZone: 'Australia/Sydney' })
  assert.equal(worst.description.split('\n').filter((l) => l.startsWith('• ')).length, 15)
  assert.match(worst.description, /…and 185 more\./)
  assert.ok(worst.title.length <= 256 && worst.description.length <= 4096, String(worst.description.length))
  const exactly15 = renderDigest(Array.from({ length: 15 }, (_, i) => mk(`S${i}`, 7)))
  assert.doesNotMatch(exactly15.description, /more\./, 'no "and N more" when everything fits')
  assert.match(renderDigest(Array.from({ length: 16 }, (_, i) => mk(`S${i}`, 7))).description, /…and 1 more\./)
  assert.doesNotMatch(`${three.title}\n${three.description}`, /instrument|native|replicat|routing|bucket|convar|heartbeat|\bgate\b|onesync|state ?bag|threshold|executor|luraph|obfusc|detect|handshake|integrity|redeem/i)
})

test('the title never promises more time than the license has: "within N days" holds for every time left in the stage', () => {
  const r = rng(5)
  for (let i = 0; i < 400; i++) {
    const msLeft = Math.floor(r() * 14 * DAY)
    const stage = expiry.stageOf(msLeft)
    const title = renderNotice({ key: 'k', licenseId: 'l', serverName: 'S', licenseType: 'TRIAL', expiresAt: iso(END), stage, msLeft }).title
    const days = /within (\d+) days/.exec(title)
    if (stage === 1) assert.ok(title.endsWith('within 24 hours') && msLeft <= DAY, title)
    else assert.ok(days && msLeft <= Number(days[1]) * DAY, `${title} with ${msLeft / DAY} days left`)
  }
  assert.doesNotMatch(renderNotice({ key: 'k', licenseId: 'l', serverName: 'S', licenseType: 'TRIAL', expiresAt: iso(END), stage: 14, msLeft: 9 * DAY }).title, /ends in/)
})
