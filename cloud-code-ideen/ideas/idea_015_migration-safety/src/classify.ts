// Turns one statement into the operations it performs. Tokens, not regular expressions over text: a keyword inside a
// string, a comment or a quoted identifier is never read as a keyword.
import { identOf, matchParen, splitStatements, splitTopLevel, stringValue, tokenize } from './sql.ts'
import type { Statement, Token } from './sql.ts'

export type OpKind =
  | 'create_table' | 'create_index' | 'create_type' | 'create_other'
  | 'drop_table' | 'drop_index' | 'drop_type' | 'drop_other'
  | 'truncate' | 'delete' | 'update' | 'insert'
  | 'add_column' | 'drop_column' | 'alter_column_type' | 'set_not_null' | 'drop_not_null' | 'set_default' | 'drop_default'
  | 'add_constraint' | 'drop_constraint' | 'validate_constraint'
  | 'rename_column' | 'rename_table' | 'rename_constraint' | 'rename_index' | 'rename_type' | 'rename_value'
  | 'add_enum_value' | 'alter_other' | 'do_block' | 'select' | 'transaction' | 'comment_on' | 'unknown'

export interface Op {
  kind: OpKind
  stmt: number
  line: number
  table?: string
  column?: string
  name?: string
  /** True when the operation was found inside a DO block body. */
  embedded?: boolean
  detail: Record<string, any>
}

/** Tokens as text, spaced as in the source: whatever separated two tokens (blanks, newlines, a comment) becomes one blank. */
export const textOf = (tokens: Token[]) => tokens.map((t, i) => (i && t.start > tokens[i - 1].end ? ` ${t.text}` : t.text)).join('')

const word = (t: Token | undefined) => (t && t.kind === 'word' ? t.text.toUpperCase() : '')
const is = (t: Token | undefined, ...words: string[]) => words.includes(word(t))
const punct = (t: Token | undefined, c: string) => Boolean(t && t.kind === 'punct' && t.text === c)

/** The column names of a parenthesised index or constraint list, or null when one entry is an expression. */
function plainColumns(tokens: Token[], open: number): { columns: string[] | null; close: number } {
  const close = matchParen(tokens, open)
  if (close < 0) return { columns: null, close: -1 }
  const columns: string[] = []
  for (const part of splitTopLevel(tokens.slice(open + 1, close))) {
    const name = identOf(part[0])
    if (name === null || part.slice(1).some((t) => t.kind !== 'word')) return { columns: null, close }
    columns.push(name)
  }
  return { columns, close }
}

/** schema.name or name; returns the last part and where parsing stopped. */
function qualifiedName(tokens: Token[], i: number): { name: string; schema?: string; next: number } | null {
  const first = identOf(tokens[i])
  if (first === null) return null
  if (punct(tokens[i + 1], '.')) {
    const second = identOf(tokens[i + 2])
    if (second !== null) return { name: second, schema: first, next: i + 3 }
  }
  return { name: first, next: i + 1 }
}

export const VOLATILE_FUNCTIONS = new Set(['random', 'gen_random_uuid', 'uuid_generate_v4', 'clock_timestamp', 'timeofday', 'nextval', 'setseed', 'gen_random_bytes'])
export const STABLE_FUNCTIONS = new Set(['now', 'transaction_timestamp', 'statement_timestamp', 'current_setting', 'current_schema', 'current_database', 'current_user', 'session_user', 'txid_current'])
const STABLE_KEYWORDS = new Set(['CURRENT_TIMESTAMP', 'CURRENT_DATE', 'CURRENT_TIME', 'LOCALTIMESTAMP', 'LOCALTIME', 'CURRENT_USER', 'SESSION_USER', 'CURRENT_SCHEMA'])
const SERIAL_TYPES = new Set(['SERIAL', 'BIGSERIAL', 'SMALLSERIAL', 'SERIAL2', 'SERIAL4', 'SERIAL8'])
const COLUMN_CLAUSE_STARTS = new Set(['NOT', 'NULL', 'CONSTRAINT', 'PRIMARY', 'UNIQUE', 'CHECK', 'REFERENCES', 'GENERATED', 'COLLATE', 'DEFAULT', 'COMPRESSION', 'STORAGE'])

export type Volatility = 'none' | 'immutable' | 'stable' | 'volatile' | 'unknown'

