// Static scanner for patterns in the Panel's TSX that cost users something and that eslint-config-next does not report.
// The TypeScript namespace is passed in; nothing is executed or rendered. Each rule says what it does NOT claim.

export type Finding = { rule: string; severity: 'warn' | 'info'; file: string; line: number; message: string; detail: string }

export type HookKinds = { query: ReadonlySet<string>; mutation: ReadonlySet<string> }

export const ICON_MODULES = ['lucide-react']
/** Elements that take part in keyboard focus by themselves. */
const FOCUSABLE_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea', 'Button', 'Link', 'Input', 'Select', 'Textarea', 'Checkbox', 'Switch'])
const CLICK_ONLY_TAGS = new Set(['tr', 'TableRow', 'div', 'li', 'span', 'section', 'article', 'td', 'TableCell', 'Card', 'CardContent'])
const BUTTON_TAGS = new Set(['button', 'Button'])
const FORM_CONTROL_TAGS = new Set(['input', 'select', 'textarea', 'Input', 'Select', 'SelectTrigger', 'Textarea', 'Checkbox', 'Switch', 'Slider', 'RadioGroup', 'RadioGroupItem'])

/** Which exported `use*` functions of the given files are query hooks, which are mutation hooks. */
export function classifyHooks(ts: any, files: Record<string, string>): HookKinds {
  const query = new Set<string>()
  const mutation = new Set<string>()
  const calls = new Map<string, Set<string>>()
  for (const [file, text] of Object.entries(files)) {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    for (const st of sf.statements) {
      let name: string | null = null
      let body: any = null
      if (ts.isFunctionDeclaration(st) && st.name && /^use[A-Z]/.test(st.name.text)) { name = st.name.text; body = st }
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && /^use[A-Z]/.test(d.name.text) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) { name = d.name.text; body = d.initializer }
        }
      }
      if (!name || !body) continue
      const callees = new Set<string>()
      const visit = (n: any) => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) callees.add(n.expression.text)
        ts.forEachChild(n, visit)
      }
      visit(body)
      calls.set(name, callees)
    }
  }
  const isQuery = (c: string) => c === 'useQuery' || c === 'useInfiniteQuery' || c === 'useQueries' || c === 'useSuspenseQuery'
  // A hook is a mutation hook if it calls useMutation; a query hook if it calls a query primitive or a query hook, and no useMutation.
  for (const [name, callees] of calls) if (callees.has('useMutation')) mutation.add(name)
  let changed = true
  while (changed) {
    changed = false
    for (const [name, callees] of calls) {
      if (query.has(name) || mutation.has(name)) continue
      if ([...callees].some((c) => isQuery(c) || query.has(c))) { query.add(name); changed = true }
    }
  }
  return { query, mutation }
}

const lineOf = (sf: any, node: any): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
const snippet = (sf: any, node: any): string => node.getText(sf).replace(/\s+/g, ' ').slice(0, 90)

