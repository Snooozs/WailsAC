import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diagnose, parseCfg, tokenizeLine, createAclModel } from '../src/index.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixture = (name: string) => readFileSync(join(here, '..', 'fixtures', name), 'utf8')
const ids = (cfg: string, resolveExec?: (p: string) => string | undefined) =>
  diagnose(cfg, { resolveExec: resolveExec ? (p) => resolveExec(p) : undefined }).findings.map((f) => f.id)

test('tokenizer: quotes, comments and semicolons', () => {
  assert.deepEqual(tokenizeLine('add_ace resource.Wails command allow # why').commands, [
    ['add_ace', 'resource.Wails', 'command', 'allow'],
  ])
  assert.deepEqual(tokenizeLine('   # whole line').commands, [])
  assert.deepEqual(tokenizeLine('// c-style').commands, [])
  assert.deepEqual(tokenizeLine('a "b c" ; d e').commands, [['a', 'b c'], ['d', 'e']])
  assert.deepEqual(tokenizeLine('sets sv_projectName "has # hash"').commands, [['sets', 'sv_projectName', 'has # hash']])
  assert.equal(tokenizeLine('set x "open').unterminated, true)
  assert.deepEqual(tokenizeLine('exec a//b.cfg').commands, [['exec', 'a//b.cfg']])
})

test('a correct config has no error and no warning', () => {
  const result = diagnose(fixture('good.cfg'))
  assert.equal(result.likelyReady, true)
  assert.deepEqual(result.summary, { errors: 0, warnings: 0, infos: 0 })
})

test('permissions below ensure are reported as order problems, not as missing', () => {
  const found = ids(fixture('order-wrong.cfg'))
  assert.deepEqual(found.filter((id) => id.startsWith('W0') && id !== 'W031').sort(), ['W002', 'W010b', 'W011b'])
  assert.ok(!found.includes('W001') && !found.includes('W010') && !found.includes('W011'))
})

test('the legacy install without the worker permission is flagged exactly once', () => {
  const result = diagnose(fixture('legacy-no-worker.cfg'))
  assert.deepEqual(result.findings.filter((f) => f.severity === 'error').map((f) => f.id), ['W011'])
  assert.match(result.findings[0].fix ?? '', /add_unsafe_worker_permission "Wails"/)
})

test('wrong spelling of the resource name is explained for every line', () => {
  const found = ids(fixture('wrong-case.cfg'))
  for (const expected of ['W005', 'W010c', 'W011c', 'W021']) assert.ok(found.includes(expected), expected)
})

test('onesync off is an error, unquoted resource names are accepted, start works', () => {
  const result = diagnose(fixture('onesync-off.cfg'))
  assert.deepEqual(result.findings.map((f) => f.id), ['W030', 'W023'])
  assert.match(result.findings[0].detail, /refuses to start the resource/)
  assert.equal(result.likelyReady, false)
})

test('missing onesync line is only informational', () => {
  const result = diagnose('add_ace resource.Wails command allow\nadd_unsafe_child_process_permission "Wails"\nadd_unsafe_worker_permission "Wails"\nensure Wails\n')
  assert.deepEqual(result.findings.map((f) => `${f.id}:${f.severity}`), ['W031:info'])
  assert.equal(result.likelyReady, true)
})

test('exec expansion keeps file order; unresolved includes are reported', () => {
  const files: Record<string, string> = { 'permissions.cfg': fixture('permissions.cfg') }
  const result = diagnose(fixture('exec-main.cfg'), { resolveExec: (p) => files[p] })
  assert.deepEqual(result.findings.map((f) => f.id), ['W040'])
  assert.equal(result.findings[0].where, 'server.cfg:3')
  assert.equal(result.likelyReady, true)
})

test('without the included file the permissions look missing and the include is flagged', () => {
  const result = diagnose(fixture('exec-main.cfg'))
  const found = result.findings.map((f) => f.id)
  assert.deepEqual(found.filter((id) => id === 'W040').length, 2)
  assert.ok(found.includes('W001') && found.includes('W010') && found.includes('W011'))
})

test('inheritance is accepted but disclosed; an explicit deny wins', () => {
  assert.deepEqual(ids(fixture('inherited.cfg')), ['W004'])
  const denied = diagnose(fixture('denied.cfg'))
  assert.deepEqual(denied.findings.map((f) => f.id), ['W003'])
  assert.equal(denied.findings[0].where, 'server.cfg:3')
})