/** Function names (and bare keywords like CURRENT_TIMESTAMP) used by a default expression, judged by the tables above. */
export function defaultVolatility(tokens: Token[]): Volatility {
  let result: Volatility = tokens.length ? 'immutable' : 'none'
  const rank: Record<Volatility, number> = { none: 0, immutable: 1, stable: 2, unknown: 3, volatile: 4 }
  const raise = (v: Volatility) => { if (rank[v] > rank[result]) result = v }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.kind !== 'word') continue
    const name = t.text.toLowerCase()
    if (punct(tokens[i + 1], '(') && !punct(tokens[i - 1], '::')) {
      if (VOLATILE_FUNCTIONS.has(name)) raise('volatile')
      else if (STABLE_FUNCTIONS.has(name)) raise('stable')
      else if (!['array', 'row', 'jsonb_build_object', 'json_build_object', 'jsonb_build_array', 'to_jsonb', 'lower', 'upper', 'concat', 'coalesce', 'cast', 'jsonb', 'json', 'text', 'varchar', 'numeric', 'interval', 'timestamp', 'timestamptz', 'date', 'int', 'integer', 'bigint'].includes(name)) raise('unknown')
    } else if (STABLE_KEYWORDS.has(t.text.toUpperCase())) raise('stable')
  }
  return result
}

function parseColumnDefinition(tokens: Token[]): Record<string, any> {
  // tokens: everything after the column name
  const type: Token[] = []
  let i = 0
  let depth = 0
  for (; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.kind === 'punct') {
      if ('([{'.includes(t.text)) depth++
      else if (')]}'.includes(t.text)) depth--
    }
    if (depth === 0 && t.kind === 'word' && COLUMN_CLAUSE_STARTS.has(t.text.toUpperCase())) break
    type.push(t)
  }
  const detail: Record<string, any> = { type: textOf(type), notNull: false, hasDefault: false, defaultText: '', defaultVolatility: 'none' as Volatility, generated: false, identity: false, unique: false, primaryKey: false, references: null as string | null, check: false }
  const typeWord = word(type[0])
  if (SERIAL_TYPES.has(typeWord)) { detail.serial = true; detail.notNull = true; detail.hasDefault = true; detail.defaultVolatility = 'volatile' }
  depth = 0
  for (; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.kind === 'punct') {
      if ('([{'.includes(t.text)) { depth++; continue }
      if (')]}'.includes(t.text)) { depth--; continue }
    }
    if (depth !== 0) continue
    const w = word(t)
    if (w === 'NOT' && word(tokens[i + 1]) === 'NULL') { detail.notNull = true; i++ }
    else if (w === 'PRIMARY' && word(tokens[i + 1]) === 'KEY') { detail.primaryKey = true; detail.notNull = true }
    else if (w === 'UNIQUE') detail.unique = true
    else if (w === 'CHECK') detail.check = true
    else if (w === 'REFERENCES') { const q = qualifiedName(tokens, i + 1); detail.references = q ? q.name : '?' }
    else if (w === 'GENERATED') {
      if (word(tokens[i + 1]) === 'ALWAYS' && word(tokens[i + 2]) === 'AS' && punct(tokens[i + 3], '(')) detail.generated = true
      else detail.identity = true
    } else if (w === 'DEFAULT') {
      const expr: Token[] = []
      let d = 0
      let j = i + 1
      if (word(tokens[j]) === 'NULL') { detail.hasDefault = false; i = j; continue }
      for (; j < tokens.length; j++) {
        const u = tokens[j]
        if (u.kind === 'punct') {
          if ('([{'.includes(u.text)) d++
          else if (')]}'.includes(u.text)) d--
        }
        if (d === 0 && u.kind === 'word' && COLUMN_CLAUSE_STARTS.has(u.text.toUpperCase()) && expr.length) break
        expr.push(u)
      }
      detail.hasDefault = true
      detail.defaultText = textOf(expr)
      detail.defaultVolatility = defaultVolatility(expr)
      i = j - 1
    }
  }
  if (detail.identity) { detail.hasDefault = true; detail.defaultVolatility = 'volatile'; detail.notNull = true }
  return detail
}

