import { CATALOGUE, type Entry, type Severity } from './catalogue.ts'
import { cleanLine, collapseWhitespace } from './clean.ts'

export type Group = {
  entry: Entry
  count: number
  /** 1-based line numbers of the first few matches (player-facing texts: 0, they come from the whole text). */
  lines: number[]
  /** Values of the named captures from the first match. */
  captures: Record<string, string>
  /** Config lines Wails printed right below the message (e.g. the missing permission lines). */
  details: string[]
}

export type Report = {
  groups: Group[]
  /** Lines carrying the [Wails] tag that no entry explains. Useful for maintainers and for tickets. */
  unrecognizedWails: string[]
  stats: { lines: number; recognizedLines: number; wailsLines: number }
}

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2, ok: 3 }
const MAX_LINES = 20_000
const MAX_LINE_LENGTH = 4_000

export function explainLog(raw: string): Report {
  const groups = new Map<string, Group>()
  const unrecognizedWails: string[] = []
  const lines = raw.split('\n').slice(0, MAX_LINES)
  let recognizedLines = 0
  let wailsLines = 0

  const record = (entry: Entry, lineNumber: number, match: RegExpExecArray) => {
    let group = groups.get(entry.id)
    if (!group) {
      const captures: Record<string, string> = {}
      for (const name of entry.captures ?? []) if (match.groups?.[name] !== undefined) captures[name] = match.groups[name]
      group = { entry, count: 0, lines: [], captures, details: [] }
      groups.set(entry.id, group)
    }
    group.count++
    if (group.lines.length < 5) group.lines.push(lineNumber)
  }

  const lineEntries = CATALOGUE.filter((entry) => entry.audience !== 'player')
  const leftover: string[] = []
  const CONTINUATION = /^\s*(?:add_[a-z_]+|setr?|sets)\s+\S/i
  let previous: Group | null = null
  lines.forEach((rawLine, index) => {
    const { text, hadWailsTag, panelCategory } = cleanLine(rawLine.slice(0, MAX_LINE_LENGTH))
    if (text === '') return
    if (hadWailsTag || panelCategory) wailsLines++
    // The entry whose match starts earliest in the line wins, because a message that quotes another
    // message ("Join refused while protection is paused: <gate text>") is the outer one. Ties go to
    // catalogue order, so a specific entry stands before a generic one that starts at the same place.
    let best: { entry: Entry; match: RegExpExecArray } | null = null
    for (const entry of lineEntries) {
      const match = entry.match.exec(text)
      if (match && (best === null || match.index < best.match.index)) best = { entry, match }
    }
    if (best) {
      record(best.entry, index + 1, best.match)
      previous = groups.get(best.entry.id) ?? null
      recognizedLines++
    } else if (previous && CONTINUATION.test(text)) {
      if (previous.details.length < 5) previous.details.push(text)
      recognizedLines++
    } else {
      previous = null
      leftover.push(rawLine.slice(0, MAX_LINE_LENGTH))
      if (hadWailsTag) unrecognizedWails.push(text.slice(0, 300))
    }
  })

  // Player-facing texts are shown over several lines in the game, so they are matched on the
  // whitespace-collapsed remainder (lines no console entry explained) and counted per occurrence.
  // A console line that merely quotes a player text, e.g. "connection rejected: <text>", is not counted twice.
  const collapsed = collapseWhitespace(leftover.join('\n'))
  for (const entry of CATALOGUE.filter((e) => e.audience === 'player')) {
    const pattern = new RegExp(entry.match.source, entry.match.flags.includes('g') ? entry.match.flags : `${entry.match.flags}g`)
    let match: RegExpExecArray | null
    while ((match = pattern.exec(collapsed))) {
      record(entry, 0, match)
      recognizedLines++
      if (match[0] === '') pattern.lastIndex++
    }
  }

  const ordered = [...groups.values()].sort(
    (a, b) => SEVERITY_ORDER[a.entry.severity] - SEVERITY_ORDER[b.entry.severity] || (a.lines[0] || 1e9) - (b.lines[0] || 1e9) || a.entry.id.localeCompare(b.entry.id),
  )
  return { groups: ordered, unrecognizedWails: [...new Set(unrecognizedWails)].slice(0, 50), stats: { lines: lines.length, recognizedLines, wailsLines } }
}
