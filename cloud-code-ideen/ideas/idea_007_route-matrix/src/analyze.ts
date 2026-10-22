// Builds the route/guard matrix from file summaries. Pure: no file system, no TypeScript compiler.
// Express semantics modelled: middleware runs in registration order; `app.use(prefix, mw, router)`
// runs `mw` for EVERY request under `prefix` that reaches that line, so a middleware attached to an
// earlier mount also guards every router mounted after it ("fall-through"). That is the case a
// reviewer misses by reading one router file.
import type { FileSummary, RouteDecl, Unit } from './extract.ts'

export type Vocabulary = {
  chain: { session: string[]; admin: string[]; origin: string[]; audit: string[]; apiKey: string[]; secret: string[] }
  perm: string[]
  /** Owner (or platform staff with a temporary window / explicit membership). */
  owner: string[]
  /** Any member of the license, even one without granted permissions (the dashboard scope). */
  member: string[]
  entitlement: string[]
  scope: string[]
}

/** Names this analysis recognises as access control in the Panel. Stale names are reported (rule R8). */
export const PANEL_VOCABULARY: Vocabulary = {
  chain: {
    session: ['requireAuth'],
    admin: ['requireAdmin'],
    origin: ['requireTrustedOrigin'],
    audit: ['discordAuditMiddleware'],
    apiKey: ['apiAuthMiddleware'],
    secret: ['requireTrialBotSecret'],
  },
  perm: ['getLicenseForPermission'],
  owner: ['getLicenseForOwnerOrPlatformAdmin', 'getLicenseForExplicitPlatformAdminMembership'],
  member: ['getOwnedLicense'],
  entitlement: ['hasActiveAccessibleLicense', 'hasResourceDownloadEntitlement'],
  scope: ['getAccessibleLicenseWhere', 'getPermanentAccessibleLicenseWhere'],
}

export const trackedCallNames = (v: Vocabulary): string[] => [...v.perm, ...v.owner, ...v.member, ...v.entitlement, ...v.scope]

export type ChainEntry = { name: string; line: number; via: 'global' | 'fall-through' | 'mount' | 'router' | 'route'; file: string }
export type Evidence = { kind: 'perm' | 'owner' | 'member' | 'entitlement' | 'scope' | 'admin-check' | 'user'; name: string; detail: string; via: string[] }
export type Row = {
  id: string
  method: string
  path: string
  file: string
  line: number
  router: string
  chain: ChainEntry[]
  evidence: Evidence[]
  class: string
  audited: boolean
  validation: { body: string; query: string }
  list: { capped: number; uncapped: Array<{ line: number; model: string }> }
  rateLimit: string[]
  verifies: string[]
  statuses: number[]
  flags: string[]
}
export type Finding = { rule: string; severity: 'violation' | 'warn' | 'info' | 'blind'; row: string | null; where: string; message: string }
export type Matrix = { rows: Row[]; findings: Finding[] }

