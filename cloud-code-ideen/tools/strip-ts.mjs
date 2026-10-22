// Turns the erasable-syntax TypeScript modules of an experiment into browser-ready ESM.
// Usage: node tools/strip-ts.mjs <srcDir> <outDir>
// Single source of truth stays the .ts files; the output is generated and never edited by hand.
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { stripTypeScriptTypes } from 'node:module'

export function stripDirectory(srcDir, outDir) {
  mkdirSync(outDir, { recursive: true })
  const written = []
  for (const name of readdirSync(srcDir)) {
    if (!name.endsWith('.ts')) continue
    const source = readFileSync(join(srcDir, name), 'utf8')
    const stripped = stripTypeScriptTypes(source, { mode: 'strip' })
    const rewritten = stripped.replace(/(from\s+['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1$2.js$3')
    const target = join(outDir, name.replace(/\.ts$/, '.js'))
    writeFileSync(target, rewritten)
    written.push(target)
  }
  return written
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [src, out] = process.argv.slice(2)
  if (!src || !out) {
    console.error('usage: node tools/strip-ts.mjs <srcDir> <outDir>')
    process.exit(2)
  }
  const files = stripDirectory(resolve(src), resolve(out))
  console.log(`wrote ${files.length} file(s) to ${resolve(out)}`)
}