function parseConstraint(tokens: Token[]): Record<string, any> {
  // tokens start at the word after ADD (CONSTRAINT name ... or UNIQUE ...)
  let i = 0
  let name: string | undefined
  if (is(tokens[i], 'CONSTRAINT')) { name = identOf(tokens[i + 1]) ?? undefined; i += 2 }
  const w = word(tokens[i])
  const detail: Record<string, any> = { constraintKind: 'other', constraintName: name, notValid: false, usingIndex: false, references: null, columns: null, refColumns: null, checkTokens: null, nullsNotDistinct: false }
  const firstParen = tokens.findIndex((t, k) => k >= i && punct(t, '('))
  if (w === 'UNIQUE' || w === 'PRIMARY') {
    detail.constraintKind = w === 'UNIQUE' ? 'unique' : 'primary_key'
    if (firstParen >= 0) detail.columns = plainColumns(tokens, firstParen).columns
    detail.nullsNotDistinct = tokens.some((t, k) => is(t, 'NULLS') && is(tokens[k + 1], 'NOT') && is(tokens[k + 2], 'DISTINCT'))
  }
  else if (w === 'FOREIGN') {
    detail.constraintKind = 'foreign_key'
    const r = tokens.findIndex((t) => is(t, 'REFERENCES'))
    const q = r >= 0 ? qualifiedName(tokens, r + 1) : null
    detail.references = q?.name ?? null
    if (firstParen >= 0) detail.columns = plainColumns(tokens, firstParen).columns
    if (q && punct(tokens[q.next], '(')) detail.refColumns = plainColumns(tokens, q.next).columns
  } else if (w === 'CHECK') {
    detail.constraintKind = 'check'
    if (firstParen >= 0) { const close = matchParen(tokens, firstParen); if (close > firstParen) detail.checkTokens = tokens.slice(firstParen + 1, close) }
  }
  else if (w === 'EXCLUDE') detail.constraintKind = 'exclude'
  for (let k = 0; k < tokens.length - 1; k++) {
    if (is(tokens[k], 'NOT') && is(tokens[k + 1], 'VALID')) detail.notValid = true
    if (is(tokens[k], 'USING') && is(tokens[k + 1], 'INDEX')) detail.usingIndex = true
  }
  return detail
}

