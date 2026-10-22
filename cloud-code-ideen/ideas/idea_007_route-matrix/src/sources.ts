// Where the files come from: the real file system, or an in-memory map for tests.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { summarizeFile } from './extract.ts'
import type { FileSummary } from './extract.ts'
import { buildMatrix, PANEL_VOCABULARY, trackedCallNames } from './analyze.ts'
import type { Matrix, Vocabulary } from './analyze.ts'

export type FileSet = { files: Record<string, string>; entry: string }

/** All non-test .ts files below `srcDir`, keyed by path relative to `srcDir` with forward slashes. */
export function readSourceTree(srcDir: string, entry = 'index.ts'): FileSet {
  const files: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p) }
      else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.d.ts')) files[p.slice(srcDir.length + 1).split('\\').join('/')] = readFileSync(p, 'utf8')
    }
  }
  walk(resolve(srcDir))
  return { files, entry }
}

/** Resolves "./x.js" / "../lib/y" / "./dir" against the known file names the way the Panel's imports are written. */
export function makeResolver(known: ReadonlySet<string>) {
  return (from: string, spec: string): string | null => {
    if (!spec.startsWith('.')) return null
    const base = join(dirname(from), spec).split('\\').join('/').replace(/^\.\//, '')
    const candidates = [base.replace(/\.js$/, '.ts'), `${base}.ts`, `${base}/index.ts`]
    return candidates.find((c) => known.has(c)) ?? null
  }
}

export function analyzeFileSet(ts: unknown, set: FileSet, vocabulary: Vocabulary = PANEL_VOCABULARY): Matrix & { summaries: Record<string, FileSummary> } {
  const summaries: Record<string, FileSummary> = {}
  const trackedCalls = trackedCallNames(vocabulary)
  for (const [file, text] of Object.entries(set.files)) summaries[file] = summarizeFile(ts, text, file, { trackedCalls })
  const matrix = buildMatrix({ entry: set.entry, summaries, resolveImport: makeResolver(new Set(Object.keys(set.files))), vocabulary })
  return { ...matrix, summaries }
}

/** TypeScript is a Panel dev dependency. Order: $TYPESCRIPT_PATH, <panel>/node_modules, the sandbox tool directory. */
export async function loadTypeScript(panelDir?: string): Promise<{ ts: any; from: string }> {
  const { createRequire } = await import('node:module')
  const candidates = [process.env.TYPESCRIPT_PATH, panelDir ? join(panelDir, 'node_modules/typescript') : undefined, '/opt/node-tools/node_modules/typescript'].filter((x): x is string => Boolean(x))
  for (const c of candidates) {
    if (!existsSync(c)) continue
    return { ts: createRequire(join(dirname(c), 'x.js'))(c), from: c }
  }
  throw new Error(`TypeScript not found (tried ${candidates.join(', ')}). Install the Panel dev dependencies or set TYPESCRIPT_PATH.`)
}
