// The privacy policy as a list of claims with stable ids ("3.4" is the fourth sentence of section 3) and a fingerprint of
// each one's exact text, so that an edit to a sentence is noticed as an edit.
import { createHash } from 'node:crypto'

export interface Item { id: string; section: number; index: number; text: string; fp: string }
export interface Section { title: string; items: string[] }

/** The same fingerprint whatever the whitespace around the text is. */
export const fingerprint = (text: string): string => createHash('sha256').update(text.trim().replace(/\s+/g, ' ')).digest('hex').slice(0, 12)

export function itemsOf(sections: Section[]): Item[] {
  const out: Item[] = []
  sections.forEach((section, s) => {
    const number = /^(\d+)\./.exec(section.title)?.[1]
    const sectionNumber = number ? Number(number) : s + 1
    section.items.forEach((text, i) => out.push({ id: `${sectionNumber}.${i + 1}`, section: sectionNumber, index: i + 1, text, fp: fingerprint(text) }))
  })
  return out
}

/** The text of one item ("3.4"), or of a whole section ("7."), or of several. */
export function textOf(items: Item[], ...selectors: string[]): string {
  return items.filter((item) => selectors.some((sel) => (sel.endsWith('.') ? item.id.startsWith(sel) : item.id === sel))).map((item) => item.text).join('\n')
}