function parseAlterTableAction(tokens: Token[], base: { stmt: number; line: number; table: string }): Op[] {
  const mk = (kind: OpKind, extra: Partial<Op> & { detail?: Record<string, any> } = {}): Op => ({ kind, stmt: base.stmt, line: base.line, table: base.table, ...extra, detail: extra.detail ?? {} })
  const w = word(tokens[0])
  if (w === 'ADD') {
    let i = 1
    if (is(tokens[i], 'CONSTRAINT', 'UNIQUE', 'PRIMARY', 'FOREIGN', 'CHECK', 'EXCLUDE')) return [mk('add_constraint', { detail: parseConstraint(tokens.slice(i)) })]
    if (is(tokens[i], 'COLUMN')) i++
    let ifNotExists = false
    if (is(tokens[i], 'IF') && is(tokens[i + 1], 'NOT') && is(tokens[i + 2], 'EXISTS')) { ifNotExists = true; i += 3 }
    const column = identOf(tokens[i])
    if (column === null) return [mk('alter_other', { detail: { text: tokens.map((t) => t.text).join(' ') } })]
    return [mk('add_column', { column, detail: { ifNotExists, ...parseColumnDefinition(tokens.slice(i + 1)) } })]
  }
  if (w === 'DROP') {
    let i = 1
    if (is(tokens[i], 'CONSTRAINT')) {
      i++
      let ifExists = false
      if (is(tokens[i], 'IF') && is(tokens[i + 1], 'EXISTS')) { ifExists = true; i += 2 }
      return [mk('drop_constraint', { name: identOf(tokens[i]) ?? undefined, detail: { ifExists } })]
    }
    if (is(tokens[i], 'COLUMN')) i++
    let ifExists = false
    if (is(tokens[i], 'IF') && is(tokens[i + 1], 'EXISTS')) { ifExists = true; i += 2 }
    const column = identOf(tokens[i])
    if (column === null) return [mk('alter_other', { detail: { text: tokens.map((t) => t.text).join(' ') } })]
    return [mk('drop_column', { column, detail: { ifExists } })]
  }
  if (w === 'ALTER') {
    let i = 1
    if (is(tokens[i], 'COLUMN')) i++
    const column = identOf(tokens[i])
    i++
    if (column === null) return [mk('alter_other', { detail: { text: tokens.map((t) => t.text).join(' ') } })]
    if (is(tokens[i], 'SET') && is(tokens[i + 1], 'DATA') && is(tokens[i + 2], 'TYPE')) i += 2
    if (is(tokens[i], 'TYPE')) {
      const using = tokens.findIndex((t, k) => k > i && is(t, 'USING'))
      return [mk('alter_column_type', { column, detail: { type: textOf(tokens.slice(i + 1, using < 0 ? undefined : using)), using: using >= 0 } })]
    }
    if (is(tokens[i], 'SET') && is(tokens[i + 1], 'NOT') && is(tokens[i + 2], 'NULL')) return [mk('set_not_null', { column })]
    if (is(tokens[i], 'DROP') && is(tokens[i + 1], 'NOT') && is(tokens[i + 2], 'NULL')) return [mk('drop_not_null', { column })]
    if (is(tokens[i], 'SET') && is(tokens[i + 1], 'DEFAULT')) {
      const expr = tokens.slice(i + 2)
      return [mk('set_default', { column, detail: { defaultText: textOf(expr), tokens: expr, defaultVolatility: defaultVolatility(expr) } })]
    }
    if (is(tokens[i], 'DROP') && is(tokens[i + 1], 'DEFAULT')) return [mk('drop_default', { column })]
    return [mk('alter_other', { column, detail: { text: tokens.map((t) => t.text).join(' ') } })]
  }
  if (w === 'RENAME') {
    let i = 1
    if (is(tokens[i], 'CONSTRAINT')) return [mk('rename_constraint', { name: identOf(tokens[i + 1]) ?? undefined, detail: { to: identOf(tokens[i + 3]) } })]
    if (is(tokens[i], 'TO')) return [mk('rename_table', { detail: { to: identOf(tokens[i + 1]) } })]
    if (is(tokens[i], 'COLUMN')) i++
    return [mk('rename_column', { column: identOf(tokens[i]) ?? undefined, detail: { to: identOf(tokens[i + 2]) } })]
  }
  if (w === 'VALIDATE' && is(tokens[1], 'CONSTRAINT')) return [mk('validate_constraint', { name: identOf(tokens[2]) ?? undefined })]
  return [mk('alter_other', { detail: { text: tokens.map((t) => t.text).join(' ') } })]
}

function afterTarget(tokens: Token[], i: number, skip: string[][]): number {
  // skips optional keyword groups such as [IF EXISTS] [ONLY]
  let moved = true
  while (moved) {
    moved = false
    for (const group of skip) {
      if (group.every((g, k) => is(tokens[i + k], g))) { i += group.length; moved = true }
    }
  }
  return i
}

/**
 * Data-changing statements found by scanning tokens: the body of a DO block (embedded) or the parts of a WITH statement.
 * Heuristic by design: it reads keyword patterns, not the grammar.
 */
