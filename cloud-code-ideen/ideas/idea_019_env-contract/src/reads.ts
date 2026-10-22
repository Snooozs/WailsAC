// Where the source reads environment variables, and how: with a fallback for a missing value (`?? x`), with a fallback for
// an empty one (`|| x`), or bare. A read through a computed key (`process.env[name]`) is reported as dynamic; the names such
// a read can have appear as plain words somewhere else in the source, which `mentionedIn` finds.
import type { Evidence, Repo } from './repo.ts'

export type ReadForm = 'nullish-default' | 'falsy-default' | 'bare' | 'dynamic'
export interface EnvRead { name: string; form: ReadForm; file: string; line: number; text: string; fallback: string | null }

const PROCESS_ENV = /process\.env(?:\.([A-Z][A-Z0-9_]*)(?![A-Za-z0-9_])|\[\s*(["'])([A-Z][A-Z0-9_]*)\2\s*\]|\[([^\]]*)\])/g
const PARAM_ENV = /(?<![A-Za-z0-9_.])env\.([A-Z][A-Z0-9_]*)(?![A-Za-z0-9_])/g
/** `?.trim()`, `.toLowerCase()` and the like between the variable and its fallback. */
const AFTER = /^(?:\??\.[A-Za-z]+\([^)]*\))*\s*(\?\?|\|\|)\s*([^;,)\n]*)/

export function readsIn(file: string, text: string, pattern: RegExp = PROCESS_ENV): EnvRead[] {
  const out: EnvRead[] = []
  const lines = text.split('\n')
  const lineStarts: number[] = []
  let offset = 0
  for (const l of lines) { lineStarts.push(offset); offset += l.length + 1 }
  const lineAt = (index: number) => {
    let lo = 0
    let hi = lineStarts.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= index) lo = mid; else hi = mid - 1 }
    return lo
  }
  for (const m of text.matchAll(pattern)) {
    const name = m[1] ?? m[3]
    const index = m.index ?? 0
    const line = lineAt(index)
    const base = { file, line: line + 1, text: lines[line].trim().slice(0, 160) }
    if (name === undefined) { if (m[4] !== undefined) out.push({ ...base, name: '<computed>', form: 'dynamic', fallback: null }); continue }
    const after = AFTER.exec(text.slice(index + m[0].length))
    out.push({ ...base, name, form: after ? (after[1] === '??' ? 'nullish-default' : 'falsy-default') : 'bare', fallback: after ? after[2].trim().slice(0, 60) : null })
  }
  return out
}

/** Reads below the given folders. `paramFiles` are files whose variables come in as `env.NAME` (a parameter) rather than `process.env.NAME`. */
export function scanReads(repo: Repo, dirs: string[], extensions: string[], paramFiles: string[] = []): EnvRead[] {
  const out: EnvRead[] = []
  for (const dir of dirs) {
    for (const file of repo.list(dir, extensions)) {
      const text = repo.read(file) ?? ''
      out.push(...readsIn(file, text))
      if (paramFiles.includes(file)) out.push(...readsIn(file, text, PARAM_ENV))
    }
  }
  return out
}

/** The first place in the source below `dirs` where `name` appears as a whole word. */
export function mentionedIn(repo: Repo, dirs: string[], extensions: string[], name: string): Evidence | null {
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`)
  for (const dir of dirs) {
    for (const file of repo.list(dir, extensions)) {
      const text = repo.read(file)
      if (text === null) continue
      const m = pattern.exec(text)
      if (m) {
        const line = text.slice(0, m.index).split('\n').length
        return { file, line, text: text.split('\n')[line - 1].trim().slice(0, 160) }
      }
    }
  }
  return null
}
