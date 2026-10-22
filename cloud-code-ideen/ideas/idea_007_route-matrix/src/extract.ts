// One TypeScript file in, one plain-data summary out. The TypeScript compiler namespace is passed
// in (`ts`) so this module has no dependency of its own and can run in any harness.
// Only syntax is read; nothing is executed.

export type Unit = {
  name: string
  file: string
  line: number
  calls: string[]
  /** String-literal arguments of the calls named in `trackedCalls`. */
  tracked: Array<{ name: string; line: number; strings: string[] }>
  refsUser: boolean
  readsBody: boolean
  readsQuery: boolean
  parses: string[]
  rateLimit: string[]
  verifies: string[]
  checksAdmin: boolean
  /** `if (!x.isAdmin) return res.status(401|403|404)`: the whole condition is the admin negation. */
  adminReturns: number
  uncappedFindMany: Array<{ line: number; model: string }>
  cappedFindMany: number
  statuses: number[]
}

export type RouteDecl = {
  router: string
  method: string
  path: string | null
  line: number
  middleware: string[]
  /** Key into `units`: `route:<line>` for an inline handler, the identifier for a referenced one. */
  unit: string
  handlerIsRef: boolean
}

export type RouterUse = { router: string; line: number; args: string[] }

export type Mount = {
  line: number
  kind: 'use' | 'route'
  method: string | null
  prefix: string | null
  /** Middleware and router identifiers in order; calls are reduced to their callee text. */
  args: string[]
  /** The last argument of a route entry (its handler), if any. */
  handler: string | null
}

export type FileSummary = {
  file: string
  routers: string[]
  appNames: string[]
  routes: RouteDecl[]
  routerUses: RouterUse[]
  mounts: Mount[]
  units: Record<string, Unit>
  imports: Record<string, { spec: string; name: string }>
  /** `import "x";` with no bindings. */
  sideEffectImports: string[]
}

export type ExtractOptions = { trackedCalls?: readonly string[] }

const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all'])
const RATE = /rate.?limit|allowRequest|consume.*limit|check.*rate/i
const VERIFY = /verif|signature|hmac/i
const REQ = /^_?req(uest)?$/

