// CSV (RFC 4180) and JSON Lines writers for exports that people open in a spreadsheet.
// The text in an export is data from outside the Panel (player names are chosen by the player), so every
// string cell is made safe against spreadsheet formulas before it is written.

                                                               

/** Characters that make a spreadsheet read a cell as a formula, a DDE call or a command (OWASP "CSV injection"). */
const FORMULA_START = /^[\t\r\n\u00a0 ]*[=+\-@]/
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

/** A string cell that a spreadsheet could execute gets a leading apostrophe; numbers and booleans are never touched. */
export function guardFormula(text        )         {
  return FORMULA_START.test(text) || text.startsWith('\t') || text.startsWith('\r') ? `'${text}` : text
}

export function cellText(value      )         {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return guardFormula(value.replace(CONTROL, ''))
}

export function quoteCell(text        )         {
  return /[",\r\n]/.test(text) || text.startsWith(' ') || text.endsWith(' ') ? `"${text.replace(/"/g, '""')}"` : text
}

                                          

export const csvHeader = (columns                   , options             = {})         =>
  `${options.bom ? '\ufeff' : ''}${columns.map((c) => quoteCell(cellText(c))).join(',')}\r\n`

export const csvRows = (columns                   , rows                                     )         =>
  rows.map((row) => `${columns.map((c) => quoteCell(cellText(row[c]))).join(',')}\r\n`).join('')

/** CRLF line ends, header first. An optional UTF-8 byte order mark makes Excel read the file as UTF-8. */
export const toCsv = (columns                   , rows                                     , options             = {})         =>
  csvHeader(columns, options) + csvRows(columns, rows)

/** One JSON object per line; values keep their type (the formula guard is a spreadsheet concern and does not apply). */
export function toJsonLines(columns                   , rows                                     )         {
  return rows.map((row) => `${JSON.stringify(Object.fromEntries(columns.map((c) => [c, row[c] ?? null])))}\n`).join('')
}

/** A file name taken from user-controlled text (the server name) must not carry path or header characters. */
export function safeFileName(parts                   , extension        )         {
  const clean = parts
    .map((p) => p.normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40))
    .filter(Boolean)
    .join('_')
  return `${clean || 'export'}.${extension.replace(/[^a-z0-9]/gi, '')}`
}