function scanDml(sig: Token[], base: { stmt: number; line: number }, embedded: boolean): Op[] {
  const ops: Op[] = []
  const mk = (kind: OpKind, table: string | undefined, detail: Record<string, any> = {}): Op => ({ kind, stmt: base.stmt, line: base.line, table, ...(embedded ? { embedded: true } : {}), detail })
  for (let i = 0; i < sig.length; i++) {
    const w = word(sig[i])
    if (w === 'UPDATE' && !is(sig[i - 1], 'FOR', 'ON', 'OF', 'DO')) {
      const u = parseUpdate(sig, i)
      if (u.table && u.setColumns.length) ops.push(mk('update', u.table, { setColumns: u.setColumns, hasWhere: u.hasWhere, assignments: u.assignments, tokens: sig.slice(i) }))
    } else if (w === 'DELETE' && is(sig[i + 1], 'FROM')) {
      const q = qualifiedName(sig, afterTarget(sig, i + 2, [['ONLY']]))
      if (q) {
        const stop = sig.findIndex((t, k) => k > i && punct(t, ';'))
        ops.push(mk('delete', q.name, { hasWhere: sig.slice(i, stop < 0 ? undefined : stop).some((t) => is(t, 'WHERE')) }))
      }
    } else if (w === 'INSERT' && is(sig[i + 1], 'INTO')) {
      const q = qualifiedName(sig, i + 2)
      if (q) ops.push(mk('insert', q.name))
    } else if (w === 'TRUNCATE') {
      const q = qualifiedName(sig, afterTarget(sig, i + 1, [['TABLE'], ['ONLY']]))
      if (q) ops.push(mk('truncate', q.name))
    } else if (w === 'DROP' && is(sig[i + 1], 'TABLE')) {
      const q = qualifiedName(sig, afterTarget(sig, i + 2, [['IF', 'EXISTS']]))
      if (q) ops.push(mk('drop_table', q.name))
    } else if (w === 'ALTER' && is(sig[i + 1], 'TABLE')) {
      const q = qualifiedName(sig, afterTarget(sig, i + 2, [['IF', 'EXISTS'], ['ONLY']]))
      if (q) {
        const actionStart = q.next
        const end = sig.findIndex((t, k) => k >= actionStart && punct(t, ';'))
        const actions = splitTopLevel(sig.slice(actionStart, end < 0 ? undefined : end))
        for (const a of actions) if (a.length) for (const op of parseAlterTableAction(a, { ...base, table: q.name })) ops.push(embedded ? { ...op, embedded: true } : op)
      }
    }
  }
  return ops
}

/** `UPDATE [ONLY] table [[AS] alias] SET a = .., b = .. [FROM ..] [WHERE ..]` starting at tokens[from] (the UPDATE keyword). */
function parseUpdate(tokens: Token[], from: number): { table?: string; setColumns: string[]; hasWhere: boolean; assignments: Token[][] } {
  const i = afterTarget(tokens, from + 1, [['ONLY']])
  const q = qualifiedName(tokens, i)
  const setAt = tokens.findIndex((t, k) => k >= (q ? q.next : i) && is(t, 'SET'))
  let depth = 0
  let end = tokens.length
  let hasWhere = false
  if (setAt >= 0) {
    for (let k = setAt + 1; k < tokens.length; k++) {
      const t = tokens[k]
      if (t.kind === 'punct') {
        if (t.text === '(') depth++
        else if (t.text === ')') depth--
        else if (depth === 0 && t.text === ';') { if (end === tokens.length) end = k; break }
      }
      if (depth < 0) { if (end === tokens.length) end = k; break }
      if (depth === 0 && is(t, 'FROM', 'WHERE', 'RETURNING') && end === tokens.length) end = k
      if (depth === 0 && is(t, 'WHERE')) hasWhere = true
    }
  }
  const assignments: Token[][] = []
  for (const a of setAt < 0 ? [] : splitTopLevel(tokens.slice(setAt + 1, end))) {
    // SET (a, b) = (1, 2): every listed column is assigned. Each takes its own value when the right-hand side is a list
    // of the same length; a sub-select or a list of another length is read as a whole for each column.
    const close = punct(a[0], '(') ? matchParen(a, 0) : -1
    if (close > 0 && punct(a[close + 1], '=')) {
      const rhs = is(a[close + 2], 'ROW') ? a.slice(close + 3) : a.slice(close + 2)
      const names = splitTopLevel(a.slice(1, close))
      const values = punct(rhs[0], '(') && matchParen(rhs, 0) === rhs.length - 1 && !is(rhs[1], 'SELECT', 'WITH', 'VALUES') ? splitTopLevel(rhs.slice(1, -1)) : []
      names.forEach((part, n) => assignments.push([part[0], a[close + 1], ...(values.length === names.length ? values[n] : a.slice(close + 2))]))
    } else assignments.push(a)
  }
  const setColumns = assignments.map((a) => identOf(a[0])).filter((c): c is string => c !== null)
  return { table: q?.name, setColumns, hasWhere, assignments }
}

