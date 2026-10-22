/** Turns a raw console / Panel log line into the text the resource actually wrote. */
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
const FIVEM_COLOR = /\^[0-9]/g
// txAdmin live console: "[ 12:34:56 ]" or "[12:34:56]"; Panel log export: "2026-10-22 04:03:34" / ISO.
const LEADING_TIME = /^\s*(?:\[\s*\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\s*\]|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)\s*/
const WAILS_TAG = /^\s*\[Wails\]\s*/
/** Panel console rows are rendered "[category] message". */
const PANEL_CATEGORY = /^\s*\[(Protection gate|Join refused|Bootstrap timeout|Readiness timeout|Weapon attribution|Wails Command)\]\s*/

export function cleanLine(raw: string): { text: string; hadWailsTag: boolean; panelCategory?: string } {
  let text = raw.replace(ANSI, '').replace(FIVEM_COLOR, '').replace(/\r/g, '')
  text = text.replace(LEADING_TIME, '')
  let hadWailsTag = false
  if (WAILS_TAG.test(text)) {
    hadWailsTag = true
    text = text.replace(WAILS_TAG, '')
  }
  let panelCategory: string | undefined
  const category = PANEL_CATEGORY.exec(text)
  if (category) {
    panelCategory = category[1]
    text = text.slice(category[0].length)
  }
  return { text: text.trim(), hadWailsTag, panelCategory }
}

/** Whole-input form used for player-facing kick texts, which FiveM shows across several lines. */
export function collapseWhitespace(raw: string): string {
  return raw.replace(ANSI, '').replace(FIVEM_COLOR, '').replace(/\s+/g, ' ').trim()
}