test('managed convars and malformed lines are surfaced without blocking', () => {
  const result = diagnose(fixture('managed-convars.cfg'))
  assert.deepEqual(result.findings.map((f) => f.id), ['W041', 'W050', 'W050'])
  assert.equal(result.likelyReady, true)
})

test('add_ace on a sub-object does not grant the parent object', () => {
  const model = createAclModel(parseCfg('add_ace resource.Wails command.quit allow\n').commands)
  assert.equal(model.evaluate('resource.Wails', 'command').allowed, false)
  assert.equal(model.evaluate('resource.Wails', 'command.quit').allowed, true)
})

test('remove_ace and remove_principal revert earlier grants in file order', () => {
  const cfg = 'add_ace resource.Wails command allow\nremove_ace resource.Wails command allow\n'
  assert.equal(createAclModel(parseCfg(cfg).commands).evaluate('resource.Wails', 'command').allowed, false)
  const inherit = 'add_ace group.a command allow\nadd_principal resource.Wails group.a\nremove_principal resource.Wails group.a\n'
  assert.equal(createAclModel(parseCfg(inherit).commands).evaluate('resource.Wails', 'command').allowed, false)
})

test('exec loops cannot hang the parser', () => {
  const result = parseCfg('exec a.cfg\n', { resolveExec: () => 'exec a.cfg\n' })
  assert.ok(result.commands.length < 50)
})

test('byte order mark, CRLF and empty input are handled', () => {
  assert.equal(diagnose('﻿add_ace resource.Wails command allow\r\nensure Wails\r\n').findings.some((f) => f.id === 'W001'), false)
  const empty = diagnose('')
  assert.ok(empty.findings.some((f) => f.id === 'W020'))
  assert.equal(empty.likelyReady, false)
})

test('a command permission that appears only after ensure stays a single order finding', () => {
  const found = ids('ensure Wails\nadd_ace resource.Wails command allow\nadd_unsafe_child_process_permission "Wails"\nadd_unsafe_worker_permission "Wails"\n')
  assert.equal(found.filter((id) => id === 'W002').length, 1)
})

test('every location carries the file name, including lines from included files', () => {
  const files: Record<string, string> = { 'permissions.cfg': 'ensure Wails\n' }
  const result = diagnose('exec permissions.cfg\nadd_ace resource.Wails command allow\n', { resolveExec: (p) => files[p] })
  const order = result.findings.find((f) => f.id === 'W002')
  assert.equal(order?.where, 'server.cfg:2')
  for (const finding of result.findings) if (finding.where) assert.match(finding.where, /^[^\s:]+:\d+$/)
})

test('a suggested block is offered exactly when a permission/order problem exists', () => {
  assert.equal(diagnose(fixture('good.cfg')).suggestedBlock, undefined)
  assert.equal(diagnose(fixture('onesync-off.cfg')).suggestedBlock, undefined)
  const block = diagnose(fixture('order-wrong.cfg')).suggestedBlock ?? ''
  assert.deepEqual(
    block.split('\n').filter(Boolean),
    ['add_ace resource.Wails command allow', 'add_unsafe_child_process_permission "Wails"', 'add_unsafe_worker_permission "Wails"', 'ensure Wails'],
  )
  // the suggestion itself must pass the doctor
  assert.equal(diagnose(`set onesync on\n${block}\n`).likelyReady, true)
})

test('onesync_population is only demanded when the dashboard switch needs it', () => {
  const base = fixture('good.cfg')
  assert.equal(diagnose(base).findings.some((f) => f.id.startsWith('W032')), false)
  const off = { panel: { disableNpcPopulation: false } }
  assert.equal(diagnose(base, off).findings.some((f) => f.id.startsWith('W032')), false)
  const on = { panel: { disableNpcPopulation: true } }
  assert.deepEqual(diagnose(base, on).findings.filter((f) => f.id.startsWith('W032')).map((f) => f.id), ['W032'])
  const ok = diagnose(base.replace('set onesync on', 'set onesync on\nset onesync_population false'), on)
  assert.equal(ok.findings.some((f) => f.id.startsWith('W032')), false)
  const late = diagnose(base.replace('ensure Wails', 'ensure Wails\nset onesync_population false'), on)
  assert.deepEqual(late.findings.filter((f) => f.id.startsWith('W032')).map((f) => f.id), ['W032b'])
  const wrong = diagnose(base.replace('set onesync on', 'set onesync on\nset onesync_population true'), on)
  assert.equal(wrong.findings.find((f) => f.id === 'W032')?.where, 'server.cfg:6')
})
