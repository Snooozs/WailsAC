// A static ledger of every Redis write in the Panel's non-test source: which command, on which key, and what ends the key's
// life. It reads text; the executed half of this idea (the *.test.mjs files that talk to a real redis-server) is what shows
// the lifetimes are real. A write is "bounded" when the same call carries EX/PX/EXAT/PXAT, or when an expire/pexpire on the
// same key expression follows within a few lines (hash and sorted-set writes), or when it is a Lua script whose text
// sets one.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const CLIENTS = ['redis', 'webrtcState', 'authRedis', 'pipeline', 'publisher']
const WRITES = ['set', 'setex', 'setnx', 'hset', 'hsetnx', 'hmset', 'hincrby', 'zadd', 'sadd', 'rpush', 'lpush', 'incr', 'incrby', 'append']
const LIFETIMES = ['expire', 'pexpire', 'expireat', 'pexpireat']
const FOLLOW_LINES = 12

export function sourceFiles(root, dirs) {
  const out = []
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) { if (name !== 'node_modules') walk(path) } else if (/\.ts$/.test(name) && !/\.test\.ts$|\.d\.ts$/.test(name) && !/test-support/.test(path)) out.push(path)
    }
  }
  for (const d of dirs) walk(join(root, d))
  return out
}

// The text of a call's arguments, from just after "(" to the matching ")" (strings and template literals respected).
function argumentText(text, open) {
  let depth = 0
  let quote = null
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch
    else if (ch === '(') depth += 1
    else if (ch === ')') { depth -= 1; if (depth === 0) return text.slice(open + 1, i) }
  }
  return text.slice(open + 1)
}

// First argument of a call (up to the first top-level comma).
function firstArgument(args) {
  let depth = 0
  let quote = null
  for (let i = 0; i < args.length; i += 1) {
    const ch = args[i]
    if (quote) { if (ch === '\\') i += 1; else if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch
    else if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1
    else if (ch === ',' && depth === 0) return args.slice(0, i).trim()
  }
  return args.trim()
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length
const squash = (s) => s.replace(/\s+/g, ' ').trim()

export function scanSource(file, text) {
  const rows = []
  const chained = /\.multi\(\)/.test(text)
  const calls = []
  const direct = new RegExp(`\\b(${CLIENTS.join('|')})\\s*\\.\\s*(${[...WRITES, ...LIFETIMES].join('|')})\\s*\\(`, 'g')
  for (let m = direct.exec(text); m; m = direct.exec(text)) calls.push({ receiver: m[1], command: m[2], open: m.index + m[0].length - 1, at: m.index })
  if (chained) {
    // A call chained onto multi(): a line that starts with ".command(" and has a multi() within the ten lines above.
    const lines = text.split('\n')
    let offset = 0
    lines.forEach((line, i) => {
      const m = /^\s*\.(\w+)\s*\(/.exec(line)
      if (m && [...WRITES, ...LIFETIMES].includes(m[1]) && lines.slice(Math.max(0, i - 10), i).some((l) => /\.multi\(\)/.test(l))) {
        calls.push({ receiver: 'multi', command: m[1], open: offset + line.indexOf('(', m[0].indexOf('.') ), at: offset + m[0].indexOf('.') })
      }
      offset += line.length + 1
    })
  }
  calls.sort((a, b) => a.at - b.at)
  for (const call of calls) {
    if (LIFETIMES.includes(call.command)) continue
    const args = argumentText(text, call.open)
    const keyExpr = squash(firstArgument(args))
    const line = lineOf(text, call.at)
    let lifetime = null
    if (/["'](EX|PX|EXAT|PXAT)["']/.test(args) || call.command === 'setex') lifetime = 'inline'
    else {
      const after = text.slice(call.open).split('\n').slice(0, FOLLOW_LINES + 1).join('\n')
      const follow = new RegExp(`\\.(${LIFETIMES.join('|')})\\s*\\(\\s*${keyExpr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*,`)
      if (follow.test(after)) lifetime = 'followed'
    }
    rows.push({ file, line, receiver: call.receiver, command: call.command, key: keyExpr, lifetime })
  }
  return rows
}

// Lua scripts passed to eval: a template literal that contains redis.call("SET"|"INCR"|...) is a write; it is bounded when
// the script text also sets a lifetime for it.
export function scanScripts(file, text) {
  const rows = []
  const script = /(?:const\s+(\w+)\s*=\s*)`([^`]*redis\.call\([^`]*)`/g
  for (let m = script.exec(text); m; m = script.exec(text)) {
    const body = m[2]
    const writes = [...body.matchAll(/redis\.call\(\s*"(SET|INCR|HSET|ZADD|SADD|RPUSH|LPUSH|PUBLISH|DEL|PEXPIRE|EXPIRE)"/g)].map((x) => x[1])
    const mutating = writes.filter((w) => !['PUBLISH', 'DEL', 'PEXPIRE', 'EXPIRE'].includes(w))
    if (mutating.length === 0) continue
    const bounded = /redis\.call\(\s*"(PEXPIRE|EXPIRE)"/.test(body) || /"(EX|PX)"/.test(body)
    rows.push({ file, line: lineOf(text, m.index), name: m[1], writes: [...new Set(writes)], bounded })
  }
  return rows
}

export function buildLedger(root, dirs = ['Panel/apps/ingress-api/src', 'Panel/apps/server/src']) {
  const calls = []
  const scripts = []
  for (const path of sourceFiles(root, dirs)) {
    const text = readFileSync(path, 'utf8')
    const file = relative(root, path)
    calls.push(...scanSource(file, text))
    scripts.push(...scanScripts(file, text))
  }
  return { calls, scripts }
}

export function renderLedger({ calls, scripts }) {
  const out = ['# Redis write ledger', '',
    'Generated by `src/ledger.mjs` from the non-test source of `Panel/apps/ingress-api` and `Panel/apps/server`. A static reading (E2): the executed',
    'lifetimes are in the tests of this idea. "inline" = the same call sets EX/PX; "followed" = an expire/pexpire on the same key expression follows within',
    'twelve lines; "NONE" = nothing in sight ends the key.', '',
    '| Where | Call | Key | Ends by |', '|---|---|---|---|']
  for (const c of calls) out.push(`| ${c.file}:${c.line} | ${c.receiver}.${c.command} | \`${c.key.replace(/\|/g, '\\|')}\` | ${c.lifetime ?? '**NONE**'} |`)
  out.push('', '## Lua scripts that write', '', '| Where | Script | Commands | Sets a lifetime |', '|---|---|---|---|')
  for (const s of scripts) out.push(`| ${s.file}:${s.line} | ${s.name} | ${s.writes.join(', ')} | ${s.bounded ? 'yes' : '**NO**'} |`)
  return `${out.join('\n')}\n`
}