export function scanSource(ts: any, text: string, file: string, hooks: HookKinds): Finding[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const findings: Finding[] = []
  const add = (rule: string, severity: Finding['severity'], node: any, message: string) =>
    findings.push({ rule, severity, file, line: lineOf(sf, node), message, detail: snippet(sf, node) })

  // imports
  const iconNames = new Set<string>()
  const importedHooks = new Map<string, string>()
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause?.namedBindings || !ts.isNamedImports(st.importClause.namedBindings)) continue
    const spec = st.moduleSpecifier.text
    for (const el of st.importClause.namedBindings.elements) {
      if (ICON_MODULES.includes(spec)) iconNames.add(el.name.text)
      if (hooks.query.has((el.propertyName ?? el.name).text) || hooks.mutation.has((el.propertyName ?? el.name).text)) importedHooks.set(el.name.text, (el.propertyName ?? el.name).text)
    }
  }

  const tagName = (el: any): string => el.tagName.getText(sf)
  const openingOf = (node: any): any => (ts.isJsxElement(node) ? node.openingElement : node)
  const attrsOf = (node: any): any[] => [...openingOf(node).attributes.properties]
  const attr = (node: any, name: string): any => attrsOf(node).find((a: any) => ts.isJsxAttribute(a) && a.name.getText(sf) === name)
  const attrText = (a: any): string | null => {
    if (!a?.initializer) return ''
    if (ts.isStringLiteral(a.initializer)) return a.initializer.text
    if (ts.isJsxExpression(a.initializer) && a.initializer.expression && ts.isStringLiteralLike(a.initializer.expression)) return a.initializer.expression.text
    return null
  }
  const childrenOf = (node: any): any[] => (ts.isJsxElement(node) ? [...node.children] : [])

  /** 'text' (has or may have a name), 'icon' (only icons), 'unknown', 'empty'. */
  type Kind = 'text' | 'icon' | 'unknown' | 'empty'
  const kindOfNode = (node: any): Kind => {
    if (ts.isJsxText(node)) return /\S/.test(node.text) ? 'text' : 'empty'
    if (ts.isJsxExpression(node)) return node.expression ? kindOfExpression(node.expression) : 'empty'
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
      const tag = tagName(openingOf(node))
      if (iconNames.has(tag)) return 'icon'
      if (tag === 'svg') return 'icon'
      if (ts.isJsxElement(node)) {
        const kinds = node.children.map(kindOfNode)
        if (kinds.includes('text')) return 'text'
        if (kinds.includes('unknown')) return 'unknown'
        if (kinds.includes('icon')) return 'icon'
        return /^[a-z]/.test(tag) || tag === 'Fragment' ? 'empty' : 'unknown'
      }
      return /^[a-z]/.test(tag) ? 'empty' : 'unknown'
    }
    if (ts.isJsxFragment(node)) {
      const kinds = node.children.map(kindOfNode)
      return kinds.includes('text') ? 'text' : kinds.includes('unknown') ? 'unknown' : kinds.includes('icon') ? 'icon' : 'empty'
    }
    return 'unknown'
  }
  const kindOfExpression = (e: any): Kind => {
    if (ts.isParenthesizedExpression(e)) return kindOfExpression(e.expression)
    if (ts.isStringLiteralLike(e) || ts.isTemplateExpression(e)) return /\S/.test(e.text ?? 'x') ? 'text' : 'empty'
    if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e) || ts.isJsxFragment(e)) return kindOfNode(e)
    if (ts.isConditionalExpression(e)) return mergeBranches([kindOfExpression(e.whenTrue), kindOfExpression(e.whenFalse)])
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return kindOfExpression(e.right)
    return 'unknown'
  }
  const mergeBranches = (kinds: Kind[]): Kind => (kinds.includes('text') ? 'text' : kinds.includes('unknown') ? 'unknown' : kinds.includes('icon') ? 'icon' : 'empty')
  const contentKind = (children: any[]): Kind => {
    const kinds = children.map(kindOfNode)
    if (kinds.includes('text')) return 'text'
    if (kinds.includes('unknown')) return 'unknown'
    if (kinds.includes('icon')) return 'icon'
    return 'empty'
  }

  // `{...props}` may carry the name, the label target or the handlers: nothing can be said about such an element.
  const hasSpread = (node: any): boolean => attrsOf(node).some((a: any) => ts.isJsxSpreadAttribute(a))
  /** A backdrop that closes a dialog when the click lands on the overlay itself (`event.target === event.currentTarget`). */
  const isBackdropClick = (a: any): boolean => {
    const text = a?.initializer ? a.initializer.getText(sf) : ''
    return /\btarget\s*===\s*\w+\.currentTarget\b/.test(text) || /\bcurrentTarget\s*===\s*\w+\.target\b/.test(text)
  }
  /** `onClick={(e) => e.stopPropagation()}` only keeps a click away from a parent; it is not an action. */
  const stopsPropagationOnly = (a: any): boolean => {
    const init = a?.initializer
    if (!init || !ts.isJsxExpression(init) || !init.expression) return false
    const fn = init.expression
    if (!ts.isArrowFunction(fn)) return false
    const body = ts.isBlock(fn.body) ? (fn.body.statements.length === 1 && ts.isExpressionStatement(fn.body.statements[0]) ? fn.body.statements[0].expression : null) : fn.body
    return Boolean(body && ts.isCallExpression(body) && ts.isPropertyAccessExpression(body.expression) && body.expression.name.text === 'stopPropagation')
  }
  const NAME_ATTRS = ['aria-label', 'aria-labelledby', 'title']
  const hasNameAttr = (node: any): boolean => NAME_ATTRS.some((n) => { const a = attr(node, n); return a && attrText(a) !== '' })

  /** The element actually rendered for a control: `<Trigger render={<Button/>}>` renders the Button with the Trigger's props and children. */
  const renderTarget = (node: any): any => {
    const a = attr(node, 'render')
    if (a?.initializer && ts.isJsxExpression(a.initializer) && a.initializer.expression) {
      const e = a.initializer.expression
      if (ts.isJsxSelfClosingElement(e) || ts.isJsxElement(e)) return e
    }
    return null
  }

  const idsInFile = { literal: new Set<string>(), dynamic: false }
  const collectIds = (n: any) => {
    if (ts.isJsxAttribute(n) && n.name.getText(sf) === 'id') {
      const t = attrText(n)
      if (t === null) idsInFile.dynamic = true
      else idsInFile.literal.add(t)
    }
    if (ts.isJsxSpreadAttribute(n)) idsInFile.dynamic = true
    ts.forEachChild(n, collectIds)
  }
  collectIds(sf)

  const visitJsx = (node: any) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = tagName(openingOf(node))
      const target = renderTarget(node)
      const targetTag = target ? tagName(openingOf(target)) : null

      // A1: a control that shows only an icon and has no accessible name
      const isButton = BUTTON_TAGS.has(tag) || (targetTag !== null && BUTTON_TAGS.has(targetTag))
      if (isButton && !hasSpread(node) && !(target && hasSpread(target))) {
        const children = childrenOf(node).length > 0 ? childrenOf(node) : target ? childrenOf(target) : []
        const named = hasNameAttr(node) || (target && hasNameAttr(target))
        if (!named && contentKind(children) === 'icon') add('A1', 'warn', node, 'icon-only button with no aria-label, title or visible text: a screen reader announces only "button"')
      }

      // A2: a label that is tied to nothing
      if ((tag === 'Label' || tag === 'label') && !hasSpread(node)) {
        const forAttr = attr(node, 'htmlFor') ?? attr(node, 'for')
        const forText = forAttr ? attrText(forAttr) : null
        // `htmlFor="x"` is a target only if some element in this file carries id="x" (or an id that is computed, which cannot be read).
        const targetMissing = forText !== null && forText !== '' && !idsInFile.literal.has(forText) && !idsInFile.dynamic
        const hasFor = Boolean(forAttr) && !targetMissing
        let wraps = false
        const look = (n: any) => {
          if ((ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) && FORM_CONTROL_TAGS.has(tagName(openingOf(n)))) wraps = true
          ts.forEachChild(n, look)
        }
        childrenOf(node).forEach(look)
        if (!hasFor && !wraps) add('A2', 'info', node, targetMissing ? 'label points at an id that no element in this file has' : 'label has no htmlFor and wraps no form control: it labels nothing')
      }

      // A3: a non-interactive element with a click handler and no keyboard path
      const opening = openingOf(node)
      const roleText = attrText(attr(opening, 'role'))
      if (CLICK_ONLY_TAGS.has(tag) && attr(opening, 'onClick') && !hasSpread(node) && !stopsPropagationOnly(attr(opening, 'onClick')) && !isBackdropClick(attr(opening, 'onClick')) && !['option', 'group', 'presentation', 'none', 'menuitem'].includes(roleText ?? '')) {
        const keyboard = attr(opening, 'onKeyDown') || attr(opening, 'onKeyUp') || attr(opening, 'onKeyPress')
        // Reachable needs tabIndex, activatable needs a key handler; one without the other leaves the control unusable by keyboard.
        if (!keyboard || !attr(opening, 'tabIndex')) add('A3', 'info', node, `<${tag}> reacts to a click but cannot be reached or activated with the keyboard`)
      }
    }
    ts.forEachChild(node, visitJsx)
  }
  visitJsx(sf)

  // Q1: a query result that is displayed without ever looking at its error state
  const functionsWithQueries: Array<{ fn: any; name: string }> = []
  const collectFunctions = (n: any) => {
    const isFn = ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)
    if (isFn) {
      let name = n.name?.text ?? ''
      if (!name && n.parent && ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name)) name = n.parent.name.text
      functionsWithQueries.push({ fn: n, name: name || '<anonymous>' })
    }
    ts.forEachChild(n, collectFunctions)
  }
  collectFunctions(sf)
  const ERROR_PROPS = new Set(['isError', 'error', 'isLoadingError', 'status', 'failureReason', 'isRefetchError'])
  for (const { fn, name } of functionsWithQueries) {
    // statements that belong to this function itself, not to nested functions
    const own: any[] = []
    const collect = (n: any, root: boolean) => {
      if (!root && (ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n))) return
      own.push(n)
      ts.forEachChild(n, (c: any) => collect(c, false))
    }
    collect(fn, true)
    for (const n of own) {
      if (!ts.isVariableDeclaration(n) || !n.initializer || !ts.isCallExpression(n.initializer) || !ts.isIdentifier(n.initializer.expression)) continue
      const local = n.initializer.expression.text
      const hook = importedHooks.get(local)
      if (!hook || !hooks.query.has(hook)) continue
      let aware = false
      if (ts.isObjectBindingPattern(n.name)) {
        aware = n.name.elements.some((el: any) => ERROR_PROPS.has((el.propertyName ?? el.name).getText(sf)))
      } else if (ts.isIdentifier(n.name)) {
        const binding = n.name.text
        let escapes = false
        const look = (c: any) => {
          if (ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.expression) && c.expression.text === binding && ERROR_PROPS.has(c.name.text)) aware = true
          // passed on as a whole (prop, argument, return, spread): the receiver may handle it
          if (ts.isIdentifier(c) && c.text === binding && c !== n.name) {
            const p = c.parent
            const isAccess = ts.isPropertyAccessExpression(p) && p.expression === c
            if (!isAccess && !ts.isVariableDeclaration(p)) escapes = true
          }
          ts.forEachChild(c, look)
        }
        own.forEach(look)
        if (escapes) aware = true
      }
      if (!aware) add('Q1', 'warn', n, `${hook} is read in ${name} without isError/error: a failed request looks like "no data"`)
    }
  }

  // T1: a success toast fired in the same block right after an un-awaited mutate call
  const visitBlocks = (n: any) => {
    const statements: any[] | null = ts.isBlock(n) || ts.isSourceFile(n) || ts.isCaseClause(n) || ts.isModuleBlock(n) ? [...n.statements] : null
    if (statements) {
      let pending: any = null
      for (const st of statements) {
        if (!ts.isExpressionStatement(st)) continue
        const e = st.expression
        if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
          const method = e.expression.name.text
          if (method === 'mutate' || method === 'mutateAsync') pending = st
          const callee = e.expression.expression
          if (pending && method === 'success' && ts.isIdentifier(callee) && callee.text === 'toast') {
            add('T1', 'warn', st, 'success toast fires right after an un-awaited mutate call, before the request has answered')
            pending = null
          }
        }
      }
    }
    ts.forEachChild(n, visitBlocks)
  }
  visitBlocks(sf)

  return findings.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule))
}
