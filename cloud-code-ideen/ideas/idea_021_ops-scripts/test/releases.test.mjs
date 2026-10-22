import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readlinkSync, writeFileSync, existsSync, symlinkSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHost, scriptText } from '../src/host.mjs'

const SCRIPT = () => scriptText('prune-releases.sh')

/** A host with releases r1 (oldest) .. rN (newest), one `current` link and the containers given by name -> release. */
async function prune({ names = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'], current = 'r4', running = [], args = [], env = {}, fixture = {}, setup } = {}) {
  const h = createHost({ containers: running.map((release, i) => ({ id: `c${i}`, image: 'x', workdir: `$RELEASES/${release}/Panel` })), ...fixture })
  try {
    const releases = join(h.dir, 'srv', 'releases')
    const link = join(h.dir, 'srv', 'current')
    names.forEach((n, i) => h.release(releases, n, (names.length - i) * 3))
    h.setFixture({ ...h.fixture(), containers: h.fixture().containers.map((c) => ({ ...c, workdir: c.workdir.replace('$RELEASES', releases) })) })
    if (current) h.link(join(releases, current), link)
    setup?.(h, releases, link)
    const result = await h.run(SCRIPT(), { args, env: { RELEASES_DIR: releases, CURRENT_LINK: link, ...env } })
    return { h, result, releases, link, left: existsSync(releases) ? readdirSync(releases).sort() : [], lines: result.stdout.split('\n') }
  } finally { /* cleaned by the caller through h.cleanup() */ }
}
const done = (r) => r.h.cleanup()

test('keeps the active release and the two newest others, removes the rest', async () => {
  const r = await prune()
  try {
    assert.equal(r.result.code, 0, r.result.stderr)
    assert.deepEqual(r.left, ['r4', 'r5', 'r6'])
    assert.deepEqual(r.lines.slice(0, 6), ['keep (backup)  r6', 'keep (backup)  r5', 'keep (active)  r4', 'removed        r3', 'removed        r2', 'removed        r1'])
    assert.match(r.result.stdout, /\n3 release\(s\) removed\n/)
  } finally { done(r) }
})

test('the active release is never removed, however old', async () => {
  const r = await prune({ current: 'r1' })
  try { assert.ok(r.left.includes('r1')); assert.deepEqual(r.left, ['r1', 'r5', 'r6']) } finally { done(r) }
})

test('a release that a running container was started from is never removed either', async () => {
  const r = await prune({ running: ['r2'] })
  try {
    assert.deepEqual(r.left, ['r2', 'r4', 'r5', 'r6'])
    assert.ok(r.lines.includes('keep (active)  r2'))
    assert.equal(r.h.calls_().filter((c) => c.startsWith('docker ps')).length, 1)
  } finally { done(r) }
})

test('two running releases are both protected, and a protected release does not use up a backup slot', async () => {
  const r = await prune({ running: ['r1', 'r2'] })
  try { assert.deepEqual(r.left, ['r1', 'r2', 'r4', 'r5', 'r6']) } finally { done(r) }
})

test('KEEP_OLD sets how many backups survive', async () => {
  const none = await prune({ env: { KEEP_OLD: '0' } })
  const four = await prune({ env: { KEEP_OLD: '4' } })
  try { assert.deepEqual(none.left, ['r4']); assert.deepEqual(four.left, ['r2', 'r3', 'r4', 'r5', 'r6']) } finally { done(none); done(four) }
})

test('--dry-run reports what would go and removes nothing', async () => {
  const r = await prune({ args: ['--dry-run'] })
  try {
    assert.deepEqual(r.left, ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'])
    assert.deepEqual(r.lines.slice(3, 6), ['would remove   r3', 'would remove   r2', 'would remove   r1'])
    assert.match(r.result.stdout, /dry run: 3 release\(s\) would be removed/)
  } finally { done(r) }
})

test('order is by modification time, not by name', async () => {
  const r = await prune({ names: ['zeta', 'alpha', 'mid', 'beta', 'omega'], current: 'omega', env: { KEEP_OLD: '1' } })
  try { assert.deepEqual(r.left, ['beta', 'omega']) } finally { done(r) }
})

test('only directories directly below the releases folder are candidates: files are ignored, a link is removed as a link, names with spaces work', async () => {
  const r = await prune({
    names: ['r1', 'r2', 'r3', 'r4'], current: 'r4', env: { KEEP_OLD: '0' },
    setup: (h, releases) => {
      writeFileSync(join(releases, 'note.txt'), 'x')
      h.release(join(h.dir, 'elsewhere'), 'precious', 1)
      symlinkSync(join(h.dir, 'elsewhere', 'precious'), join(releases, 'a-link'))
      h.release(releases, 'with space', 30)
    },
  })
  try {
    assert.ok(existsSync(join(r.h.dir, 'elsewhere', 'precious', 'Panel', 'marker')), 'the target of a link is never followed')
    assert.ok(!existsSync(join(r.releases, 'a-link')))
    assert.ok(existsSync(join(r.releases, 'note.txt')))
    assert.ok(!existsSync(join(r.releases, 'with space')))
    assert.deepEqual(r.left, ['note.txt', 'r4'])
  } finally { done(r) }
})

test('no releases directory: nothing happens and the exit code says so', async () => {
  const h = createHost({})
  try {
    const result = await h.run(SCRIPT(), { env: { RELEASES_DIR: join(h.dir, 'nope'), CURRENT_LINK: join(h.dir, 'current') } })
    assert.equal(result.code, 1)
    assert.match(result.stderr, /no releases directory at /)
    assert.deepEqual(h.calls_(), [])
  } finally { h.cleanup() }
})

test('a dangling or missing `current` protects nothing but does not stop the run', async () => {
  const r = await prune({ current: null, env: { KEEP_OLD: '1' } })
  try { assert.equal(r.result.code, 0); assert.deepEqual(r.left, ['r6']) } finally { done(r) }
})

test('a removal that fails stops the run: the releases after it are not touched', async () => {
  const r = await prune({
    setup: (h) => h.stand('rm', '#!/usr/bin/env bash\ncase "$*" in *r3*) echo "rm: cannot remove: Device or resource busy" >&2; exit 1 ;; esac\nexec /bin/rm "$@"\n'),
  })
  try {
    assert.notEqual(r.result.code, 0)
    assert.deepEqual(r.left, ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'], 'r3 is the first to be removed, fails, and nothing after it is tried')
  } finally { done(r) }
})

// ---- known gaps: today's behaviour, pinned so that a fix flips them on purpose ------------------------------------------

test('KNOWN GAP (F-041): an unknown flag is ignored and the script deletes for real: --dryrun, -n, --dry, -h', async () => {
  for (const flag of ['--dryrun', '-n', '--dry', '-h', 'dry-run']) {
    const r = await prune({ args: [flag] })
    try { assert.deepEqual(r.left, ['r4', 'r5', 'r6'], `${flag} removed three releases`) } finally { done(r) }
  }
  const second = await prune({ args: ['--keep', '--dry-run'] })
  try { assert.deepEqual(second.left, ['r4', 'r5', 'r6'], '--dry-run is only honoured as the first argument') } finally { done(second) }
})

test('KNOWN GAP (F-041): when docker cannot answer, the running releases are not protected and the run goes on', async () => {
  const r = await prune({ running: ['r2'], fixture: { fail: { ps: true } } })
  try {
    assert.equal(r.result.code, 0)
    assert.deepEqual(r.left, ['r4', 'r5', 'r6'], 'r2 was in use and is gone')
    assert.ok(!r.lines.includes('keep (active)  r2'))
  } finally { done(r) }
})

test('KEEP_OLD that is not a whole number: a word aborts the run (safe), a negative or fractional value keeps no backup (KNOWN GAP, F-041)', async () => {
  const word = await prune({ env: { KEEP_OLD: 'two' } })
  try { assert.equal(word.result.code, 1); assert.match(word.result.stderr, /two: unbound variable/); assert.equal(word.left.length, 6, 'nothing was removed') } finally { done(word) }
  for (const value of ['-1', '2.5']) {
    const r = await prune({ env: { KEEP_OLD: value } })
    try { assert.deepEqual(r.left, ['r4'], `KEEP_OLD=${value} -> only the active release`) } finally { done(r) }
  }
  const empty = await prune({ env: { KEEP_OLD: '' } })
  try { assert.deepEqual(empty.left, ['r4', 'r5', 'r6'], 'an empty value is the default 2') } finally { done(empty) }
})

test('a protected release protects only itself: r1 does not protect r10', async () => {
  const r = await prune({ names: ['r1', 'r10', 'r11', 'r12', 'r13', 'r14'], current: 'r1', env: { KEEP_OLD: '0' } })
  try { assert.deepEqual(r.left, ['r1']) } finally { done(r) }
})

// ---- proposed fixes (patches/0003) ---------------------------------------------------------------------------------------
const proposed = process.env.PROPOSED ? {} : { skip: 'PROPOSED=1 OPS_SCRIPT_DIR=<patched scripts> runs the tests of the proposed fix' }

test('PROPOSED (F-041): anything but no argument or --dry-run is refused with exit 2 and removes nothing', proposed, async () => {
  for (const args of [['--dryrun'], ['-n'], ['--dry'], ['-h'], ['dry-run'], ['--keep', '--dry-run'], ['--dry-run', 'x']]) {
    const r = await prune({ args })
    try { assert.equal(r.result.code, 2, args.join(' ')); assert.match(r.result.stderr, /usage: /); assert.equal(r.left.length, 6, `${args.join(' ')}: nothing removed`) } finally { done(r) }
  }
})

test('PROPOSED (F-041): when docker cannot list the running containers nothing is removed', proposed, async () => {
  const r = await prune({ running: ['r2'], fixture: { fail: { ps: true } } })
  try { assert.equal(r.result.code, 1); assert.match(r.result.stderr, /docker did not list the running containers; not pruning/); assert.equal(r.left.length, 6) } finally { done(r) }
})

test('PROPOSED (F-041): KEEP_OLD must be a whole number', proposed, async () => {
  for (const value of ['two', '-1', '2.5', ' 2']) {
    const r = await prune({ env: { KEEP_OLD: value } })
    try { assert.equal(r.result.code, 2, JSON.stringify(value)); assert.match(r.result.stderr, /KEEP_OLD must be a whole number/); assert.equal(r.left.length, 6) } finally { done(r) }
  }
  const ok = await prune({ env: { KEEP_OLD: '0' } })
  try { assert.deepEqual(ok.left, ['r4']) } finally { done(ok) }
})