export type Input = {
  entry: string
  summaries: Record<string, FileSummary>
  resolveImport: (from: string, spec: string) => string | null
  vocabulary?: Vocabulary
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const MAX_DEPTH = 4

const prefixMatches = (prefix: string | null, fullPath: string): boolean => {
  if (prefix === null || prefix === '/' || prefix === '') return true
  return fullPath === prefix || fullPath.startsWith(`${prefix}/`)
}
const joinPath = (prefix: string | null, path: string): string => {
  const p = (prefix ?? '').replace(/\/$/, '')
  return `${p}${path.startsWith('/') ? path : `/${path}`}` || '/'
}

type Walk = {
  evidence: Evidence[]
  parses: Set<string>
  readsBody: boolean
  readsQuery: boolean
  refsUser: boolean
  checksAdmin: boolean
  adminReturns: number
  rateLimit: Set<string>
  verifies: Set<string>
  uncapped: Array<{ line: number; model: string }>
  capped: number
}

export function buildMatrix(input: Input): Matrix {
  const vocab = input.vocabulary ?? PANEL_VOCABULARY
  const { summaries, resolveImport } = input
  const entry = summaries[input.entry]
  if (!entry) throw new Error(`entry file ${input.entry} was not summarised`)

  const kindOf = new Map<string, Evidence['kind']>()
  for (const n of vocab.perm) kindOf.set(n, 'perm')
  for (const n of vocab.owner) kindOf.set(n, 'owner')
  for (const n of vocab.member) kindOf.set(n, 'member')
  for (const n of vocab.entitlement) kindOf.set(n, 'entitlement')
  for (const n of vocab.scope) kindOf.set(n, 'scope')

  const lookupUnit = (file: string, name: string): { file: string; unit: Unit } | null => {
    // hasOwn: a call named `toString` or `constructor` must not resolve to Object.prototype members.
    const own = (record: Record<string, any> | undefined, key: string) => (record && Object.hasOwn(record, key) ? record[key] : undefined)
    const local = own(summaries[file]?.units, name) as Unit | undefined
    if (local) return { file, unit: local }
    const imp = own(summaries[file]?.imports, name) as { spec: string; name: string } | undefined
    if (!imp) return null
    const target = resolveImport(file, imp.spec)
    const unit = target ? (own(summaries[target]?.units, imp.name) as Unit | undefined) : undefined
    return target && unit ? { file: target, unit } : null
  }

  const walk = (file: string, start: Unit): Walk => {
    const out: Walk = { evidence: [], parses: new Set(), readsBody: false, readsQuery: false, refsUser: false, checksAdmin: false, adminReturns: 0, rateLimit: new Set(), verifies: new Set(), uncapped: [], capped: 0 }
    const seen = new Set<string>()
    const queue: Array<{ file: string; unit: Unit; via: string[]; depth: number }> = [{ file, unit: start, via: [], depth: 0 }]
    while (queue.length > 0) {
      const { file: f, unit, via, depth } = queue.shift()!
      const key = `${f}#${unit.name}@${unit.line}`
      if (seen.has(key)) continue
      seen.add(key)
      for (const t of unit.tracked) {
        const kind = kindOf.get(t.name)
        if (kind) out.evidence.push({ kind, name: t.name, detail: t.strings.length ? `"${t.strings.join('", "')}"` : '', via })
      }
      // Tracked names called through an alias-free identifier are all in `tracked`; the plain call list
      // catches the ones whose arguments are not string literals (e.g. an entitlement check on req.user).
      for (const c of unit.calls) {
        const kind = kindOf.get(c)
        if (kind && !unit.tracked.some((t) => t.name === c)) out.evidence.push({ kind, name: c, detail: '', via })
      }
      for (const p of unit.parses) out.parses.add(p)
      for (const r of unit.rateLimit) out.rateLimit.add(r)
      for (const v of unit.verifies) out.verifies.add(v)
      out.readsBody ||= unit.readsBody
      out.readsQuery ||= unit.readsQuery
      out.refsUser ||= unit.refsUser
      out.checksAdmin ||= unit.checksAdmin
      out.adminReturns += unit.adminReturns
      // Lists are only attributed to a route from its own file: a shared library helper would be blamed on every caller.
      if (f === file) {
        out.uncapped.push(...unit.uncappedFindMany)
        out.capped += unit.cappedFindMany
      }
      if (depth >= MAX_DEPTH) continue
      for (const callee of unit.calls) {
        // The access primitives are the guard itself; their internals (they read isAdmin, user ids ...) are not the route's own behaviour.
        if (kindOf.has(callee)) continue
        const next = lookupUnit(f, callee)
        if (next) queue.push({ file: next.file, unit: next.unit, via: unit === start ? [callee] : [...via, callee], depth: depth + 1 })
      }
    }
    return out
  }

  // Router lookup: an identifier imported into the entry file that names a router in another file.
  const routerOf = (identifier: string): { file: string; name: string } | null => {
    const imp = Object.hasOwn(entry.imports, identifier) ? entry.imports[identifier] : undefined
    if (!imp) return null
    const file = resolveImport(input.entry, imp.spec)
    if (!file || !summaries[file]?.routers.includes(imp.name)) return null
    return { file, name: imp.name }
  }

  const rows: Row[] = []
  const findings: Finding[] = []

  const fullChain = (mountIndex: number, ownPath: string, own: { line: number; middleware: string[]; file: string }, routerUses: Array<{ line: number; args: string[]; file: string }>): ChainEntry[] => {
    const chain: ChainEntry[] = []
    for (let j = 0; j < mountIndex; j++) {
      const m = entry.mounts[j]
      if (m.kind !== 'use' || !prefixMatches(m.prefix, ownPath)) continue
      const hasRouter = m.args.some((a) => routerOf(a) !== null)
      for (const a of m.args) if (routerOf(a) === null) chain.push({ name: a, line: m.line, via: hasRouter ? 'fall-through' : 'global', file: input.entry })
    }
    const mount = entry.mounts[mountIndex]
    if (mount && mount.kind === 'use') {
      for (const a of mount.args) if (routerOf(a) === null) chain.push({ name: a, line: mount.line, via: 'mount', file: input.entry })
    }
    for (const u of routerUses) if (u.line < own.line) for (const a of u.args) chain.push({ name: a, line: u.line, via: 'router', file: u.file })
    for (const a of own.middleware) chain.push({ name: a, line: own.line, via: 'route', file: own.file })
    return chain
  }

  const names = (list: string[]) => new Set(list)
  const chainHas = (chain: ChainEntry[], list: string[], via?: ChainEntry['via'][]) => chain.some((c) => names(list).has(c.name) && (!via || via.includes(c.via)))

  const emit = (args: {
    method: string; path: string; file: string; line: number; router: string; chain: ChainEntry[]
    handlerFile: string; handler: Unit | null; seenPaths: Map<string, number>
  }) => {
    const { method, path, file, line, router, chain, handler } = args
    const id = `${method} ${path}`
    const w = handler ? walk(args.handlerFile, handler) : null
    const evidence = w ? [...w.evidence] : []
    // An early `if (!isAdmin) return 403/404` is a gate. Any other mention of isAdmin (widening a list, a conjunction with an ownership test) only makes the handler admin-aware.
    const adminGate = Boolean(w && w.adminReturns > 0)
    if (w?.checksAdmin) evidence.push({ kind: 'admin-check', name: adminGate ? 'isAdmin gate' : 'isAdmin (branch)', detail: '', via: [] })
    const adminAware = Boolean(w?.checksAdmin) && !adminGate
    if (w?.refsUser) evidence.push({ kind: 'user', name: 'req.user', detail: '', via: [] })

    const flags: string[] = []
    const hasSession = chainHas(chain, vocab.chain.session)
    const adminByChain = chainHas(chain, vocab.chain.admin)
    const permNames = [...new Set(evidence.filter((e) => e.kind === 'perm').map((e) => e.detail.replace(/"/g, '') || '?'))].sort()
    let klass: string
    if (chainHas(chain, vocab.chain.apiKey)) klass = 'api-key'
    else if (chainHas(chain, vocab.chain.secret)) klass = 'shared-secret'
    else if (adminByChain) klass = 'admin'
    else if (permNames.length > 0) klass = `license:${permNames.join('|')}${adminGate ? '+admin-gate' : adminAware ? '+admin-aware' : ''}`
    else if (evidence.some((e) => e.kind === 'owner')) klass = `license:owner${adminGate ? '+admin-gate' : adminAware ? '+admin-aware' : ''}`
    else if (evidence.some((e) => e.kind === 'member')) klass = `license:member${adminGate ? '+admin-gate' : adminAware ? '+admin-aware' : ''}`
    else if (evidence.some((e) => e.kind === 'entitlement')) klass = 'entitlement'
    else if (adminGate) klass = 'admin(handler)'
    else if (hasSession && evidence.some((e) => e.kind === 'scope')) klass = 'scoped-list'
    else if (hasSession && w?.refsUser) klass = 'user-scoped'
    else if (hasSession) klass = 'session-only'
    else klass = 'public'

    if (adminByChain && !chainHas(chain, vocab.chain.admin, ['mount', 'router', 'route']) && !adminGate) flags.push('positional-guard')
    if (/\/:(id|[A-Za-z]+Id|[A-Za-z]+_id)\b/.test(path) && (klass === 'session-only' || klass === 'public')) flags.push('no-access-evidence')
    if (/^\/api\/admin(\/|$)/.test(path) && klass !== 'admin' && klass !== 'admin(handler)') flags.push('admin-path-not-admin')
    if (MUTATING.has(method) && w?.readsBody && w.parses.size === 0 && w.verifies.size === 0) flags.push('unvalidated-body')
    if (w && w.uncapped.length > 0) flags.push('uncapped-list')
    const audited = MUTATING.has(method) && chainHas(chain, vocab.chain.audit)
    if (MUTATING.has(method) && !audited) flags.push('unaudited-mutation')
    const dup = args.seenPaths.get(id)
    if (dup !== undefined) flags.push(`shadowed-by-line-${dup}`)
    else args.seenPaths.set(id, line)

    const row: Row = {
      id, method, path, file, line, router, chain, evidence, class: klass, audited,
      validation: {
        // A signature check over the raw body (a payment webhook) is validation of a different kind than a schema.
        body: !w?.readsBody ? 'n/a' : w.parses.size ? `schema:${[...w.parses].sort().join(',')}` : w.verifies.size ? `signature:${[...w.verifies].sort().join(',')}` : 'none',
        query: !w?.readsQuery ? 'n/a' : w.parses.size ? 'schema' : 'none',
      },
      list: { capped: w?.capped ?? 0, uncapped: w?.uncapped ?? [] },
      rateLimit: w ? [...w.rateLimit].sort() : [],
      verifies: w ? [...w.verifies].sort() : [],
      statuses: handler?.statuses ?? [],
      flags,
    }
    rows.push(row)
    const where = `${file}:${line}`
    const add = (rule: string, severity: Finding['severity'], message: string) => findings.push({ rule, severity, row: id, where, message })
    if (flags.includes('no-access-evidence')) add('R1', 'violation', 'route has an id parameter but no recognised license, ownership or admin check in the handler, its helpers or the middleware chain')
    if (flags.some((f) => f.startsWith('shadowed-by-line-'))) add('R2', 'warn', `same method and path were already registered at line ${dup}; this handler only runs if that one calls next()`)
    if (flags.includes('positional-guard')) add('R3', 'info', 'the admin guard applies only because an earlier mount carries it; moving this router above that mount removes it')
    if (flags.includes('unvalidated-body')) add('R4', 'warn', 'handler reads req.body and no schema parse is reachable from it')
    if (flags.includes('uncapped-list')) add('R5', 'info', `findMany without take in the route's own file (${row.list.uncapped.map((u) => `${u.model}:${u.line}`).join(', ')})`)
    if (flags.includes('unaudited-mutation')) add('R6', 'info', 'state-changing route is not covered by the audit middleware')
    if (flags.includes('admin-path-not-admin')) add('R7', 'violation', '/api/admin path without an admin guard in the chain or the handler')
  }

  const seenPerRouter = new Map<string, Map<string, number>>()
  const mounted = new Set<string>()
  for (let i = 0; i < entry.mounts.length; i++) {
    const m = entry.mounts[i]
    if (m.kind === 'route') {
      const path = m.prefix ?? '?'
      const chain = fullChain(i, path, { line: m.line, middleware: m.args.slice(0, -1), file: input.entry }, [])
      const handlerName = m.handler
      const found = handlerName ? lookupUnit(input.entry, handlerName) : null
      emit({ method: m.method ?? 'ALL', path, file: input.entry, line: m.line, router: 'app', chain, handlerFile: found?.file ?? input.entry, handler: found?.unit ?? null, seenPaths: seenPerRouter.get('app') ?? seenPerRouter.set('app', new Map()).get('app')! })
      continue
    }
    for (const a of m.args) {
      const router = routerOf(a)
      if (!router) continue
      mounted.add(`${router.file}#${router.name}`)
      const summary = summaries[router.file]
      const seenPaths = seenPerRouter.get(`${router.file}#${router.name}`) ?? seenPerRouter.set(`${router.file}#${router.name}`, new Map()).get(`${router.file}#${router.name}`)!
      const uses = summary.routerUses.filter((u) => u.router === router.name).map((u) => ({ line: u.line, args: u.args, file: router.file }))
      for (const r of summary.routes.filter((x: RouteDecl) => x.router === router.name)) {
        const path = r.path === null ? '?' : joinPath(m.prefix, r.path)
        const chain = fullChain(i, path, { line: r.line, middleware: r.middleware, file: router.file }, uses)
        const handler = lookupUnit(router.file, r.unit)
        emit({ method: r.method, path, file: router.file, line: r.line, router: router.name, chain, handlerFile: handler?.file ?? router.file, handler: handler?.unit ?? null, seenPaths })
      }
    }
  }

  // R9: a router with routes that no mount reaches is dead code, and a reviewer reading its file would believe the routes exist.
  for (const [file, summary] of Object.entries(summaries)) {
    for (const router of summary.routers) {
      const count = summary.routes.filter((r) => r.router === router).length
      if (count > 0 && !mounted.has(`${file}#${router}`)) {
        findings.push({ rule: 'R9', severity: 'warn', row: null, where: file, message: `router ${router} declares ${count} route(s) but is never mounted in ${input.entry}: they cannot be reached` })
      }
    }
  }

  // R8: a guard name this analysis relies on that exists nowhere in the analysed source makes the matrix silently wrong.
  const known = new Set<string>()
  for (const s of Object.values(summaries)) {
    for (const k of Object.keys(s.units)) known.add(k)
    for (const k of Object.keys(s.imports)) known.add(s.imports[k].name)
    for (const mm of s.mounts) for (const a of mm.args) known.add(a)
    for (const r of s.routes) for (const a of r.middleware) known.add(a)
  }
  const vocabNames = [...Object.values(vocab.chain).flat(), ...vocab.perm, ...vocab.owner, ...vocab.member, ...vocab.entitlement, ...vocab.scope]
  for (const name of vocabNames) {
    if (!known.has(name)) findings.push({ rule: 'R8', severity: 'blind', row: null, where: '', message: `vocabulary name "${name}" does not appear in the analysed source: a rename would make the matrix report routes as unguarded or miss a guard` })
  }

  return { rows, findings }
}
