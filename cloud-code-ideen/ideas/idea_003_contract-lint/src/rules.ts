import { blankComments, blockAfter, numberAfter, quotedStrings, sameSet, setDiff, topLevelKeys } from './extract.ts'

export type Sources = { read(path: string): string }

export type Evidence = { file: string; detail: string }
export type Finding = {
  /** violation: contracts disagree. known-exception: documented, intentional difference.
   *  blind: the rule could not read what it needs (never a silent pass). note: information. */
  severity: 'violation' | 'known-exception' | 'blind' | 'note'
  message: string
  evidence: Evidence[]
}
export type RuleResult = { id: string; title: string; findings: Finding[] }

export const FILES = {
  ingressJs: 'Wails/stuff/server/ingress.js',
  serverLua: 'Wails/stuff/server/server.lua',
  clientLua: 'Wails/stuff/client/client.lua',
  manifest: 'Wails/fxmanifest.lua',
  authProtocolTs: 'Panel/apps/ingress-api/src/auth-protocol.ts',
  deliveryTs: 'Panel/apps/ingress-api/src/downstream-delivery.ts',
  handlersTs: 'Panel/apps/ingress-api/src/handlers.ts',
  hubTs: 'Panel/apps/server/src/realtime/hub.ts',
  adminTs: 'Panel/apps/server/src/routes/admin.ts',
  typesIndex: 'Panel/packages/types/src/index.ts',
  typesGlobe: 'Panel/packages/types/src/globe.ts',
} as const

/** Intentional differences. Each entry says why; a new, undocumented difference is a violation. */
export const KNOWN_EXCEPTIONS = {
  /** Handled inside ingress-api itself and never forwarded to the FiveM socket. */
  sessionLocalDownstreamTypes: ['session:invalidate'],
  /** Handler exists on the Lua side but no client sends it (trigger removed 2026-10-09, AGENTS.md). */
  dormantMessageKinds: ['vehicle_lock_request'],
  /** Accepted by ingress.js and Lua for compatibility; the Panel no longer sends it. */
  retiredRuntimeSettings: ['DisableBypassesForAdmins'],
} as const

type Ctx = { sources: Sources; findings: Finding[] }

function read(ctx: Ctx, file: string): string | null {
  try {
    return ctx.sources.read(file)
  } catch (error) {
    ctx.findings.push({ severity: 'blind', message: `cannot read ${file}: ${(error as Error).message}`, evidence: [{ file, detail: 'unreadable' }] })
    return null
  }
}

function strings(ctx: Ctx, file: string, pattern: RegExp, lang: 'js' | 'lua', bracket: '[' | '{' = '[', label = String(pattern)): string[] | null {
  const text = read(ctx, file)
  if (text === null) return null
  const block = blockAfter(text, pattern, lang, bracket)
  if (block === null) {
    ctx.findings.push({ severity: 'blind', message: `could not find ${label} in ${file}; this rule cannot judge until the extractor is updated`, evidence: [{ file, detail: label }] })
    return null
  }
  return quotedStrings(block)
}

function num(ctx: Ctx, file: string, pattern: RegExp, lang: 'js' | 'lua', label: string): number | null {
  const text = read(ctx, file)
  if (text === null) return null
  const value = numberAfter(text, pattern, lang)
  if (value === null) ctx.findings.push({ severity: 'blind', message: `could not read ${label} from ${file}`, evidence: [{ file, detail: label }] })
  return value
}

function violation(ctx: Ctx, message: string, ...evidence: Evidence[]) {
  ctx.findings.push({ severity: 'violation', message, evidence })
}

type Rule = { id: string; title: string; run: (ctx: Ctx) => void }

