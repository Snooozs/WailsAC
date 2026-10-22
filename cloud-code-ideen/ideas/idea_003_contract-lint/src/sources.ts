import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Sources } from './rules.ts'

export function fsSources(repoRoot: string): Sources {
  return { read: (path) => readFileSync(resolve(repoRoot, path), 'utf8') }
}

/** Test helper: applies string transforms on top of real sources without touching the files. */
export function overlay(base: Sources, patches: Record<string, (text: string) => string>): Sources {
  return {
    read(path) {
      const text = base.read(path)
      const patch = patches[path]
      return patch ? patch(text) : text
    },
  }
}
