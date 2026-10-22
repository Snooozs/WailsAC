import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHost, scriptText } from '../src/host.mjs'

const SCRIPT = () => scriptText('prune-docker-images.sh')
const image = (repo, tag, created) => ({ repo, tag, created })
const WEB = [
  image('wails-panel-web', 'latest', '2026-10-21 10:00:00 +0200 CEST'), image('wails-panel-web', 'deploy-e', '2026-10-20 10:00:00 +0200 CEST'), image('wails-panel-web', 'before-d', '2026-10-15 10:00:00 +0200 CEST'),
  image('wails-panel-web', 'rollback-c', '2026-10-10 10:00:00 +0200 CEST'), image('wails-panel-web', 'old-b', '2026-09-30 10:00:00 +0200 CEST'), image('wails-panel-web', 'old-a', '2026-09-01 10:00:00 +0200 CEST'),
]
const OTHERS = [image('wails-panel-server', 'latest', '2026-10-21 10:00:00 +0200 CEST'), image('wails-panel-server', 'x1', '2026-10-01 10:00:00 +0200 CEST'), image('redis', '7', '2026-01-01 10:00:00 +0200 CEST'), image('postgres', '16', '2025-12-01 10:00:00 +0200 CEST'), image('postgres', '15', '2025-01-01 10:00:00 +0200 CEST')]

async function prune({ images = [...WEB, ...OTHERS], containers = [], args = [], env = {}, fixture = {} } = {}) {
  const h = createHost({ images, containers, dangling: ['d1', 'd2', 'd3'], ...fixture })
  try {
    const result = await h.run(SCRIPT(), { args, env })
    const after = h.fixture()
    return { result, calls: h.calls_(), after, lines: result.stdout.split('\n'), tags: (repo) => after.images.filter((i) => i.repo === repo).map((i) => i.tag).sort() }
  } finally { h.cleanup() }
}

test('keeps :latest and the two newest other tags of each wails-panel repository, removes the rest, and leaves other repositories alone', async () => {
  const r = await prune()
  assert.equal(r.result.code, 0, r.result.stderr)
  assert.deepEqual(r.tags('wails-panel-web'), ['before-d', 'deploy-e', 'latest'])
  assert.deepEqual(r.tags('wails-panel-server'), ['latest', 'x1'])
  assert.deepEqual(r.tags('postgres'), ['15', '16'])
  assert.deepEqual(r.tags('redis'), ['7'])
  assert.deepEqual(r.lines.filter((l) => /^(keep|removed)/.test(l)), [
    'keep (backup)  wails-panel-server:x1', 'keep (backup)  wails-panel-web:deploy-e', 'keep (backup)  wails-panel-web:before-d',
    'removed        wails-panel-web:rollback-c', 'removed        wails-panel-web:old-b', 'removed        wails-panel-web:old-a',
  ])
  assert.match(r.result.stdout, /\n3 image tag\(s\) removed\n/)
})

test('the cache and the dangling layers are cleared once each, and in a real run only', async () => {
  const real = await prune()
  assert.equal(real.calls.filter((c) => c === 'docker builder prune -af').length, 1)
  assert.equal(real.calls.filter((c) => c === 'docker image prune -f').length, 1)
  assert.equal(real.after.builderPruned, true)
  const dry = await prune({ args: ['--dry-run'] })
  assert.ok(!dry.calls.some((c) => /prune|rmi/.test(c)), dry.calls.join(' | '))
  assert.ok(dry.calls.includes('docker builder du'))
  assert.ok(!dry.after.builderPruned && !dry.after.imagePruned)
})

test('--dry-run reports what would be removed and removes nothing', async () => {
  const r = await prune({ args: ['--dry-run'] })
  assert.equal(r.after.images.length, WEB.length + OTHERS.length)
  assert.deepEqual(r.lines.filter((l) => l.startsWith('would remove')), ['would remove   wails-panel-web:rollback-c', 'would remove   wails-panel-web:old-b', 'would remove   wails-panel-web:old-a'])
  assert.match(r.result.stdout, /3 dangling image\(s\)/)
  assert.match(r.result.stdout, /dry run: 3 image tag\(s\) would be removed/)
})

test('a tag that a container runs is kept and does not use up one of the backup slots', async () => {
  const r = await prune({ containers: [{ id: 'c1', image: 'wails-panel-web:rollback-c', workdir: '/x' }] })
  assert.deepEqual(r.tags('wails-panel-web'), ['before-d', 'deploy-e', 'latest', 'rollback-c'])
  assert.ok(r.lines.includes('keep (running) wails-panel-web:rollback-c'))
})

test('a running tag is recognised by its whole name: a longer tag that runs does not protect a shorter one', async () => {
  const r = await prune({ env: { KEEP_OLD: '0' }, images: [image('wails-panel-web', 'latest', '2026-10-21 10:00:00 +0200 CEST'), image('wails-panel-web', 'old-a', '2026-09-01 10:00:00 +0200 CEST'), image('wails-panel-web', 'old-a-extra', '2026-09-02 10:00:00 +0200 CEST')], containers: [{ id: 'c1', image: 'wails-panel-web:old-a-extra', workdir: '/x' }] })
  assert.deepEqual(r.tags('wails-panel-web'), ['latest', 'old-a-extra'])
  assert.ok(r.lines.includes('keep (running) wails-panel-web:old-a-extra'))
  assert.ok(!r.lines.includes('keep (running) wails-panel-web:old-a'))
})

