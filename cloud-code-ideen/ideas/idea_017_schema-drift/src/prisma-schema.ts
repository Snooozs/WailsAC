// A parser for the part of schema.prisma that decides what the database looks like: models, enums, fields with their
// attributes, block attributes. It reads the language as documented (attributes with named and positional arguments, lists,
// function calls, comments, strings); it does not validate, and it says so when it cannot read something (`errors`) instead
// of guessing.

export type Value =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: string }
  | { kind: 'ident'; value: string }
  | { kind: 'call'; name: string; args: Value[] }
  | { kind: 'list'; items: Value[] }

export interface Arg { name?: string; value: Value }
export interface Attr { name: string; args: Arg[]; line: number }
export interface Field { name: string; type: string; optional: boolean; list: boolean; attrs: Attr[]; line: number }
export interface Model { name: string; fields: Field[]; attrs: Attr[]; line: number }
export interface EnumValue { name: string; attrs: Attr[] }
export interface Enum { name: string; values: EnumValue[]; attrs: Attr[]; line: number }
export interface PrismaSchema { models: Model[]; enums: Enum[]; errors: { line: number; message: string }[] }

type TokenKind = 'ident' | 'string' | 'number' | 'punct' | 'newline'
interface Token { kind: TokenKind; text: string; line: number }

export function tokenize(text: string): { tokens: Token[]; errors: { line: number; message: string }[] } {
  const tokens: Token[] = []
  const errors: { line: number; message: string }[] = []
  let i = 0
  let line = 1
  while (i < text.length) {
    const c = text[i]
    if (c === '\n') { tokens.push({ kind: 'newline', text: '\n', line }); line++; i++; continue }
    if (/\s/.test(c)) { i++; continue }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      const stop = end < 0 ? text.length : end + 2
      for (let k = i; k < stop; k++) if (text[k] === '\n') line++
      if (end < 0) errors.push({ line, message: 'unterminated block comment' })
      i = stop
      continue
    }
    if (c === '"') {
      let j = i + 1
      let value = ''
      let closed = false
      while (j < text.length) {
        if (text[j] === '\\') {
          const n = text[j + 1]
          value += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n ?? ''
          j += 2
          continue
        }
        if (text[j] === '"') { closed = true; j++; break }
        if (text[j] === '\n') break
        value += text[j]
        j++
      }
      if (!closed) errors.push({ line, message: 'unterminated string' })
      tokens.push({ kind: 'string', text: value, line })
      i = j
      continue
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++
      tokens.push({ kind: 'ident', text: text.slice(i, j), line })
      i = j
      continue
    }
    if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(text[i + 1] ?? ''))) {
      const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i))!
      tokens.push({ kind: 'number', text: m[0], line })
      i += m[0].length
      continue
    }
    tokens.push({ kind: 'punct', text: c, line })
    i++
  }
  return { tokens, errors }
}

class Cursor {
  tokens: Token[]
  pos = 0
  constructor(tokens: Token[]) { this.tokens = tokens }
  get peek() { return this.tokens[this.pos] }
  next() { return this.tokens[this.pos++] }
  is(text: string) { const t = this.peek; return t !== undefined && t.kind === 'punct' && t.text === text }
}

function parseValue(cur: Cursor): Value | null {
  const t = cur.peek
  if (!t) return null
  if (t.kind === 'string') { cur.next(); return { kind: 'string', value: t.text } }
  if (t.kind === 'number') { cur.next(); return { kind: 'number', value: t.text } }
  if (t.kind === 'punct' && t.text === '[') {
    cur.next()
    const items: Value[] = []
    while (!cur.is(']')) {
      if (!cur.peek) return null
      const v = parseValue(cur)
      if (!v) return null
      items.push(v)
      if (cur.is(',')) cur.next()
    }
    cur.next()
    return { kind: 'list', items }
  }
  if (t.kind === 'ident') {
    cur.next()
    let name = t.text
    while (cur.is('.') && cur.tokens[cur.pos + 1]?.kind === 'ident') { cur.next(); name += `.${cur.next().text}` }
    if (cur.is('(')) {
      cur.next()
      const args: Value[] = []
      while (!cur.is(')')) {
        if (!cur.peek) return null
        // a named argument inside a call is read as its value (`dbgenerated(map: "x")` does not occur in this schema)
        if (cur.peek.kind === 'ident' && cur.tokens[cur.pos + 1]?.kind === 'punct' && cur.tokens[cur.pos + 1].text === ':') { cur.next(); cur.next() }
        const v = parseValue(cur)
        if (!v) return null
        args.push(v)
        if (cur.is(',')) cur.next()
      }
      cur.next()
      return { kind: 'call', name, args }
    }
    return { kind: 'ident', value: name }
  }
  return null
}

function parseAttr(cur: Cursor, double: boolean): Attr | null {
  const at = cur.next()
  if (double) cur.next()
  const first = cur.peek
  if (!first || first.kind !== 'ident') return null
  cur.next()
  let name = first.text
  while (cur.is('.') && cur.tokens[cur.pos + 1]?.kind === 'ident') { cur.next(); name += `.${cur.next().text}` }
  const args: Arg[] = []
  if (cur.is('(')) {
    cur.next()
    while (!cur.is(')')) {
      if (!cur.peek) return null
      let argName: string | undefined
      if (cur.peek.kind === 'ident' && cur.tokens[cur.pos + 1]?.kind === 'punct' && cur.tokens[cur.pos + 1].text === ':') { argName = cur.next().text; cur.next() }
      const value = parseValue(cur)
      if (!value) return null
      args.push({ name: argName, value })
      if (cur.is(',')) cur.next()
    }
    cur.next()
  }
  return { name, args, line: at.line }
}

