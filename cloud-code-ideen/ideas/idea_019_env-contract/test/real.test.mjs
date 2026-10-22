// The rules run on the repository this folder lives in. What they say is checked against the files by other means (a plain
// text search of the compose file and the example), so that a rule which stops looking is noticed here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PATHS, REPO_ROOT, SERVICES, checkContract, fsRepo, inventory, readInput, realRepoAvailable } from './load.mjs'

const skip = !realRepoAvailable && 'the Panel sources are not next to this workspace'
const repo = fsRepo(REPO_ROOT)
const read = (path) => readFileSync(`${REPO_ROOT}/${path}`, 'utf8')
const stripComments = (text) => text.split('\n').filter((l) => !l.trim().startsWith('#')).map((l) => l.replace(/\s+#.*$/, '')).join('\n')
const wholeWord = (text, name) => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(text)

let loaded
const input = () => { loaded ??= readInput(repo); return loaded }
const findings = () => checkContract(input().input)

test('the real compose file is read completely: every service a plain search finds, no line left unread', { skip }, () => {
  const { input: i, notes } = input()
  assert.deepEqual(notes, [])
  const lines = read(PATHS.compose).split('\n')
  const start = lines.findIndex((l) => l === 'services:')
  const names = []
  for (let n = start + 1; n < lines.length; n++) {
    if (/^\S/.test(lines[n])) break
    const m = /^ {2}([A-Za-z0-9_.-]+):\s*(#.*)?$/.exec(lines[n])
    if (m) names.push(m[1])
  }
  assert.ok(names.length >= 6, `${names.length} services`)
  assert.deepEqual(Object.keys(i.compose.services), names)
  for (const spec of SERVICES.filter((s) => s.provider === 'compose')) assert.ok(spec.name in i.compose.services, `${spec.name} is a service of the compose file`)
})

test('oracle: the parser finds exactly the ${…} references that a plain search of the compose text finds', { skip }, () => {
  const text = stripComments(read(PATHS.compose))
  const expected = [...text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]).sort()
  const parsed = Object.values(input().input.compose.services).flatMap((s) => s.references.map((r) => r.name)).sort()
  assert.ok(expected.length > 20, `the compose file has ${expected.length} references`)
  assert.deepEqual(parsed, expected)
})

test('oracle: every environment key of the compose file sits under the service the parser put it in', { skip }, () => {
  const lines = read(PATHS.compose).split('\n')
  for (const service of Object.values(input().input.compose.services)) {
    const start = lines.findIndex((l) => l === `  ${service.name}:`)
    assert.ok(start >= 0, service.name)
    let end = lines.findIndex((l, i) => i > start && /^ {2}[A-Za-z0-9_.-]+:\s*$/.test(l))
    if (end < 0) end = lines.length
    const block = lines.slice(start, end).join('\n')
    for (const key of Object.keys(service.environment)) assert.ok(new RegExp(`^ +(- )?${key}[:=]?`, 'm').test(block), `${service.name} ${key}`)
  }
})

test('every finding is confirmed by a search that does not use the rules', { skip }, () => {
  const compose = stripComments(read(PATHS.compose))
  const example = read(PATHS.example)
  const deploy = read(PATHS.deploy)
  for (const f of findings()) {
    if (f.rule === 'E1' && f.service !== 'discord-bot') {
      const block = input().input.compose.services[f.service]
      assert.ok(!(f.name in block.environment) && !(f.name in block.buildArgs), `${f.service} ${f.name} is not passed`)
      assert.ok(!wholeWord(compose, f.name) || f.name === 'WEB_URL', `${f.name} does not appear in the compose file`)
    }
    if (f.rule === 'E2') assert.ok(!wholeWord(example, f.name), `${f.name} is not in the example`)
    if (f.rule === 'E3') assert.ok(wholeWord(example, f.name) && !compose.includes(`\${${f.name}`) && !wholeWord(deploy, f.name), `${f.name}: in the example, not substituted in compose, not in deploy`)
    if (f.rule === 'E4') assert.ok(wholeWord(compose, f.name), `${f.name} is in the compose file`)
    for (const e of f.evidence) assert.ok(read(e.file).split('\n')[e.line - 1]?.includes(e.text.replace(/^# /, '').slice(0, 20)), `${f.rule} ${f.name}: evidence ${e.file}:${e.line}`)
  }
})

test('the findings of the real repository, by rule, service and variable', { skip }, () => {
  assert.deepEqual(findings().map((f) => `${f.severity} ${f.rule} ${f.service} ${f.name}`), [
    'error E1 ingress-api STEAM_API_KEY',
    'warn E1 server WEB_URL',
    'warn E2 server DEVLOG_PRIVATE_KEY',
    'warn E3 (example) INGRESS_URL',
    'warn E3 (example) STEAM_API_KEY',
    'warn E5 ingress-api PANEL_API_URL',
    'info E1 ingress-api EVIDENCE_PENDING_MAX_BYTES',
    'info E1 ingress-api EVIDENCE_UPLOAD_BUDGET_BYTES_PER_HOUR',
    'info E1 ingress-api GEOIP_DB_DIR',
    'info E1 ingress-api GOOGLE_DRIVE_ROOT_FOLDER',
    'info E1 server DISCORD_CUSTOMER_ROLE_ID',
    'info E1 web NEXT_PUBLIC_DISCORD_URL',
    'info E1 web NEXT_PUBLIC_SITE_URL',
    'info E4 server TURN_REALM',
  ])
})

test('F-037: the key is documented, read with an empty default, and not passed to the ingress container', { skip }, () => {
  const steam = findings().find((f) => f.rule === 'E1' && f.name === 'STEAM_API_KEY')
  assert.equal(steam.severity, 'error')
  assert.equal(steam.evidence[0].file, 'Panel/apps/ingress-api/src/handlers.ts')
  assert.match(steam.evidence[0].text, /process\.env\.STEAM_API_KEY \?\? ""/)
  assert.equal(steam.evidence[1].file, PATHS.example)
  assert.match(read(PATHS.example), /^STEAM_API_KEY=/m)
  const ingress = input().input.compose.services['ingress-api']
  assert.ok(!('STEAM_API_KEY' in ingress.environment))
  assert.deepEqual(ingress.envFile, [], 'no env_file that could carry it either')
})

test('the inventory covers every service and lists no variable twice for one service', { skip }, () => {
  const rows = inventory(input().input)
  assert.deepEqual([...new Set(rows.map((r) => r.service))], SERVICES.map((s) => s.name))
  const keys = rows.map((r) => `${r.service}:${r.name}`)
  assert.equal(new Set(keys).size, keys.length)
  const find = (service, name) => rows.find((r) => r.service === service && r.name === name)
  assert.equal(find('server', 'DATABASE_URL').providedBy, 'compose environment')
  assert.equal(find('ingress-api', 'STEAM_API_KEY').providedBy, '—')
  assert.equal(find('web', 'NODE_ENV')?.providedBy ?? 'Dockerfile ENV', 'Dockerfile ENV')
  assert.ok(rows.length > 60, `${rows.length} rows`)
})

test('the bot reads its configuration through a parameter, and the example documents every variable it reads', { skip }, () => {
  const bot = findings().filter((f) => f.service === 'discord-bot')
  assert.deepEqual(bot, [])
  const rows = inventory(input().input).filter((r) => r.service === 'discord-bot')
  assert.ok(rows.length > 25, `${rows.length} bot variables`)
  assert.ok(rows.every((r) => r.documented))
})
