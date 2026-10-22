// The code under examination, as a thing that can be read. The real one reads the working tree; the tests use one made of
// strings, so every check can be shown to change its answer when the code it reads changes.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export interface Repo {
  read(path: string): string | null
  /** Source files below a directory, as paths from the repository root, without tests and build output. */
  list(dir: string, extensions: string[]): string[]
}

export interface Evidence { file: string; line: number; text: string }

const SKIP_DIRS = new Set(['node_modules', 'dist', '.next', '.turbo', 'coverage', 'test', 'tests', '__tests__'])
export const isTestFile = (path: string) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(path)

export function fsRepo(root: string): Repo {
  const walk = (dir: string, extensions: string[], out: string[]) => {
    let entries
    try { entries = readdirSync(join(root, dir), { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const relative = `${dir}/${entry.name}`
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) walk(relative, extensions, out) }
      else if (extensions.some((e) => entry.name.endsWith(e)) && !isTestFile(entry.name)) out.push(relative)
    }
  }
  return {
    read: (path) => { try { return readFileSync(join(root, path), 'utf8') } catch { return null } },
    list: (dir, extensions) => { const out: string[] = []; walk(dir.replace(/\/$/, ''), extensions, out); return out.sort() },
  }
}

export function memoryRepo(files: Record<string, string>): Repo {
  return {
    read: (path) => files[path] ?? null,
    list: (dir, extensions) => Object.keys(files).filter((f) => f.startsWith(`${dir.replace(/\/$/, '')}/`) && extensions.some((e) => f.endsWith(e)) && !isTestFile(f)).sort(),
  }
}

/** The first line (1-based) of `text` that the pattern matches; 0 when none does. */
export function lineOf(text: string, pattern: RegExp): number {
  const m = pattern.exec(text)
  return m ? text.slice(0, m.index).split('\n').length : 0
}

export function evidenceFor(file: string, text: string, pattern: RegExp): Evidence | null {
  const line = lineOf(text, pattern)
  return line ? { file, line, text: text.split('\n')[line - 1].trim().slice(0, 160) } : null
}