export const RULES: Rule[] = [
  {
    id: 'C01',
    title: 'Auth protocol version is the same in auth-protocol.ts, ingress.js and server.lua',
    run(ctx) {
      const ts = num(ctx, FILES.authProtocolTs, /export const AUTH_PROTOCOL_VERSION\s*=\s*([^;]+);/, 'js', 'AUTH_PROTOCOL_VERSION')
      const js = num(ctx, FILES.ingressJs, /const AUTH_PROTOCOL_VERSION\s*=\s*([^;]+);/, 'js', 'AUTH_PROTOCOL_VERSION')
      const lua = num(ctx, FILES.serverLua, /result\.protocolVersion\s*~=\s*(\d+)/, 'lua', 'protocolVersion check')
      if (ts === null || js === null || lua === null) return
      if (!(ts === js && js === lua)) {
        violation(ctx, `protocol versions disagree: panel=${ts}, ingress.js=${js}, server.lua=${lua}; every auth fails with malformed_authenticated_configuration`,
          { file: FILES.authProtocolTs, detail: String(ts) }, { file: FILES.ingressJs, detail: String(js) }, { file: FILES.serverLua, detail: String(lua) })
      }
    },
  },
  {
    id: 'C02',
    title: 'Downstream push types agree between the Panel hub, the ingress-api decoder and ingress.js',
    run(ctx) {
      const push = strings(ctx, FILES.ingressJs, /const ALLOWED_DOWNSTREAM_PUSH_TYPES\s*=\s*new Set\(\s*\[/, 'js', '[', 'ALLOWED_DOWNSTREAM_PUSH_TYPES')
      const hubRequired = strings(ctx, FILES.hubTs, /const REQUIRED_DOWNSTREAM_TYPES\s*=\s*new Set\(\s*\[/, 'js', '[', 'REQUIRED_DOWNSTREAM_TYPES')
      const hubBest = strings(ctx, FILES.hubTs, /const BEST_EFFORT_DOWNSTREAM_TYPES\s*=\s*new Set\(\s*\[/, 'js', '[', 'BEST_EFFORT_DOWNSTREAM_TYPES')
      const allowed = strings(ctx, FILES.deliveryTs, /const ALLOWED_DOWNSTREAM_TYPES\s*=\s*new Set\(\s*\[/, 'js', '[', 'ALLOWED_DOWNSTREAM_TYPES')
      const ack = strings(ctx, FILES.deliveryTs, /const ACKNOWLEDGEABLE_DOWNSTREAM_TYPES\s*=\s*new Set\(\s*\[/, 'js', '[', 'ACKNOWLEDGEABLE_DOWNSTREAM_TYPES')
      const raw = strings(ctx, FILES.deliveryTs, /const RAW_DOWNSTREAM_TYPES\s*=\s*new Set\(\s*\[/, 'js', '[', 'RAW_DOWNSTREAM_TYPES')
      if (!push || !hubRequired || !hubBest || !allowed || !ack || !raw) return

      const hubAll = [...hubRequired, ...hubBest]
      for (const type of setDiff(hubAll, allowed)) {
        violation(ctx, `"${type}" can be published by the Panel hub but ingress-api's decoder drops it (not in ALLOWED_DOWNSTREAM_TYPES): the Panel route waits for an ACK that never comes and fails with a timeout`,
          { file: FILES.hubTs, detail: 'listed in REQUIRED/BEST_EFFORT' }, { file: FILES.deliveryTs, detail: 'missing from ALLOWED_DOWNSTREAM_TYPES' })
      }
      for (const type of setDiff(allowed, hubAll)) {
        violation(ctx, `"${type}" is accepted by the decoder but the Panel hub refuses to publish it (not in REQUIRED/BEST_EFFORT)`,
          { file: FILES.deliveryTs, detail: 'in ALLOWED_DOWNSTREAM_TYPES' }, { file: FILES.hubTs, detail: 'missing' })
      }
      for (const type of setDiff(allowed, [...ack, ...raw])) {
        violation(ctx, `"${type}" is allowed but neither acknowledgeable nor raw: every delivery form is rejected`, { file: FILES.deliveryTs, detail: type })
      }
      for (const type of setDiff([...ack, ...raw], allowed)) {
        violation(ctx, `"${type}" is acknowledgeable/raw but not in ALLOWED_DOWNSTREAM_TYPES (dead entry)`, { file: FILES.deliveryTs, detail: type })
      }
      const expectedPush = setDiff(allowed, KNOWN_EXCEPTIONS.sessionLocalDownstreamTypes)
      for (const type of setDiff(push, expectedPush)) {
        violation(ctx, `"${type}" is a push type in ingress.js that the ingress-api decoder would not forward`, { file: FILES.ingressJs, detail: type }, { file: FILES.deliveryTs, detail: 'not allowed' })
      }
      for (const type of setDiff(expectedPush, push)) {
        violation(ctx, `"${type}" is forwarded by ingress-api but ingress.js does not accept it as a push type`, { file: FILES.deliveryTs, detail: type }, { file: FILES.ingressJs, detail: 'missing from ALLOWED_DOWNSTREAM_PUSH_TYPES' })
      }
    },
  },
  {
    id: 'C03',
    title: 'Secure client message kinds: client.lua senders, ingress.js KIND_LIMITS, server.lua handlers',
    run(ctx) {
      const client = read(ctx, FILES.clientLua)
      const ingress = read(ctx, FILES.ingressJs)
      const server = read(ctx, FILES.serverLua)
      if (client === null || ingress === null || server === null) return
      const clientClean = blankComments(client, 'lua')
      const sent = new Set<string>()
      for (const m of clientClean.matchAll(/secureSend\(\s*'([a-z_]+)'/g)) sent.add(m[1])
      for (const m of clientClean.matchAll(/secureSend\s*,\s*'([a-z_]+)'/g)) sent.add(m[1])
      const limitsBlock = blockAfter(ingress, /const KIND_LIMITS\s*=\s*Object\.freeze\(\s*\{/, 'js', '{')
      const handlersBlock = blockAfter(server, /local secureMessageHandlers\s*=\s*\{/, 'lua', '{')
      if (limitsBlock === null || handlersBlock === null || sent.size === 0) {
        ctx.findings.push({ severity: 'blind', message: 'could not extract KIND_LIMITS, secureMessageHandlers or the secureSend kinds', evidence: [] })
        return
      }
      const limits = new Set(topLevelKeys(limitsBlock, 'js'))
      const handlers = new Set(topLevelKeys(handlersBlock, 'lua'))
      for (const m of blankComments(server, 'lua').matchAll(/secureMessageHandlers\.([A-Za-z_]+)\s*=/g)) handlers.add(m[1])

      for (const kind of setDiff(sent, limits)) {
        violation(ctx, `client.lua sends "${kind}" but KIND_LIMITS has no entry: ingress.js answers unsupported_message_type and replaces the session, so every join ends in "Secure client transport failed"`,
          { file: FILES.clientLua, detail: `secureSend('${kind}')` }, { file: FILES.ingressJs, detail: 'missing from KIND_LIMITS' })
      }
      for (const kind of setDiff(limits, handlers)) {
        violation(ctx, `"${kind}" passes ingress.js (KIND_LIMITS) but server.lua has no handler: the player is disconnected with "unknown internal message type"`,
          { file: FILES.ingressJs, detail: kind }, { file: FILES.serverLua, detail: 'missing from secureMessageHandlers' })
      }
      for (const kind of setDiff(handlers, limits)) {
        if ((KNOWN_EXCEPTIONS.dormantMessageKinds as readonly string[]).includes(kind)) {
          ctx.findings.push({ severity: 'known-exception', message: `"${kind}" has a Lua handler but no ingress.js kind and no sender (documented dormant)`, evidence: [{ file: FILES.serverLua, detail: kind }] })
        } else {
          violation(ctx, `server.lua has a handler for "${kind}" that ingress.js can never deliver (not in KIND_LIMITS)`, { file: FILES.serverLua, detail: kind })
        }
      }
      for (const kind of setDiff(limits, sent)) {
        ctx.findings.push({ severity: 'note', message: `"${kind}" is accepted by ingress.js but client.lua has no secureSend('${kind}') call that this scan can see`, evidence: [{ file: FILES.clientLua, detail: kind }] })
      }
    },
  },
  {
    id: 'C04',
    title: 'The nine release files are the same set in server.lua (update, integrity) and admin.ts (publishRelease)',
    run(ctx) {
      const update = strings(ctx, FILES.serverLua, /local UPDATE_REQUIRED_FILES\s*=\s*\{/, 'lua', '{', 'UPDATE_REQUIRED_FILES')
      const integrity = strings(ctx, FILES.serverLua, /local INTEGRITY_CHECK_FILES\s*=\s*\{/, 'lua', '{', 'INTEGRITY_CHECK_FILES')
      const release = strings(ctx, FILES.adminTs, /const REQUIRED_RELEASE_FILES\s*=\s*\[/, 'js', '[', 'REQUIRED_RELEASE_FILES')
      if (!update || !integrity || !release) return
      const pairs: [string, string[], string, string[]][] = [
        ['UPDATE_REQUIRED_FILES', update, 'REQUIRED_RELEASE_FILES', release],
        ['UPDATE_REQUIRED_FILES', update, 'INTEGRITY_CHECK_FILES', integrity],
      ]
      for (const [nameA, a, nameB, b] of pairs) {
        if (!sameSet(a, b)) {
          violation(ctx, `${nameA} and ${nameB} differ: only in ${nameA}: [${setDiff(a, b).join(', ')}]; only in ${nameB}: [${setDiff(b, a).join(', ')}]`,
            { file: nameA === 'UPDATE_REQUIRED_FILES' ? FILES.serverLua : FILES.adminTs, detail: nameA }, { file: nameB === 'REQUIRED_RELEASE_FILES' ? FILES.adminTs : FILES.serverLua, detail: nameB })
        }
      }
      for (const [name, list] of [['UPDATE_REQUIRED_FILES', update], ['INTEGRITY_CHECK_FILES', integrity]] as const) {
        if (list.some((path) => path.includes('.wails-watermark'))) {
          violation(ctx, `${name} must never contain .wails-watermark (a per-installation file would make every server look tampered)`, { file: FILES.serverLua, detail: name })
        }
      }
    },
  },
  {
    id: 'C05',
    title: 'Update bundle size limits form one consistent chain (ingress.js, server.lua, admin.ts)',
    run(ctx) {
      const wsMax = num(ctx, FILES.ingressJs, /const MAX_INGRESS_WS_MESSAGE_BYTES\s*=\s*([^;]+);/, 'js', 'MAX_INGRESS_WS_MESSAGE_BYTES')
      const b64 = num(ctx, FILES.ingressJs, /const MAX_UPDATE_BUNDLE_BASE64_BYTES\s*=\s*([^;]+);/, 'js', 'MAX_UPDATE_BUNDLE_BASE64_BYTES')
      const luaFile = num(ctx, FILES.serverLua, /maxFileBytes\s*=\s*([\d\s*]+?)\s*,/, 'lua', 'UPDATE_LIMITS.maxFileBytes')
      const luaTotal = num(ctx, FILES.serverLua, /maxTotalBytes\s*=\s*([\d\s*]+?)\s*\}/, 'lua', 'UPDATE_LIMITS.maxTotalBytes')
      const adminB64 = num(ctx, FILES.adminTs, /const RESOURCE_MAX_BUNDLE_BASE64_BYTES\s*=\s*([^;]+);/, 'js', 'RESOURCE_MAX_BUNDLE_BASE64_BYTES')
      const adminTotal = num(ctx, FILES.adminTs, /const RESOURCE_MAX_BUNDLE_DECODED_BYTES\s*=\s*([^;]+);/, 'js', 'RESOURCE_MAX_BUNDLE_DECODED_BYTES')
      const adminFile = num(ctx, FILES.adminTs, /const RESOURCE_MAX_BUNDLE_FILE_DECODED_BYTES\s*=\s*([^;]+);/, 'js', 'RESOURCE_MAX_BUNDLE_FILE_DECODED_BYTES')
      if ([wsMax, b64, luaFile, luaTotal, adminB64, adminTotal, adminFile].some((v) => v === null)) return
      const checks: [boolean, string][] = [
        [luaTotal === adminTotal, `server.lua maxTotalBytes (${luaTotal}) != admin.ts decoded limit (${adminTotal})`],
        [luaFile === adminFile, `server.lua maxFileBytes (${luaFile}) != admin.ts per-file limit (${adminFile})`],
        [b64 === adminB64, `ingress.js base64 budget (${b64}) != admin.ts base64 limit (${adminB64})`],
        [b64 === Math.ceil((luaTotal as number) / 3) * 4, `base64 budget (${b64}) is not exactly the base64 expansion of the decoded total (${Math.ceil((luaTotal as number) / 3) * 4})`],
        [(wsMax as number) > (b64 as number), `WebSocket frame cap (${wsMax}) leaves no room above the base64 budget (${b64})`],
        [(luaFile as number) <= (luaTotal as number), `per-file limit (${luaFile}) exceeds the total (${luaTotal})`],
      ]
      for (const [ok, message] of checks) if (!ok) violation(ctx, message, { file: FILES.ingressJs, detail: 'bundle limits' }, { file: FILES.serverLua, detail: 'UPDATE_LIMITS' }, { file: FILES.adminTs, detail: 'RESOURCE_MAX_*' })
    },
  },
  {
    id: 'C06',
    title: 'MAX_PLAYER_IDENTIFIERS is the same in server.lua and handlers.ts',
    run(ctx) {
      const lua = num(ctx, FILES.serverLua, /MAX_PLAYER_IDENTIFIERS\s*=\s*(\d+)/, 'lua', 'MAX_PLAYER_IDENTIFIERS')
      const ts = num(ctx, FILES.handlersTs, /export const MAX_PLAYER_IDENTIFIERS\s*=\s*(\d+);/, 'js', 'MAX_PLAYER_IDENTIFIERS')
      if (lua === null || ts === null) return
      if (lua !== ts) violation(ctx, `identifier limits differ: server.lua=${lua}, handlers.ts=${ts}; a player above the lower limit joins and then fails every payload with invalid_body`, { file: FILES.serverLua, detail: String(lua) }, { file: FILES.handlersTs, detail: String(ts) })
    },
  },
  {
    id: 'C07',
    title: 'The policy configuration key limit is the same in ingress.js, server.lua and client.lua',
    run(ctx) {
      const js = num(ctx, FILES.ingressJs, /const MAX_POLICY_CONFIGURATION_KEYS\s*=\s*(\d+);/, 'js', 'MAX_POLICY_CONFIGURATION_KEYS')
      const luaLimit = (file: string) => {
        const text = read(ctx, file)
        if (text === null) return null
        const m = /same limit as MAX_POLICY_CONFIGURATION_KEYS[^\n]*\n\s*if count > (\d+) then return nil end/.exec(text)
        if (!m) ctx.findings.push({ severity: 'blind', message: `could not find the MAX_POLICY_CONFIGURATION_KEYS mirror in ${file}`, evidence: [{ file, detail: 'count > N' }] })
        return m ? Number(m[1]) : null
      }
      const server = luaLimit(FILES.serverLua)
      const client = luaLimit(FILES.clientLua)
      if (js === null || server === null || client === null) return
      if (!(js === server && server === client)) violation(ctx, `policy key limits differ: ingress.js=${js}, server.lua=${server}, client.lua=${client}; a new detection key beyond the lowest limit takes every server offline (2026-09-27)`, { file: FILES.ingressJs, detail: String(js) }, { file: FILES.serverLua, detail: String(server) }, { file: FILES.clientLua, detail: String(client) })
    },
  },
  {
    id: 'C08',
    title: 'Runtime setting keys: ingress.js allowlist and the server.lua validator accept the same names',
    run(ctx) {
      const ingress = read(ctx, FILES.ingressJs)
      const server = read(ctx, FILES.serverLua)
      if (ingress === null || server === null) return
      const booleans = blockAfter(ingress, /const RUNTIME_BOOLEAN_SETTING_KEYS\s*=\s*new Set\(\s*\[/, 'js', '[')
      const base = blockAfter(ingress, /const RUNTIME_SETTING_KEYS\s*=\s*new Set\(\s*\[/, 'js', '[')
      const rolling = blockAfter(ingress, /const ROLLING_RUNTIME_SETTING_KEYS\s*=\s*new Set\(\s*\[/, 'js', '[')
      const start = server.indexOf('function WailsSessionSecurityPrivate.validateRuntimeSettings')
      const end = start < 0 ? -1 : server.indexOf('\nend\n', start)
      if (booleans === null || base === null || rolling === null || start < 0 || end < 0) {
        ctx.findings.push({ severity: 'blind', message: 'could not extract the runtime setting key lists', evidence: [] })
        return
      }
      const jsKeys = new Set([...quotedStrings(booleans), ...quotedStrings(base), ...quotedStrings(rolling)])
      const luaText = blankComments(server.slice(start, end), 'lua')
      const luaKeys = new Set<string>()
      const luaBooleans = blockAfter(luaText, /local booleanKeys\s*=\s*\{/, 'lua', '{')
      if (luaBooleans) for (const key of topLevelKeys(luaBooleans, 'lua')) luaKeys.add(key)
      for (const m of luaText.matchAll(/key == '([A-Za-z]+)'/g)) luaKeys.add(m[1])
      if (luaKeys.size === 0) {
        ctx.findings.push({ severity: 'blind', message: 'found no accepted keys in validateRuntimeSettings', evidence: [{ file: FILES.serverLua, detail: 'validateRuntimeSettings' }] })
        return
      }
      for (const key of setDiff(jsKeys, luaKeys)) {
        violation(ctx, `"${key}" passes the ingress.js allowlist but server.lua's validateRuntimeSettings rejects it: the whole policy snapshot is dropped and the gate closes`, { file: FILES.ingressJs, detail: key }, { file: FILES.serverLua, detail: 'not accepted' })
      }
      for (const key of setDiff(luaKeys, jsKeys)) {
        violation(ctx, `"${key}" is accepted by server.lua but ingress.js rejects the auth response that carries it (total auth failure for that key)`, { file: FILES.serverLua, detail: key }, { file: FILES.ingressJs, detail: 'not in the allowlist' })
      }
      for (const key of KNOWN_EXCEPTIONS.retiredRuntimeSettings) {
        if (jsKeys.has(key) && luaKeys.has(key)) ctx.findings.push({ severity: 'known-exception', message: `"${key}" is retired but still accepted on both sides (compatibility)`, evidence: [] })
      }
    },
  },
  {
    id: 'C09',
    title: 'Release gates: *_MIN_VERSION constants versus the manifest version (information)',
    run(ctx) {
      const manifest = read(ctx, FILES.manifest)
      if (manifest === null) return
      const version = /^\s*version\s+'([^']+)'/m.exec(manifest)?.[1]
      if (!version) {
        ctx.findings.push({ severity: 'blind', message: 'no version in fxmanifest.lua', evidence: [{ file: FILES.manifest, detail: 'version' }] })
        return
      }
      const gates: { name: string; version: string; file: string }[] = []
      for (const file of [FILES.typesIndex, FILES.typesGlobe]) {
        const text = read(ctx, file)
        if (text === null) continue
        for (const m of blankComments(text, 'js').matchAll(/export const ([A-Z_]+_MIN_VERSION)\s*=\s*"([^"]+)"/g)) gates.push({ name: m[1], version: m[2], file })
      }
      const parse = (v: string) => v.split('.').map(Number)
      const cmp = (a: string, b: string) => {
        const [x, y] = [parse(a), parse(b)]
        for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
        return 0
      }
      for (const gate of gates) {
        if (!/^\d+\.\d+\.\d+$/.test(gate.version)) {
          violation(ctx, `${gate.name} is not a plain x.y.z version: "${gate.version}"`, { file: gate.file, detail: gate.name })
        } else if (cmp(gate.version, version) > 0) {
          ctx.findings.push({ severity: 'note', message: `${gate.name} = ${gate.version} is ahead of the manifest version ${version}: that feature stays dark until a release >= ${gate.version} is registered (rule 4: resource first, panel second)`, evidence: [{ file: gate.file, detail: gate.name }] })
        }
      }
    },
  },
]

export function runRules(sources: Sources, only?: string[]): RuleResult[] {
  return RULES.filter((rule) => !only || only.includes(rule.id)).map((rule) => {
    const ctx: Ctx = { sources, findings: [] }
    try {
      rule.run(ctx)
    } catch (error) {
      ctx.findings.push({ severity: 'blind', message: `rule crashed: ${(error as Error).message}`, evidence: [] })
    }
    return { id: rule.id, title: rule.title, findings: ctx.findings }
  })
}

export function summarize(results: RuleResult[]) {
  const count = (severity: Finding['severity']) => results.reduce((n, r) => n + r.findings.filter((f) => f.severity === severity).length, 0)
  return { violations: count('violation'), blind: count('blind'), knownExceptions: count('known-exception'), notes: count('note') }
}