test('IMAGE_PREFIX and KEEP_OLD change what is touched and how much survives', async () => {
  const none = await prune({ env: { KEEP_OLD: '0' } })
  assert.deepEqual(none.tags('wails-panel-web'), ['latest'])
  assert.deepEqual(none.tags('wails-panel-server'), ['latest'])
  const other = await prune({ env: { IMAGE_PREFIX: 'postgres', KEEP_OLD: '0' } })
  assert.deepEqual(other.tags('postgres'), [], 'a prefix that names postgres is taken at its word')
  assert.deepEqual(other.tags('wails-panel-web').length, WEB.length)
})

test('nothing to prune is not an error', async () => {
  const r = await prune({ images: [image('wails-panel-web', 'latest', '2026-10-21 10:00:00 +0200 CEST')], fixture: { dangling: [] } })
  assert.equal(r.result.code, 0)
  assert.match(r.result.stdout, /\n0 image tag\(s\) removed\n/)
})

test('untagged images are skipped; a repository name is matched at its start only', async () => {
  const r = await prune({ env: { KEEP_OLD: '0' }, images: [image('wails-panel-web', '<none>', '2026-10-01 10:00:00 +0200 CEST'), image('wails-panel-web', 'latest', '2026-10-21 10:00:00 +0200 CEST'), image('my-wails-panel-web', 'a', '2026-01-01 10:00:00 +0200 CEST'), image('my-wails-panel-web', 'b', '2026-01-02 10:00:00 +0200 CEST'), image('my-wails-panel-web', 'c', '2026-01-03 10:00:00 +0200 CEST')] })
  assert.deepEqual(r.tags('wails-panel-web').sort(), ['<none>', 'latest'])
  assert.equal(r.tags('my-wails-panel-web').length, 3)
})

test('the order is by creation time, newest first: the survivors are the newest, whatever the tag says', async () => {
  const r = await prune({ images: [image('wails-panel-web', 'latest', '2026-10-21 10:00:00 +0200 CEST'), image('wails-panel-web', 'zzz-oldest', '2026-01-01 10:00:00 +0200 CEST'), image('wails-panel-web', 'aaa-newer', '2026-10-01 10:00:00 +0200 CEST'), image('wails-panel-web', 'mmm-middle', '2026-05-01 10:00:00 +0200 CEST')], env: { KEEP_OLD: '1' } })
  assert.deepEqual(r.tags('wails-panel-web'), ['aaa-newer', 'latest'])
})

// ---- known gaps ----------------------------------------------------------------------------------------------------------

test('KNOWN GAP (F-041): the same unknown-flag problem: --dryrun clears the build cache and removes tags for real', async () => {
  for (const flag of ['--dryrun', '-n']) {
    const r = await prune({ args: [flag] })
    assert.ok(r.calls.includes('docker builder prune -af'), flag)
    assert.deepEqual(r.tags('wails-panel-web'), ['before-d', 'deploy-e', 'latest'], flag)
  }
})

test('KNOWN LIMIT: a refused removal is still counted as a removal, so the summary can say more than happened', async () => {
  const r = await prune({ fixture: { rmiRefuses: ['wails-panel-web:old-a'] } })
  assert.match(r.result.stdout, /\n3 image tag\(s\) removed\n/)
  assert.ok(r.tags('wails-panel-web').includes('old-a'))
  assert.ok(!r.lines.includes('removed        wails-panel-web:old-a'))
})

test('KNOWN LIMIT: creation times are compared as text, so two zones in one repository can swap two tags that are within the repeated hour of the clock change', async () => {
  const r = await prune({ images: [image('wails-panel-web', 'latest', '2026-10-30 10:00:00 +0100 CET'), image('wails-panel-web', 'first', '2026-10-25 02:30:00 +0200 CEST'), image('wails-panel-web', 'second', '2026-10-25 02:10:00 +0100 CET')], env: { KEEP_OLD: '1' } })
  assert.deepEqual(r.tags('wails-panel-web'), ['first', 'latest'], '"second" is 40 minutes newer in absolute time and is the one removed')
})

test('when docker cannot list its containers the run stops before any tag is removed (the cache and dangling layers were already cleared); prune-releases.sh behaves the opposite way', async () => {
  const r = await prune({ containers: [{ id: 'c1', image: 'wails-panel-web:old-a', workdir: '/x' }], fixture: { fail: { ps: true } } })
  assert.equal(r.result.code, 1)
  assert.ok(!r.calls.some((c) => c.startsWith('docker rmi')))
  assert.equal(r.tags('wails-panel-web').length, WEB.length)
  assert.ok(r.calls.includes('docker builder prune -af'))
})

const proposed = process.env.PROPOSED ? {} : { skip: 'PROPOSED=1 OPS_SCRIPT_DIR=<patched scripts> runs the tests of the proposed fix' }

test('PROPOSED (F-041): an unknown option is refused before the cache is touched; KEEP_OLD must be a whole number', proposed, async () => {
  for (const args of [['--dryrun'], ['-n'], ['--dry-run', 'x']]) {
    const r = await prune({ args })
    assert.equal(r.result.code, 2, args.join(' '))
    assert.ok(!r.calls.some((c) => /prune|rmi/.test(c)), args.join(' '))
  }
  const r = await prune({ env: { KEEP_OLD: '-1' } })
  assert.equal(r.result.code, 2)
  assert.ok(!r.calls.some((c) => /prune|rmi/.test(c)))
})