export function classifyStatement(stmt: Statement): Op[] {
  const tokens = stmt.tokens
  const base = { stmt: stmt.index, line: stmt.startLine }
  const mk = (kind: OpKind, extra: Partial<Op> & { detail?: Record<string, any> } = {}): Op => ({ kind, ...base, ...extra, detail: extra.detail ?? {} })
  const first = word(tokens[0])

  if (first === 'CREATE') {
    let i = 1
    let unique = false
    while (is(tokens[i], 'OR', 'REPLACE', 'UNIQUE', 'TEMP', 'TEMPORARY', 'UNLOGGED', 'GLOBAL', 'LOCAL')) { if (is(tokens[i], 'UNIQUE')) unique = true; i++ }
    const object = word(tokens[i])
    i++
    if (object === 'TABLE') {
      i = afterTarget(tokens, i, [['IF', 'NOT', 'EXISTS']])
      const q = qualifiedName(tokens, i)
      return [mk('create_table', { table: q?.name, detail: { asSelect: tokens.some((t, k) => k > i && is(t, 'AS') && is(tokens[k + 1], 'SELECT', 'WITH', 'TABLE')) } })]
    }
    if (object === 'INDEX') {
      let concurrently = false
      if (is(tokens[i], 'CONCURRENTLY')) { concurrently = true; i++ }
      i = afterTarget(tokens, i, [['IF', 'NOT', 'EXISTS']])
      let name: string | null = null
      if (!is(tokens[i], 'ON')) { name = identOf(tokens[i]); i++ }
      if (is(tokens[i], 'ON')) i++
      i = afterTarget(tokens, i, [['ONLY']])
      const q = qualifiedName(tokens, i)
      const open = tokens.findIndex((t) => punct(t, '('))
      const listed = open >= 0 ? plainColumns(tokens, open) : { columns: null, close: -1 }
      const where = tokens.findIndex((t, k) => k > (q?.next ?? 0) && is(t, 'WHERE'))
      const nullsNotDistinct = tokens.some((t, k) => is(t, 'NULLS') && is(tokens[k + 1], 'NOT') && is(tokens[k + 2], 'DISTINCT'))
      return [mk('create_index', { table: q?.name, name: name ?? undefined, detail: { unique, concurrently, partial: where >= 0, columns: listed.columns, predicate: where >= 0 ? tokens.slice(where + 1) : null, nullsNotDistinct } })]
    }
    if (object === 'TYPE') { const q = qualifiedName(tokens, i); return [mk('create_type', { name: q?.name })] }
    return [mk('create_other', { detail: { object: tokens.slice(1, 6).map((t) => t.text).join(' ') } })]
  }

  if (first === 'DROP') {
    let i = 1
    const object = word(tokens[i]); i++
    let concurrently = false
    if (is(tokens[i], 'CONCURRENTLY')) { concurrently = true; i++ }
    let ifExists = false
    if (is(tokens[i], 'IF') && is(tokens[i + 1], 'EXISTS')) { ifExists = true; i += 2 }
    const names: string[] = []
    let j = i
    for (;;) {
      const q = qualifiedName(tokens, j)
      if (!q) break
      names.push(q.name)
      j = q.next
      if (punct(tokens[j], ',')) j++
      else break
    }
    const kindFor: Record<string, OpKind> = { TABLE: 'drop_table', INDEX: 'drop_index', TYPE: 'drop_type' }
    const kind = kindFor[object] ?? 'drop_other'
    return names.map((name) => mk(kind, { table: kind === 'drop_table' ? name : undefined, name, detail: { ifExists, concurrently, object, cascade: tokens.some((t) => is(t, 'CASCADE')) } }))
      .concat(names.length ? [] : [mk('drop_other', { detail: { object, ifExists } })])
  }

  if (first === 'ALTER') {
    const object = word(tokens[1])
    if (object === 'TABLE') {
      let i = afterTarget(tokens, 2, [['IF', 'EXISTS'], ['ONLY']])
      const q = qualifiedName(tokens, i)
      if (!q) return [mk('alter_other', { detail: { text: stmt.text.slice(0, 80) } })]
      i = q.next
      if (punct(tokens[i], '*')) i++
      const actions = splitTopLevel(tokens.slice(i)).filter((a) => a.length)
      if (!actions.length) return [mk('alter_other', { table: q.name })]
      return actions.flatMap((a) => parseAlterTableAction(a, { ...base, table: q.name }))
    }
    if (object === 'TYPE') {
      const q = qualifiedName(tokens, 2)
      if (q && is(tokens[q.next], 'ADD') && is(tokens[q.next + 1], 'VALUE')) {
        let i = q.next + 2
        let ifNotExists = false
        if (is(tokens[i], 'IF') && is(tokens[i + 1], 'NOT') && is(tokens[i + 2], 'EXISTS')) { ifNotExists = true; i += 3 }
        const value = tokens[i]?.kind === 'string' ? stringValue(tokens[i]) : undefined
        return [mk('add_enum_value', { name: q.name, detail: { value, ifNotExists } })]
      }
      if (q && is(tokens[q.next], 'RENAME')) {
        if (is(tokens[q.next + 1], 'VALUE')) return [mk('rename_value', { name: q.name, detail: { from: tokens[q.next + 2] ? stringValue(tokens[q.next + 2]) : undefined } })]
        if (is(tokens[q.next + 1], 'TO')) return [mk('rename_type', { name: q.name })]
      }
      return [mk('alter_other', { detail: { object: 'TYPE', text: stmt.text.slice(0, 80) } })]
    }
    if (object === 'INDEX') {
      let i = afterTarget(tokens, 2, [['IF', 'EXISTS']])
      const q = qualifiedName(tokens, i)
      if (q && is(tokens[q.next], 'RENAME') && is(tokens[q.next + 1], 'TO')) return [mk('rename_index', { name: q.name })]
      return [mk('alter_other', { detail: { object: 'INDEX' } })]
    }
    return [mk('alter_other', { detail: { object, text: stmt.text.slice(0, 80) } })]
  }

  if (first === 'UPDATE') {
    const u = parseUpdate(tokens, 0)
    return [mk('update', { table: u.table, detail: { setColumns: u.setColumns, hasWhere: u.hasWhere, assignments: u.assignments, tokens } })]
  }

  if (first === 'INSERT') {
    const q = is(tokens[1], 'INTO') ? qualifiedName(tokens, 2) : null
    return [mk('insert', { table: q?.name })]
  }

  if (first === 'DELETE') {
    const q = is(tokens[1], 'FROM') ? qualifiedName(tokens, afterTarget(tokens, 2, [['ONLY']])) : null
    return [mk('delete', { table: q?.name, detail: { hasWhere: tokens.some((t) => is(t, 'WHERE')) } })]
  }

  if (first === 'TRUNCATE') {
    const names: string[] = []
    let j = afterTarget(tokens, 1, [['TABLE'], ['ONLY']])
    for (;;) {
      const q = qualifiedName(tokens, j)
      if (!q) break
      names.push(q.name)
      j = q.next
      if (punct(tokens[j], ',')) j = afterTarget(tokens, j + 1, [['ONLY']])
      else break
    }
    return names.map((table) => mk('truncate', { table }))
  }

  if (first === 'DO') {
    const body = tokens.find((t) => t.kind === 'dollar' || t.kind === 'string')
    const ops = [mk('do_block')]
    if (body) ops.push(...scanDml(tokenize(stringValue(body)).tokens.filter((t) => t.kind !== 'space' && t.kind !== 'comment'), base, true))
    return ops
  }

  if (first === 'COMMENT') return [mk('comment_on')]
  if (first === 'BEGIN' || first === 'COMMIT' || first === 'ROLLBACK' || first === 'END' || first === 'SAVEPOINT' || (first === 'START' && is(tokens[1], 'TRANSACTION'))) return [mk('transaction', { detail: { statement: first } })]
  if (first === 'SELECT' || first === 'WITH' || first === 'VALUES' || first === 'TABLE') {
    const dml = first === 'WITH' ? scanDml(tokens, base, false) : []
    return dml.length ? dml : [mk('select')]
  }
  if (['GRANT', 'REVOKE', 'SET', 'RESET', 'ANALYZE', 'VACUUM', 'REINDEX', 'CLUSTER', 'REFRESH', 'LOCK', 'NOTIFY', 'LISTEN', 'CALL', 'PERFORM', 'EXECUTE', 'COPY'].includes(first)) return [mk('alter_other', { detail: { object: first } })]
  return [mk('unknown', { detail: { first } })]
}

export function classifyFile(sql: string): { statements: Statement[]; ops: Op[]; comments: Token[]; errors: { message: string; line: number }[] } {
  const split = splitStatements(sql)
  const ops: Op[] = []
  for (const s of split.statements) ops.push(...classifyStatement(s))
  return { statements: split.statements, ops, comments: split.comments, errors: split.errors }
}
