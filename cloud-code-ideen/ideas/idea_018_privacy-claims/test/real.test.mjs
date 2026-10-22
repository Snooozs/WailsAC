// The ledger against the real repository: what the privacy policy says today, what the checks answer today, and that every
// gap has a finding that exists. Skipped when the repository around this workspace is not there.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { CHECKS, EXPECTED, GAP_FINDING, HOSTS, LEDGER, REPO_ROOT, fsRepo, realItems, realRepoAvailable, runAll } from './load.mjs'

const skip = !realRepoAvailable && 'the Panel sources are not next to this workspace'

test('every sentence of the policy is in the ledger with the words it was reviewed with', { skip }, async () => {
  const items = await realItems()
  assert.deepEqual(items.map((i) => i.id), LEDGER.map((e) => e.id))
  assert.deepEqual(items.map((i) => i.fp), LEDGER.map((e) => e.fp))
  assert.equal(items.length, 42)
})

test('every check answers the way the ledger says, and the answers are not accidents of an empty result', { skip }, async () => {
  const results = runAll({ repo: fsRepo(REPO_ROOT), items: await realItems() })
  for (const check of CHECKS) {
    const r = results.get(check.id)
    assert.equal(r.verdict, EXPECTED[check.id], `${check.id}: ${r.facts.join(' / ')}`)
    assert.ok(r.facts.length > 0, `${check.id} says something`)
  }
  assert.equal([...results.values()].filter((r) => r.verdict === 'unreadable').length, 0)
})

test('evidence points at lines that really contain what it quotes', { skip }, async () => {
  const repo = fsRepo(REPO_ROOT)
  const results = runAll({ repo, items: await realItems() })
  let checked = 0
  for (const [id, r] of results) {
    for (const e of r.evidence) {
      const line = (repo.read(e.file) ?? '').split('\n')[e.line - 1] ?? ''
      assert.equal(line.trim().slice(0, 160), e.text, `${id}: ${e.file}:${e.line}`)
      checked++
    }
  }
  assert.ok(checked > 30, `${checked} pieces of evidence`)
})

test('every gap is recorded as a finding that exists in FINDINGS.md', () => {
  const findings = new URL('../../../FINDINGS.md', import.meta.url)
  assert.ok(existsSync(findings))
  const text = readFileSync(findings, 'utf8')
  for (const [check, id] of Object.entries(GAP_FINDING)) {
    assert.equal(EXPECTED[check], 'gap', `${check} has a finding and is not a gap`)
    assert.match(text, new RegExp(`^#+ ${id}\\b`, 'm'), `${id} (for ${check}) is in FINDINGS.md`)
  }
  for (const [check, verdict] of Object.entries(EXPECTED)) if (verdict === 'gap') assert.ok(GAP_FINDING[check], `${check} is a gap without a finding`)
})

const SAMPLE = {
  'cdn.discordapp.com': ['Discord', 'DISCORD'], 'discord.com': ['discord'], 'docs.fivem.net': ['model pictures from docs.fivem.net', 'DOCS.FIVEM.NET'],
  'basemaps.cartocdn.com': ['CARTO', 'carto'], 'tiles.basemaps.cartocdn.com': ['carto', 'CARTO'], 'gibs.earthdata.nasa.gov': ['NASA', 'Earthdata', 'nasa'],
  'www.googleapis.com': ['Google Drive', 'google'], 'oauth2.googleapis.com': ['Google', 'GOOGLE'], 'blackbox.ipinfo.app': ['ipinfo.app', 'IPINFO'],
  'api.steampowered.com': ['Steam', 'Valve', 'steam'], 'integrate.api.nvidia.com': ['NVIDIA', 'nvidia'],
}
const FAMILY = { 'cdn.discordapp.com': 'discord', 'discord.com': 'discord', 'basemaps.cartocdn.com': 'carto', 'tiles.basemaps.cartocdn.com': 'carto', 'www.googleapis.com': 'google', 'oauth2.googleapis.com': 'google' }

test('each host the code contacts is counted as disclosed by its own name and no other; links and namespaces never are', () => {
  const every = Object.values(SAMPLE).flat()
  for (const [host, d] of Object.entries(HOSTS)) {
    assert.match(d.why, /\w+ \w+/, `${host} has a reason`)
    assert.ok(['browser', 'server', 'both', 'none'].includes(d.contact), host)
    if (d.contact === 'none') { for (const text of every) assert.equal(d.mention.test(text), false, `${host} must not be disclosed by "${text}"`); continue }
    assert.ok(SAMPLE[host], `${host} has sample sentences in this test`)
    for (const text of SAMPLE[host]) assert.ok(d.mention.test(text), `${host} is disclosed by "${text}"`)
    assert.equal(d.mention.test('We process some data on our servers.'), false, `${host} is not disclosed by nothing`)
    for (const [other, texts] of Object.entries(SAMPLE)) {
      if (other === host || (FAMILY[host] && FAMILY[host] === FAMILY[other])) continue
      for (const text of texts) assert.equal(d.mention.test(text), false, `${host} must not be disclosed by "${text}" (the sentence for ${other})`)
    }
  }
  assert.deepEqual(Object.keys(HOSTS).filter((h) => HOSTS[h].contact !== 'none').sort(), Object.keys(SAMPLE).sort(), 'every contacted host has samples and every sample is for a contacted host')
})
