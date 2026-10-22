// Finds Prisma calls (`db.ban.findMany({ where: ... })`) with the TypeScript compiler API and reduces each `where`
// to what an index can serve: equality columns, range columns, text-match columns, relation filters.
import { compoundUniqueColumns } from './schema.ts'
import type { Schema } from './schema.ts'

export type Branch = { eq: string[]; range: string[]; text: string[]; relation: string[]; partial: boolean }
export type Query = {
  file: string
  line: number
  model: string
  op: string
  branches: Branch[]
  orderBy: string[]
  take: boolean
  /** The `where` could not be read at all (a variable, a call). */
  opaque: boolean
  /** One-to-many relations this call loads through `include`/`select` (each is a second query by the child's foreign key). */
  loads: Array<{ parent: string; field: string; child: string }>
}

export const OPS = new Set(['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'aggregate', 'groupBy', 'updateMany', 'deleteMany', 'update', 'delete', 'upsert'])
export const DB_RECEIVERS = new Set(['db', 'tx', 'trx', 'prisma', 'client'])
const MAX_BRANCHES = 16

const emptyBranch = (): Branch => ({ eq: [], range: [], text: [], relation: [], partial: false })
const merge = (a: Branch, b: Branch): Branch => ({
  eq: [...new Set([...a.eq, ...b.eq])],
  range: [...new Set([...a.range, ...b.range])],
  text: [...new Set([...a.text, ...b.text])],
  relation: [...new Set([...a.relation, ...b.relation])],
  partial: a.partial || b.partial,
})

export function extractQueries(ts: any, text: string, file: string, schema: Schema): Query[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const clientToModel = new Map(Object.values(schema.models).map((m) => [m.client, m]))
  const out: Query[] = []
  const lineOf = (n: any) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const unwrap = (e: any): any => (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression?.(e) ? unwrap(e.expression) : e)
  const propName = (p: any): string | null => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : null)

  const analyzeWhere = (node: any, model: any): Branch[] => {
    const e = unwrap(node)
    if (ts.isConditionalExpression(e)) return capped([...analyzeWhere(e.whenTrue, model), ...analyzeWhere(e.whenFalse, model)])
    if (ts.isIdentifier(e) && e.text === 'undefined') return [emptyBranch()]
    if (!ts.isObjectLiteralExpression(e)) return [{ ...emptyBranch(), partial: true }]
    let branches: Branch[] = [emptyBranch()]
    for (const p of e.properties) {
      if (ts.isSpreadAssignment(p)) {
        const inner = unwrap(p.expression)
        const alts = ts.isObjectLiteralExpression(inner) || ts.isConditionalExpression(inner) ? analyzeWhere(inner, model) : [{ ...emptyBranch(), partial: true }]
        branches = capped(branches.flatMap((b) => alts.map((a) => merge(b, a))))
        continue
      }
      const key = propName(p)
      if (key === null) { branches = branches.map((b) => ({ ...b, partial: true })); continue }
      const value = ts.isPropertyAssignment(p) ? unwrap(p.initializer) : null
      if (key === 'NOT') continue
      if ((key === 'AND' || key === 'OR') && value) {
        const items = ts.isArrayLiteralExpression(value) ? [...value.elements] : [value]
        const alts = items.map((it: any) => analyzeWhere(it, model))
        if (key === 'AND') for (const a of alts) branches = capped(branches.flatMap((b) => a.map((x) => merge(b, x))))
        else branches = capped(branches.flatMap((b) => alts.flat().map((x) => merge(b, x))))
        continue
      }
      const field = model.fields[key]
      if (field?.relation) { branches = branches.map((b) => merge(b, { ...emptyBranch(), relation: [key] })); continue }
      if (!value || !ts.isObjectLiteralExpression(value)) {
        // shorthand property, literal, identifier, call, null: an equality (an `undefined` value would drop the filter; not knowable)
        branches = branches.map((b) => merge(b, { ...emptyBranch(), eq: [key] }))
        continue
      }
      const ops = value.properties.map(propName).filter((x: string | null): x is string => x !== null)
      const piece = emptyBranch()
      const compound = compoundUniqueColumns(model, key)
      if (compound && !ops.some((o: string) => ['equals', 'in', 'gt', 'gte', 'lt', 'lte', 'contains', 'startsWith', 'endsWith', 'not'].includes(o))) piece.eq.push(...compound)
      else {
        if (ops.some((o: string) => o === 'equals' || o === 'in')) piece.eq.push(key)
        if (ops.some((o: string) => ['gt', 'gte', 'lt', 'lte'].includes(o))) piece.range.push(key)
        if (ops.some((o: string) => ['contains', 'startsWith', 'endsWith'].includes(o))) piece.text.push(key)
        if (piece.eq.length + piece.range.length + piece.text.length === 0 && !ops.every((o: string) => o === 'not' || o === 'mode')) piece.partial = true
      }
      branches = branches.map((b) => merge(b, piece))
    }
    return branches
  }
  const capped = (b: Branch[]): Branch[] => (b.length > MAX_BRANCHES ? [{ ...emptyBranch(), partial: true }] : b)

  const orderKeys = (node: any): string[] => {
    const e = unwrap(node)
    const objs = ts.isArrayLiteralExpression(e) ? [...e.elements] : [e]
    const keys: string[] = []
    for (const o of objs) {
      const u = unwrap(o)
      if (ts.isObjectLiteralExpression(u)) for (const p of u.properties) { const k = propName(p); if (k) keys.push(k) }
    }
    return keys
  }

  const collectLoads = (node: any, model: any, out: Query['loads']): void => {
    const e = node ? unwrap(node) : null
    if (!e || !ts.isObjectLiteralExpression(e)) return
    for (const p of e.properties) {
      const key = propName(p)
      if ((key !== 'include' && key !== 'select') || !ts.isPropertyAssignment(p)) continue
      const sel = unwrap(p.initializer)
      if (!ts.isObjectLiteralExpression(sel)) continue
      for (const q of sel.properties) {
        const field = propName(q) ? model.fields[propName(q) as string] : null
        if (!field?.relation || !ts.isPropertyAssignment(q)) continue
        const child = schema.models[field.type]
        if (!child) continue
        if (field.list) out.push({ parent: model.name, field: field.name, child: child.name })
        collectLoads(q.initializer, child, out)
      }
    }
  }

  const visit = (n: any) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isPropertyAccessExpression(n.expression.expression)) {
      const op = n.expression.name.text
      const client = n.expression.expression.name.text
      const recv = n.expression.expression.expression
      const model = clientToModel.get(client)
      if (model && OPS.has(op) && ts.isIdentifier(recv) && DB_RECEIVERS.has(recv.text)) {
        const arg = n.arguments[0] ? unwrap(n.arguments[0]) : null
        let where: any = null
        let orderBy: string[] = []
        let take = false
        let whereUnreadable = false
        if (arg && ts.isObjectLiteralExpression(arg)) {
          for (const p of arg.properties) {
            const k = propName(p)
            if (k === 'where') where = ts.isPropertyAssignment(p) ? p.initializer : null
            if (k === 'where' && where === null) whereUnreadable = true
            if (k === 'orderBy' && ts.isPropertyAssignment(p)) orderBy = orderKeys(p.initializer)
            if (k === 'take') take = true
          }
        }
        const opaque = Boolean(arg) && !ts.isObjectLiteralExpression(arg)
        const unknown = opaque || whereUnreadable
        const loads: Query['loads'] = []
        collectLoads(arg, model, loads)
        out.push({ file, line: lineOf(n), model: model.name, op, branches: unknown ? [{ ...emptyBranch(), partial: true }] : where ? analyzeWhere(where, model) : [emptyBranch()], orderBy, take, opaque, loads })
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}
