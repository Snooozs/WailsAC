// A PostgreSQL-aware tokenizer and statement splitter. A migration file is one string that the server splits itself,
// so the only splitter worth having is one that agrees with the server: quotes, dollar quoting, nested block comments
// and the `BEGIN ATOMIC` function body all hide semicolons. The test feeds hostile files to a real PostgreSQL and
// requires the same statements.

export type TokenKind = 'space' | 'comment' | 'word' | 'quoted' | 'string' | 'dollar' | 'number' | 'punct'

export interface Token {
  kind: TokenKind
  text: string
  start: number
  end: number
  line: number
}

export interface LexError {
  message: string
  line: number
}

export interface Statement {
  index: number
  text: string
  /** Tokens without whitespace and comments. */
  tokens: Token[]
  startLine: number
  endLine: number
  /** Comments between the previous statement (or the start of the file) and this one. */
  leading: Token[]
}

export interface SplitResult {
  statements: Statement[]
  /** Every comment token of the file, in order. */
  comments: Token[]
  errors: LexError[]
}

const isIdentStart = (c: string) => /[A-Za-z_\u0080-\uffff]/.test(c)
const isIdentPart = (c: string) => /[A-Za-z0-9_$\u0080-\uffff]/.test(c)

export function tokenize(sql: string): { tokens: Token[]; errors: LexError[] } {
  const tokens: Token[] = []
  const errors: LexError[] = []
  let i = 0
  let line = 1
  const push = (kind: TokenKind, start: number, end: number, startLine: number) => {
    tokens.push({ kind, text: sql.slice(start, end), start, end, line: startLine })
  }
  const advanceLines = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (sql[k] === '\n') line++
  }
  while (i < sql.length) {
    const c = sql[i]
    const start = i
    const startLine = line
    if (/\s/.test(c)) {
      while (i < sql.length && /\s/.test(sql[i])) { if (sql[i] === '\n') line++; i++ }
      push('space', start, i, startLine)
      continue
    }
    if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++
      push('comment', start, i, startLine)
      continue
    }
    if (c === '/' && sql[i + 1] === '*') {
      let depth = 1
      i += 2
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2 } else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2 } else i++
      }
      if (depth > 0) errors.push({ message: 'unterminated block comment', line: startLine })
      advanceLines(start, i)
      push('comment', start, i, startLine)
      continue
    }
    if (c === "'" || ((c === 'E' || c === 'e') && sql[i + 1] === "'") || ((c === 'U' || c === 'u') && sql[i + 1] === '&' && sql[i + 2] === "'") || (/[BbXxNn]/.test(c) && sql[i + 1] === "'" && (i === 0 || !isIdentPart(sql[i - 1])))) {
      const escapes = c === 'E' || c === 'e'
      i = sql.indexOf("'", i) + 1
      let closed = false
      while (i < sql.length) {
        if (escapes && sql[i] === '\\') { i += 2; continue }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { i += 2; continue }
          i++
          closed = true
          break
        }
        i++
      }
      if (!closed) { i = sql.length; errors.push({ message: 'unterminated string', line: startLine }) }
      advanceLines(start, i)
      push('string', start, i, startLine)
      continue
    }
    if (c === '"') {
      i++
      let closed = false
      while (i < sql.length) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') { i += 2; continue }
          i++
          closed = true
          break
        }
        i++
      }
      if (!closed) { i = sql.length; errors.push({ message: 'unterminated quoted identifier', line: startLine }) }
      advanceLines(start, i)
      push('quoted', start, i, startLine)
      continue
    }
    if (c === '$') {
      const open = /^\$([A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/.exec(sql.slice(i, i + 200))
      if (open) {
        const tag = open[0]
        const close = sql.indexOf(tag, i + tag.length)
        if (close < 0) { i = sql.length; errors.push({ message: 'unterminated dollar-quoted string', line: startLine }) } else i = close + tag.length
        advanceLines(start, i)
        push('dollar', start, i, startLine)
        continue
      }
      if (/\d/.test(sql[i + 1] ?? '')) {
        i++
        while (i < sql.length && /\d/.test(sql[i])) i++
        push('word', start, i, startLine)
        continue
      }
    }
    if (isIdentStart(c)) {
      i++
      while (i < sql.length && isIdentPart(sql[i])) i++
      push('word', start, i, startLine)
      continue
    }
    if (/\d/.test(c) || (c === '.' && /\d/.test(sql[i + 1] ?? ''))) {
      const m = /^(\d[\d_]*(\.\d*)?|\.\d+)([eE][+-]?\d+)?/.exec(sql.slice(i))!
      i += m[0].length
      push('number', start, i, startLine)
      continue
    }
    if (c === ':' && sql[i + 1] === ':') {
      i += 2
      push('punct', start, i, startLine)
      continue
    }
    i++
    push('punct', start, i, startLine)
  }
  return { tokens, errors }
}