// `ts` is the TypeScript namespace; its type is deliberately loose, this file must not import it.
export function summarizeFile(ts: any, text: string, file: string, options: ExtractOptions = {}): FileSummary {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const tracked = new Set(options.trackedCalls ?? [])
  const lineOf = (node: any): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

  const summary: FileSummary = { file, routers: [], appNames: [], routes: [], routerUses: [], mounts: [], units: {}, imports: {}, sideEffectImports: [] }

  const calleeText = (node: any): string => {
    if (ts.isIdentifier(node)) return node.text
    if (ts.isCallExpression(node)) return calleeText(node.expression)
    return node.getText(sf)
  }
  const literalText = (node: any): string | null => (node && ts.isStringLiteralLike(node) ? node.text : null)

  const buildUnit = (name: string, node: any): Unit => {
    const calls = new Set<string>()
    const unit: Unit = {
      name, file, line: lineOf(node), calls: [], tracked: [], refsUser: false, readsBody: false, readsQuery: false,
      parses: [], rateLimit: [], verifies: [], checksAdmin: false, adminReturns: 0, uncappedFindMany: [], cappedFindMany: 0, statuses: [],
    }
    const parses = new Set<string>()
    const rate = new Set<string>()
    const verifies = new Set<string>()
    const statuses = new Set<number>()
    const unwrap = (e: any): any => (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) ? unwrap(e.expression) : e)
    const isAdminAccess = (e: any): boolean => { const u = unwrap(e); return ts.isPropertyAccessExpression(u) && u.name.text === 'isAdmin' }
    const negatesAdmin = (cond: any): boolean => {
      const c = unwrap(cond)
      if (ts.isPrefixUnaryExpression(c) && c.operator === ts.SyntaxKind.ExclamationToken) return isAdminAccess(c.operand)
      if (ts.isBinaryExpression(c)) {
        const op = c.operatorToken.kind
        if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken) return isAdminAccess(c.left) && unwrap(c.right).kind === ts.SyntaxKind.TrueKeyword
        if (op === ts.SyntaxKind.EqualsEqualsEqualsToken) return isAdminAccess(c.left) && unwrap(c.right).kind === ts.SyntaxKind.FalseKeyword
      }
      return false
    }
    const answersDenied = (branch: any): boolean => {
      let found = false
      const look = (x: any) => {
        if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === 'status'
          && x.arguments.length === 1 && ts.isNumericLiteral(x.arguments[0]) && [401, 403, 404].includes(Number(x.arguments[0].text))) found = true
        ts.forEachChild(x, look)
      }
      look(branch)
      return found
    }
    const visit = (n: any) => {
      if (ts.isIfStatement(n) && negatesAdmin(n.expression) && answersDenied(n.thenStatement)) unit.adminReturns++
      if (ts.isCallExpression(n)) {
        const callee = n.expression
        let name = ''
        if (ts.isIdentifier(callee)) name = callee.text
        else if (ts.isPropertyAccessExpression(callee)) name = callee.name.text
        if (name) {
          calls.add(name)
          if (RATE.test(name)) rate.add(name)
          if (VERIFY.test(name)) verifies.add(name)
          if (tracked.has(name)) {
            unit.tracked.push({ name, line: lineOf(n), strings: n.arguments.map(literalText).filter((s: string | null): s is string => s !== null) })
          }
        }
        if (ts.isPropertyAccessExpression(callee)) {
          const method = callee.name.text
          if ((method === 'safeParse' || method === 'parse') && ts.isIdentifier(callee.expression) && callee.expression.text !== 'JSON') parses.add(callee.expression.text)
          if (method === 'status' && n.arguments.length === 1 && ts.isNumericLiteral(n.arguments[0])) statuses.add(Number(n.arguments[0].text))
          if (method === 'findMany') {
            const first = n.arguments[0]
            const capped = first && ts.isObjectLiteralExpression(first) && first.properties.some((p: any) => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) && p.name.text === 'take')
            const receiver = ts.isPropertyAccessExpression(callee.expression) ? callee.expression.name.text : callee.expression.getText(sf)
            if (capped) unit.cappedFindMany++
            else unit.uncappedFindMany.push({ line: lineOf(n), model: receiver })
          }
        }
      }
      if (ts.isPropertyAccessExpression(n)) {
        const prop = n.name.text
        if (prop === 'user') unit.refsUser = true
        if (prop === 'isAdmin') unit.checksAdmin = true
        if (ts.isIdentifier(n.expression) && REQ.test(n.expression.text)) {
          if (prop === 'body') unit.readsBody = true
          if (prop === 'query') unit.readsQuery = true
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(node)
    unit.calls = [...calls]
    unit.parses = [...parses]
    unit.rateLimit = [...rate]
    unit.verifies = [...verifies]
    unit.statuses = [...statuses].sort((a, b) => a - b)
    return unit
  }

  // Pass 1: declarations (imports, routers, functions).
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && !st.importClause) summary.sideEffectImports.push(st.moduleSpecifier.text)
    if (ts.isImportDeclaration(st) && st.importClause && !st.importClause.isTypeOnly) {
      const spec = st.moduleSpecifier.text
      const clause = st.importClause
      if (clause.name) summary.imports[clause.name.text] = { spec, name: 'default' }
      const bindings = clause.namedBindings
      if (bindings && ts.isNamespaceImport(bindings)) summary.imports[bindings.name.text] = { spec, name: '*' }
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) if (!el.isTypeOnly) summary.imports[el.name.text] = { spec, name: (el.propertyName ?? el.name).text }
      }
    }
    if (ts.isFunctionDeclaration(st) && st.name) summary.units[st.name.text] = buildUnit(st.name.text, st)
    if (ts.isVariableStatement(st)) {
      for (const decl of st.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
        const init = decl.initializer
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) summary.units[decl.name.text] = buildUnit(decl.name.text, init)
        else if (ts.isCallExpression(init) && ts.isIdentifier(init.expression)) {
          if (init.expression.text === 'Router') summary.routers.push(decl.name.text)
          if (init.expression.text === 'express') summary.appNames.push(decl.name.text)
        }
      }
    }
  }

  // Pass 2: route registrations anywhere in the file, mounts at top level only (their order is the point).
  const routerNames = new Set(summary.routers)
  const appNames = new Set(summary.appNames)
  const registration = (call: any): { receiver: string; method: string } | null => {
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || !ts.isIdentifier(call.expression.expression)) return null
    const receiver = call.expression.expression.text
    const method = call.expression.name.text
    if (!routerNames.has(receiver) && !appNames.has(receiver)) return null
    if (!ROUTE_METHODS.has(method) && method !== 'use') return null
    return { receiver, method }
  }
  const argName = (arg: any): string => (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg) ? '<inline handler>' : calleeText(arg))

  const visitRoutes = (n: any) => {
    const reg = registration(n)
    if (reg && routerNames.has(reg.receiver)) {
      const args = [...n.arguments]
      if (reg.method === 'use') {
        summary.routerUses.push({ router: reg.receiver, line: lineOf(n), args: args.map(argName) })
      } else if (args.length >= 2) {
        const handler = args[args.length - 1]
        const isRef = ts.isIdentifier(handler)
        const unitKey = isRef ? handler.text : `route:${lineOf(n)}`
        if (!isRef) summary.units[unitKey] = buildUnit(`${reg.method.toUpperCase()} ${literalText(args[0]) ?? '?'}`, handler)
        summary.routes.push({
          router: reg.receiver,
          method: reg.method.toUpperCase(),
          path: literalText(args[0]),
          line: lineOf(n),
          middleware: args.slice(1, -1).map(argName),
          unit: unitKey,
          handlerIsRef: isRef,
        })
      }
    }
    ts.forEachChild(n, visitRoutes)
  }
  visitRoutes(sf)

  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st)) continue
    const reg = registration(st.expression)
    if (!reg || !appNames.has(reg.receiver)) continue
    const call = st.expression
    const args = [...call.arguments]
    const prefix = args.length > 0 ? literalText(args[0]) : null
    const rest = prefix === null ? args : args.slice(1)
    summary.mounts.push({
      line: lineOf(call),
      kind: reg.method === 'use' ? 'use' : 'route',
      method: reg.method === 'use' ? null : reg.method.toUpperCase(),
      prefix,
      args: rest.map(argName),
      handler: reg.method === 'use' || rest.length === 0 ? null : argName(rest[rest.length - 1]),
    })
  }

  return summary
}
