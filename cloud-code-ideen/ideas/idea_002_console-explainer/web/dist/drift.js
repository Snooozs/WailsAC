import { CATALOGUE,                             } from './catalogue.js'

                                                

const escapeRegex = (text        ) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** printf specifiers in an anchor (%s, %d, %.1f) match any short text. */
function anchorPresent(anchor        , text        )          {
  if (!anchor.includes('%')) return text.includes(anchor)
  return new RegExp(escapeRegex(anchor).replace(/%(?:\\\.\d)?[sdf]/g, '.{1,40}?')).test(text)
}

/** Entries whose message no longer appears in the shipped source: the explanation may be stale. */
export function findDriftedEntries(sources         , catalogue          = CATALOGUE)          {
  return catalogue.filter((entry) => !anchorPresent(entry.anchor, sources[entry.source]))
}