const upper = (t: Token) => (t.kind === 'word' ? t.text.toUpperCase() : '')

export function splitStatements(sql: string): SplitResult {
  const { tokens, errors } = tokenize(sql)
  const statements: Statement[] = []
  const comments = tokens.filter((t) => t.kind === 'comment')
  let current: Token[] = []
  let leading: Token[] = []
  let pendingComments: Token[] = []
  let atomic = false
  let caseDepth = 0

  const finish = () => {
    if (!current.length) return
    const first = current[0]
    const last = current[current.length - 1]
    statements.push({
      index: statements.length,
      text: sql.slice(first.start, last.end),
      tokens: current,
      startLine: first.line,
      endLine: last.line + (last.text.match(/\n/g)?.length ?? 0),
      leading,
    })
    current = []
    leading = []
    atomic = false
    caseDepth = 0
  }

  for (const token of tokens) {
    if (token.kind === 'space') continue
    if (token.kind === 'comment') {
      if (current.length) continue
      pendingComments.push(token)
      continue
    }
    if (!current.length) { leading = pendingComments; pendingComments = [] }
    if (token.kind === 'punct' && token.text === ';' && !atomic) { finish(); continue }
    current.push(token)
    const word = upper(token)
    if (word === 'ATOMIC' && upper(current[current.length - 2] ?? token) === 'BEGIN' && /^CREATE\b/i.test(current[0].text) && current.slice(0, 8).some((t) => ['FUNCTION', 'PROCEDURE'].includes(upper(t)))) { atomic = true; caseDepth = 0 }
    else if (atomic) {
      if (word === 'CASE') caseDepth++
      else if (word === 'END') {
        if (caseDepth > 0) caseDepth--
        else atomic = false
      }
    }
  }
  finish()
  if (current.length) finish()
  return { statements, comments, errors }
}

// ---- views of a statement used by the classifier ----

/** Identifier text with PostgreSQL's folding: unquoted names are lower case, quoted names are exact. */
export function identOf(token: Token | undefined): string | null {
  if (!token) return null
  if (token.kind === 'quoted') return token.text.slice(1, -1).replace(/""/g, '"')
  if (token.kind === 'word') return token.text.toLowerCase()
  return null
}

/** The value of a string token (standard quoting) or the body of a dollar-quoted one. */
export function stringValue(token: Token): string {
  if (token.kind === 'dollar') { const tag = /^\$[^$]*\$/.exec(token.text)![0]; return token.text.slice(tag.length, token.text.length - tag.length) }
  const body = token.text.replace(/^[A-Za-z]*&?'/, '').slice(0, -1)
  return body.replace(/''/g, "'")
}

/** Splits tokens at commas that are not inside (), [] or {}. */
export function splitTopLevel(tokens: Token[], separator = ','): Token[][] {
  const out: Token[][] = []
  let depth = 0
  let part: Token[] = []
  for (const t of tokens) {
    if (t.kind === 'punct') {
      if ('([{'.includes(t.text)) depth++
      else if (')]}'.includes(t.text)) depth--
      else if (t.text === separator && depth === 0) { out.push(part); part = []; continue }
    }
    part.push(t)
  }
  out.push(part)
  return out
}

/** Index of the parenthesis that closes the opener at `from`, or -1. */
export function matchParen(tokens: Token[], from: number): number {
  let depth = 0
  for (let i = from; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.kind !== 'punct') continue
    if (t.text === '(') depth++
    else if (t.text === ')') { depth--; if (depth === 0) return i }
  }
  return -1
}
