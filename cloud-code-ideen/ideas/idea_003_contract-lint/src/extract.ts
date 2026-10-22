// Small, dependency-free extractors for the source shapes that carry cross-file contracts:
// JS/TS `new Set([...])` / object literals / numeric constants and Lua tables / numeric locals.
// They scan with string and comment awareness, because comments in these files contain quotes
// and brackets (and a naive regex would happily "find" keys inside prose).

export type Lang = 'js' | 'lua'

/** Replaces comments with spaces (keeps offsets and newlines stable); leaves strings intact. */
export function blankComments(text: string, lang: Lang): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1]
    if (c === '"' || c === "'" || (lang === 'js' && c === '`')) {
      const quote = c
      out += c
      i++
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\') {
          out += text[i]
          i++
          if (i < text.length) out += text[i]
          i++
          continue
        }
        if (text[i] === '\n' && quote !== '`') break
        out += text[i]
        i++
      }
      if (i < text.length) {
        out += text[i]
        i++
      }
      continue
    }
    if (lang === 'js' && c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') {
        out += ' '
        i++
      }
      continue
    }
    if (lang === 'js' && c === '/' && next === '*') {
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        out += text[i] === '\n' ? '\n' : ' '
        i++
      }
      out += '  '
      i += 2
      continue
    }
    if (lang === 'lua' && c === '-' && next === '-') {
      if (text.startsWith('--[[', i)) {
        while (i < text.length && !text.startsWith(']]', i)) {
          out += text[i] === '\n' ? '\n' : ' '
          i++
        }
        out += '  '
        i += 2
        continue
      }
      while (i < text.length && text[i] !== '\n') {
        out += ' '
        i++
      }
      continue
    }
    out += c
    i++
  }
  return out
}

const OPEN = '([{'
const CLOSE = ')]}'

/** Returns the text between the bracket at `openIndex` and its partner (exclusive). */
export function bracketBlock(clean: string, openIndex: number): string | null {
  if (!OPEN.includes(clean[openIndex])) return null
  let depth = 0
  for (let i = openIndex; i < clean.length; i++) {
    const c = clean[i]
    if (c === '"' || c === "'" || c === '`') {
      const quote = c
      i++
      while (i < clean.length && clean[i] !== quote) {
        if (clean[i] === '\\') i++
        i++
      }
      continue
    }
    if (OPEN.includes(c)) depth++
    else if (CLOSE.includes(c)) {
      depth--
      if (depth === 0) return clean.slice(openIndex + 1, i)
    }
  }
  return null
}

/** Finds `startPattern`, then the first opening bracket after it, and returns that block. */
export function blockAfter(source: string, startPattern: RegExp, lang: Lang, bracket: '[' | '{' | '(' = '['): string | null {
  const clean = blankComments(source, lang)
  const match = startPattern.exec(clean)
  if (!match) return null
  const open = clean.indexOf(bracket, match.index + match[0].length - (match[0].endsWith(bracket) ? 1 : 0))
  if (open < 0) return null
  return bracketBlock(clean, open)
}

export function quotedStrings(block: string): string[] {
  const found: string[] = []
  const pattern = /(["'])((?:\\.|(?!\1).)*)\1/g
  let m: RegExpExecArray | null
  while ((m = pattern.exec(block))) found.push(m[2])
  return found
}

/** Keys at nesting depth 0 of an object/table literal body (`key:` in JS, `key =` in Lua). */
export function topLevelKeys(block: string, lang: Lang): string[] {
  const keys: string[] = []
  let depth = 0
  let atStatementStart = true
  const keyPattern = lang === 'js' ? /^\s*(?:(["'])([^"']+)\1|([A-Za-z_$][\w$]*))\s*:/ : /^\s*(?:\[\s*(["'])([^"']+)\1\s*\]|([A-Za-z_][\w]*))\s*=(?!=)/
  for (let i = 0; i < block.length; i++) {
    const c = block[i]
    // A key is recognised before the character is consumed, so quoted keys ('two': 2) count.
    if (depth === 0 && atStatementStart && !/\s/.test(c)) {
      const m = keyPattern.exec(block.slice(i))
      if (m) keys.push(m[2] ?? m[3])
      atStatementStart = false
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c
      i++
      while (i < block.length && block[i] !== quote) {
        if (block[i] === '\\') i++
        i++
      }
      continue
    }
    if (OPEN.includes(c)) {
      depth++
      continue
    }
    if (CLOSE.includes(c)) {
      depth--
      continue
    }
    if (depth === 0 && c === ',') atStatementStart = true
  }
  return keys
}

export function numberAfter(source: string, pattern: RegExp, lang: Lang): number | null {
  const clean = blankComments(source, lang)
  const match = pattern.exec(clean)
  if (!match) return null
  const expr = match[1].trim()
  // Only plain products of integers, e.g. `24 * 1024 * 1024`; anything else is refused.
  if (!/^\d+(\s*\*\s*\d+)*$/.test(expr)) return null
  return expr.split('*').reduce((product, part) => product * Number(part.trim()), 1)
}

export function setDiff<T>(a: Iterable<T>, b: Iterable<T>): T[] {
  const other = new Set(b)
  return [...new Set(a)].filter((item) => !other.has(item)).sort() as T[]
}

export function sameSet<T>(a: Iterable<T>, b: Iterable<T>): boolean {
  return setDiff(a, b).length === 0 && setDiff(b, a).length === 0
}
