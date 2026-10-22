import { CATALOGUE, type Entry, type SourceFile } from './catalogue.ts'

export type Sources = Record<SourceFile, string>

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** printf specifiers in an anchor (%s, %d, %.1f) match any short text. */
function anchorPresent(anchor: string, text: string): boolean {
  if (!anchor.includes('%')) return text.includes(anchor)
  return new RegExp(escapeRegex(anchor).replace(/%(?:\\\.\d)?[sdf]/g, '.{1,40}?')).test(text)
}

/** Entries whose message no longer appears in the shipped source: the explanation may be stale. */
export function findDriftedEntries(sources: Sources, catalogue: Entry[] = CATALOGUE): Entry[] {
  return catalogue.filter((entry) => !anchorPresent(entry.anchor, sources[entry.source]))
}