/** Splits the tokens of a block body into statements at newlines that are not inside brackets. */
function statements(tokens: Token[]): Token[][] {
  const out: Token[][] = []
  let current: Token[] = []
  let depth = 0
  for (const t of tokens) {
    if (t.kind === 'punct' && '([{'.includes(t.text)) depth++
    else if (t.kind === 'punct' && ')]}'.includes(t.text)) depth = Math.max(0, depth - 1)
    if (t.kind === 'newline' && depth === 0) { if (current.length) out.push(current); current = []; continue }
    if (t.kind === 'newline') continue
    current.push(t)
  }
  if (current.length) out.push(current)
  return out
}

export function parseSchema(text: string): PrismaSchema {
  const { tokens, errors } = tokenize(text)
  const schema: PrismaSchema = { models: [], enums: [], errors: [...errors] }
  let i = 0
  while (i < tokens.length) {
    const t = tokens[i]
    if (t.kind !== 'ident' || !['model', 'enum', 'generator', 'datasource', 'type', 'view'].includes(t.text)) { i++; continue }
    const name = tokens[i + 1]
    let open = i + 2
    while (tokens[open] && tokens[open].kind === 'newline') open++
    if (!name || name.kind !== 'ident' || !tokens[open] || tokens[open].text !== '{') { i++; continue }
    let depth = 0
    let close = open
    for (; close < tokens.length; close++) {
      if (tokens[close].kind === 'punct' && tokens[close].text === '{') depth++
      else if (tokens[close].kind === 'punct' && tokens[close].text === '}') { depth--; if (depth === 0) break }
    }
    if (close >= tokens.length) { schema.errors.push({ line: t.line, message: `block ${name.text} is not closed` }); break }
    const body = tokens.slice(open + 1, close)
    if (t.text === 'model') schema.models.push(parseModel(name.text, t.line, body, schema.errors))
    else if (t.text === 'enum') schema.enums.push(parseEnum(name.text, t.line, body, schema.errors))
    i = close + 1
  }
  return schema
}

function parseModel(name: string, line: number, body: Token[], errors: PrismaSchema['errors']): Model {
  const model: Model = { name, fields: [], attrs: [], line }
  for (const statement of statements(body)) {
    const cur = new Cursor(statement)
    const head = cur.peek
    if (head.kind === 'punct' && head.text === '@' && statement[1]?.text === '@') {
      const attr = parseAttr(cur, true)
      if (attr) model.attrs.push(attr)
      else errors.push({ line: head.line, message: `cannot read a block attribute in ${name}` })
      continue
    }
    if (head.kind !== 'ident') { errors.push({ line: head.line, message: `cannot read a line in ${name}` }); continue }
    cur.next()
    const type = cur.peek
    if (!type || type.kind !== 'ident') { errors.push({ line: head.line, message: `field ${name}.${head.text} has no type` }); continue }
    cur.next()
    let optional = false
    let list = false
    if (cur.is('?')) { cur.next(); optional = true } else if (cur.is('[') && cur.tokens[cur.pos + 1]?.text === ']') { cur.next(); cur.next(); list = true }
    const attrs: Attr[] = []
    let ok = true
    while (cur.peek) {
      if (cur.is('@')) {
        const attr = parseAttr(cur, false)
        if (!attr) { ok = false; break }
        attrs.push(attr)
      } else { ok = false; break }
    }
    if (!ok) { errors.push({ line: head.line, message: `cannot read the attributes of ${name}.${head.text}` }); continue }
    model.fields.push({ name: head.text, type: type.text, optional, list, attrs, line: head.line })
  }
  return model
}

function parseEnum(name: string, line: number, body: Token[], errors: PrismaSchema['errors']): Enum {
  const result: Enum = { name, values: [], attrs: [], line }
  for (const statement of statements(body)) {
    const cur = new Cursor(statement)
    const head = cur.peek
    if (head.kind === 'punct' && head.text === '@' && statement[1]?.text === '@') {
      const attr = parseAttr(cur, true)
      if (attr) result.attrs.push(attr)
      else errors.push({ line: head.line, message: `cannot read a block attribute in enum ${name}` })
      continue
    }
    if (head.kind !== 'ident') { errors.push({ line: head.line, message: `cannot read a line in enum ${name}` }); continue }
    cur.next()
    const attrs: Attr[] = []
    while (cur.peek) {
      const attr = cur.is('@') ? parseAttr(cur, false) : null
      if (!attr) { errors.push({ line: head.line, message: `cannot read the enum value line ${name}.${head.text} (one value per line)` }); break }
      attrs.push(attr)
    }
    result.values.push({ name: head.text, attrs })
  }
  return result
}

// ---- helpers over the parsed structure

export const stringArg = (attr: Attr | undefined, name?: string, position = 0): string | undefined => {
  if (!attr) return undefined
  const arg = name !== undefined ? attr.args.find((a) => a.name === name) : attr.args.filter((a) => a.name === undefined)[position]
  return arg && arg.value.kind === 'string' ? arg.value.value : undefined
}

export const attrOf = (attrs: Attr[], name: string) => attrs.find((a) => a.name === name)

/** The field names of a `[a, b]` argument, positional or named. */
export function fieldList(attr: Attr | undefined, name?: string): string[] | undefined {
  if (!attr) return undefined
  const arg = name !== undefined ? attr.args.find((a) => a.name === name) : attr.args.find((a) => a.name === undefined)
  if (!arg || arg.value.kind !== 'list') return undefined
  const out: string[] = []
  for (const item of arg.value.items) {
    if (item.kind === 'ident') out.push(item.value)
    else if (item.kind === 'call') out.push(item.name) // `title(sort: Desc)`: the column with options
    else return undefined
  }
  return out
}
