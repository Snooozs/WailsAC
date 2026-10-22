#!/usr/bin/env node
// A stand-in for the docker client, driven by a JSON file (OPS_FIXTURE) and writing every call to OPS_CALLS.
// It knows only the calls the scripts under test make; anything else exits 2 so that a new call is noticed.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const fixturePath = process.env.OPS_FIXTURE
const state = JSON.parse(readFileSync(fixturePath, 'utf8'))
const save = () => writeFileSync(fixturePath, JSON.stringify(state))
appendFileSync(process.env.OPS_CALLS, `docker ${args.join(' ')}\n`)
const out = (text) => process.stdout.write(text.endsWith('\n') || text === '' ? text : `${text}\n`)
const fail = (message, code = 1) => { process.stderr.write(`${message}\n`); process.exit(code) }
const flag = (name) => args.includes(name)
const formatOf = () => { const i = args.indexOf('--format'); return i >= 0 ? args[i + 1] : null }

const [command, ...rest] = args
if (state.fail?.[command] || (command === 'builder' && state.fail?.builder) || (command === 'image' && state.fail?.image)) fail(`docker: simulated failure of ${command}`)

if (command === 'ps') {
  const format = formatOf()
  if (flag('-q')) out((state.containers ?? []).map((c) => c.id).join('\n'))
  else if (format === '{{.Image}}') out((state.containers ?? []).map((c) => c.image).join('\n'))
  else fail(`docker ps: unexpected arguments ${args.join(' ')}`, 2)
} else if (command === 'inspect') {
  const ids = args.filter((a, i) => !a.startsWith('-') && i > 0 && args[i - 1] !== '--format' && a !== 'inspect')
  const format = formatOf()
  if (!format?.includes('com.docker.compose.project.working_dir')) fail('docker inspect: unexpected format', 2)
  out((state.containers ?? []).filter((c) => ids.includes(c.id)).map((c) => c.workdir ?? '').join('\n'))
} else if (command === 'exec') {
  // docker exec [-i] CONTAINER sh -c 'pg_dump ...'   |   docker exec -i CONTAINER pg_restore --list
  const restore = args.includes('pg_restore')
  if (restore) { state.restoreBytes = readFileSync(0).length; save(); if (state.fail?.restore) fail('pg_restore: error: simulated corrupt dump'); out('; Archive created') }
  else { if (state.fail?.dump) fail('pg_dump: error: simulated failure'); process.stdout.write(state.dump ?? 'PGDMP-fake-dump-bytes') }
} else if (command === 'images') {
  const format = formatOf()
  const repo = args.find((a, i) => i > 0 && !a.startsWith('-') && args[i - 1] !== '--format' && args[i - 1] !== '-f' && !a.startsWith('{{') && a !== 'dangling=true')
  if (flag('-q') && args.includes('dangling=true')) out((state.dangling ?? []).join('\n'))
  else if (format === '{{.Repository}}') out((state.images ?? []).map((i) => i.repo).join('\n'))
  else if (format === '{{.Tag}}\\t{{.CreatedAt}}' && repo) out((state.images ?? []).filter((i) => i.repo === repo).map((i) => `${i.tag}\t${i.created}`).join('\n'))
  else fail(`docker images: unexpected arguments ${args.join(' ')}`, 2)
} else if (command === 'rmi') {
  const ref = args[1]
  const running = (state.containers ?? []).some((c) => c.image === ref)
  if (running || state.rmiRefuses?.includes(ref)) fail(`Error response from daemon: conflict: unable to remove repository reference "${ref}" (must force) - container is using its referenced image`)
  const [repo, tag] = ref.split(':')
  state.images = (state.images ?? []).filter((i) => !(i.repo === repo && i.tag === tag))
  save()
  out(`Untagged: ${ref}`)
} else if (command === 'builder') {
  if (args[1] === 'prune') { state.builderPruned = true; save(); out('Total:\t0B') }
  else if (args[1] === 'du') out('ID  RECLAIMABLE  SIZE')
  else fail('docker builder: unexpected', 2)
} else if (command === 'image' && args[1] === 'prune') {
  state.imagePruned = true; save(); out('Total reclaimed space: 0B')
} else {
  fail(`docker: unexpected call ${args.join(' ')}`, 2)
}
