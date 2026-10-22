// Every rule of the export code is broken on purpose in a temporary copy of src/, and the other tests must fail against it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const srcDir = new URL('../src/', import.meta.url).pathname
// The browser test is left out: it writes web/dist and would race between parallel runs; it compares the page with the library, which these cover.
const testFiles = ['csv', 'export', 'index'].map((n) => new URL(`./${n}.test.mjs`, import.meta.url).pathname)

const MUTATIONS = [
  // csv.ts
  ['csv', 'an equals sign no longer starts a formula', 'const FORMULA_START = /^[\\t\\r\\n\\u00a0 ]*[=+\\-@]/', 'const FORMULA_START = /^[\\t\\r\\n\\u00a0 ]*[+\\-@]/'],
  ['csv', 'a plus sign no longer starts a formula', 'const FORMULA_START = /^[\\t\\r\\n\\u00a0 ]*[=+\\-@]/', 'const FORMULA_START = /^[\\t\\r\\n\\u00a0 ]*[=\\-@]/'],
  ['csv', 'a minus sign no longer starts a formula', 'const FORMULA_START = /^[\\t\\r\\n\\u00a0 ]*[=+\\-@]/', 'const FORMULA_START = /^[\\t\\r\\n\\u00a0 ]*[=+@]/'],
  ['csv', 'an at sign no longer starts a formula', 'const FORMULA_START = /^[\\t\\r\\n\\u00a0 ]*[=+\\-@]/', 'const FORMULA_START = /^[\\t\\r\\n\\u00a0 ]*[=+\\-]/'],
  ['csv', 'leading whitespace hides a formula', 'const FORMULA_START = /^[\\t\\r\\n\\u00a0 ]*[=+\\-@]/', 'const FORMULA_START = /^[=+\\-@]/'],
  ['csv', 'a leading tab or carriage return alone is not guarded', 'FORMULA_START.test(text) || text.startsWith(\'\\t\') || text.startsWith(\'\\r\')', 'FORMULA_START.test(text)'],
  ['csv', 'numbers are guarded as text', "if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''", "if (typeof value === 'number') return guardFormula(String(value))"],
  ['csv', 'not-a-number is written', "if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''", "if (typeof value === 'number') return String(value)"],
  ['csv', 'booleans are written as yes and no', "return value ? 'true' : 'false'", "return value ? 'yes' : 'no'"],
  ['csv', 'control characters stay in the cell', "return guardFormula(value.replace(CONTROL, ''))", 'return guardFormula(value)'],
  ['csv', 'a comma does not force quoting', "/[\",\\r\\n]/.test(text)", "/[\"\\r\\n]/.test(text)"],
  ['csv', 'a carriage return does not force quoting', "/[\",\\r\\n]/.test(text)", "/[\",\\n]/.test(text)"],
  ['csv', 'quotes are not doubled', "`\"${text.replace(/\"/g, '\"\"')}\"`", "`\"${text}\"`"],
  ['csv', 'leading and trailing spaces are not protected', "|| text.startsWith(' ') || text.endsWith(' ')", ''],
  ['csv', 'the header is not escaped', "`${options.bom ? '\\ufeff' : ''}${columns.map((c) => quoteCell(cellText(c))).join(',')}\\r\\n`", "`${options.bom ? '\\ufeff' : ''}${columns.join(',')}\\r\\n`"],
  ['csv', 'the byte order mark is always written', "`${options.bom ? '\\ufeff' : ''}${columns.map", "`${'\\ufeff'}${columns.map"],
  ['csv', 'rows end with a bare line feed', "join(',')}\\r\\n`).join('')", "join(',')}\\n`).join('')"],
  ['csv', 'missing values are left out of a JSON line', 'row[c] ?? null', 'row[c]'],
  ['csv', 'file names keep path characters', ".replace(/[^A-Za-z0-9._-]+/g, '-')", ".replace(/[^A-Za-z0-9._\\/\\r\\n-]+/g, '-')"],
  ['csv', 'file name parts are not shortened', '.slice(0, 40))', ')'],
  ['csv', 'file names keep leading dots', ".replace(/^[-.]+|[-.]+$/g, '')", ''],
  ['csv', 'an empty file name has no fallback', "`${clean || 'export'}.", '`${clean}.'],
  ['csv', 'the extension is not cleaned', ".replace(/[^a-z0-9]/gi, '')", ''],

  // export.ts
  ['export', 'a column above the viewer is allowed', "if (def.adminOnly && !viewer.adminTier) return fail('column_not_allowed', key)", ''],
  ['export', 'the default columns include the admin ones', "defs.filter((c) => !c.adminOnly || viewer.adminTier)", 'defs'],
  ['export', 'unknown fields are ignored', "for (const key of Object.keys(input)) if (!known.has(key)) return fail('unknown_field', key)", ''],
  ['export', 'duplicate columns are accepted', "if (new Set(wanted).size !== wanted.length) return fail('duplicate_column', 'columns')", ''],
  ['export', 'any string is a date', "!ISO.test(value) || ", ''],
  ['export', 'a day that does not exist is accepted', "if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return { error: 'invalid_date', field }", ''],
  ['export', 'a reversed range is accepted', "if (span < 0) return fail('range_reversed', 'to')", ''],
  ['export', 'a range over a year is accepted', "if (span > MAX_RANGE_DAYS * 86_400_000) return fail('range_too_long', 'to')", ''],
  ['export', 'a range of exactly 366 days is refused', "if (span > MAX_RANGE_DAYS * 86_400_000)", "if (span >= MAX_RANGE_DAYS * 86_400_000)"],
  ['export', 'any ban state is accepted', "dataset === 'bans' && !(BAN_STATES as readonly unknown[]).includes(state)", "false"],
  ['export', 'logs accept a ban state', "if (dataset === 'logs' && input.state !== undefined) return fail('unknown_field', 'state')", ''],
  ['export', 'any severity is accepted', "(LOG_SEVERITIES as readonly string[]).includes(s)", "true"],
  ['export', 'severities are not made unique', "severities = [...new Set(input.severities as string[])]", "severities = input.severities as string[]"],
  ['export', 'a member may ask for network identifiers', "if (network && (dataset !== 'bans' || !viewer.adminTier))", "if (network && (dataset !== 'bans'))"],
  ['export', 'a flag may be any value', "if (typeof network !== 'boolean') return fail('invalid_flag', 'includeNetworkIdentifiers')", ''],
  ['export', 'the byte order mark flag is not checked', "if (typeof bom !== 'boolean') return fail('invalid_flag', 'bom')", ''],
  ['export', 'an expiry exactly now is still active', "Date.parse(ban.expiresAt) <= now.getTime()", "Date.parse(ban.expiresAt) < now.getTime()"],
  ['export', 'expiry wins over revocation', "if (ban.revokedAt) return 'revoked'\n  if (ban.expiresAt && Date.parse(ban.expiresAt) <= now.getTime()) return 'expired'", "if (ban.expiresAt && Date.parse(ban.expiresAt) <= now.getTime()) return 'expired'\n  if (ban.revokedAt) return 'revoked'"],
  ['export', 'network identifiers are always exported', "request.includeNetworkIdentifiers || !NETWORK_IDENTIFIER_TYPES.has(i.type)", "true"],
  ['export', 'a hardware id is not a network identifier', "new Set(['IP', 'HWID'])", "new Set(['IP'])"],
  ['export', 'an IP address is not a network identifier', "new Set(['IP', 'HWID'])", "new Set(['HWID'])"],
  ['export', 'identifiers are written without their type', ".map((i) => (i.value.toLowerCase().startsWith(`${i.type.toLowerCase()}:`) ? i.value : `${i.type.toLowerCase()}:${i.value}`))", ".map((i) => i.value)"],
  ['export', 'evidence is reported by the hash being absent', "hasEvidence: ban.evidenceHash !== null", "hasEvidence: ban.evidenceHash === null"],
  ['export', 'the reason is exported as a flat column regardless of the serializer', "    reason: ban.reason,", "    reason: ban.reason ?? 'n/a',"],
  ['export', 'a short page is not the end', "if (rows.length < take) return", ''],
  ['export', 'the row cap is ignored', "const take = Math.min(pageSize, maxRows - sent)", "const take = pageSize"],
  ['export', 'a closed connection is not noticed', "if (options.signal?.aborted) return", ''],
  ['export', 'the cursor is the first row of a page', "const last = rows[rows.length - 1]", "const last = rows[0]"],
  ['export', 'the cursor drops the id', "cursor = { at: at(last), id: last.id }", "cursor = { at: at(last), id: '' }"],
  ['export', 'the page size setting is ignored', "const pageSize = options.pageSize ?? PAGE_SIZE", "const pageSize = PAGE_SIZE"],
  ['export', 'the header uses keys, not labels', "if (csv) yield csvHeader(request.columns.map((k) => COLUMNS[request.dataset].find((c) => c.key === k)!.label), { bom: request.bom })", "if (csv) yield csvHeader(request.columns, { bom: request.bom })"],
  ['export', 'the byte order mark is dropped', "{ bom: request.bom })", "{})"],
  ['export', 'the file name has no range', "const range = [request.from, request.to].filter(Boolean).map((d) => (d as string).slice(0, 10)).join('_to_')", "const range = ''"],
  ['export', 'the content type of a CSV is JSON', "format === 'csv' ? 'text/csv; charset=utf-8'", "format === 'csv' ? 'application/json; charset=utf-8'"],
  ['export', 'the cursor compares with less-or-equal', "[{ [timeField]: { lt: cursor.at } }, { [timeField]: cursor.at, id: { lt: cursor.id } }]", "[{ [timeField]: { lte: cursor.at } }, { [timeField]: cursor.at, id: { lt: cursor.id } }]"],
  ['export', 'the cursor tie-break compares with less-or-equal', "id: { lt: cursor.id } }]", "id: { lte: cursor.id } }]"],
  ['export', 'the cursor ignores ties', "{ [timeField]: cursor.at, id: { lt: cursor.id } }", "{ [timeField]: cursor.at, id: { gt: cursor.id } }"],

  // where.ts
  ['where', 'an active ban may be revoked', "and.push({ revokedAt: null }, { OR: [{ expiresAt: null }, { expiresAt: { gt: now.toISOString() } }] })", "and.push({ OR: [{ expiresAt: null }, { expiresAt: { gt: now.toISOString() } }] })"],
  ['where', 'an active ban may be expired', "{ OR: [{ expiresAt: null }, { expiresAt: { gt: now.toISOString() } }] }", "{ OR: [{ expiresAt: null }] }"],
  ['where', 'a ban that expires now is active', "{ expiresAt: { gt: now.toISOString() } }", "{ expiresAt: { gte: now.toISOString() } }"],
  ['where', 'revoked means not active', "and.push({ revokedAt: { not: null } })", "and.push({ revokedAt: null })"],
  ['where', 'an expired ban may be revoked', "and.push({ revokedAt: null }, { expiresAt: { lte: now.toISOString() } })", "and.push({ expiresAt: { lte: now.toISOString() } })"],
  ['where', 'an expired ban expires in the future', "{ expiresAt: { lte: now.toISOString() } }", "{ expiresAt: { gte: now.toISOString() } }"],
  ['where', 'the range start is ignored', "...(request.from ? { gte: request.from } : {})", ""],
  ['where', 'the range end is ignored', "...(request.to ? { lte: request.to } : {})", ""],
  ['where', 'the range end is exclusive', "{ lte: request.to }", "{ lt: request.to }"],
  ['where', 'the license filter is dropped from bans', "return { licenseId, ...range('bannedAt', request), ...(and.length ? { AND: and } : {}) }", "return { ...range('bannedAt', request), ...(and.length ? { AND: and } : {}) }"],
  ['where', 'the cursor is not applied to bans', "if (cursor) and.push(afterCursor('bannedAt', cursor))", ""],
  ['where', 'the severity filter is dropped', "...(request.severities.length ? { severity: { in: request.severities } } : {}),", ""],
  ['where', 'the license filter is dropped from logs', "  return {\n    licenseId,\n    ...(request.severities", "  return {\n    ...(request.severities"],
  ['where', 'the cursor is not applied to logs', "...(cursor ? { AND: [afterCursor('createdAt', cursor)] } : {}),", ""],
  ['where', 'the ban order has no tie-break', "export const BAN_ORDER = [{ bannedAt: 'desc' }, { id: 'desc' }] as const", "export const BAN_ORDER = [{ bannedAt: 'desc' }] as const"],
  ['where', 'the log order is ascending', "export const LOG_ORDER = [{ createdAt: 'desc' }, { id: 'desc' }] as const", "export const LOG_ORDER = [{ createdAt: 'asc' }, { id: 'desc' }] as const"],
]

function run(dir) {
  return new Promise((resolve) => {
    const env = { ...process.env, EXPORT_SRC: dir }
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--no-warnings', '--test', ...testFiles], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
}

test(`every one of ${MUTATIONS.length} deliberate breaks of the export code is caught by the other tests`, { timeout: 1_800_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'tier-export-mutation-'))
  try {
    const prepared = MUTATIONS.map(([file, name, find, replace], i) => {
      const text = readFileSync(join(srcDir, `${file}.ts`), 'utf8')
      const occurrences = text.split(find).length - 1
      assert.equal(occurrences, 1, `mutation "${name}": pattern must occur exactly once in ${file}.ts, found ${occurrences}`)
      const dir = join(root, `m${i}`)
      cpSync(srcDir, dir, { recursive: true })
      writeFileSync(join(dir, `${file}.ts`), text.replace(find, () => replace))
      return { name, dir }
    })
    const control = await run(srcDir.replace(/\/$/, ''))
    assert.equal(control.code, 0, `the unmutated source must pass before mutations mean anything:\n${control.out.slice(-1500)}`)
    const survivors = []
    for (let start = 0; start < prepared.length; start += 4) {
      const batch = prepared.slice(start, start + 4)
      const results = await Promise.all(batch.map(async ({ name, dir }) => ({ name, ...(await run(dir)) })))
      for (const r of results) if (r.code === 0) survivors.push(r.name)
    }
    assert.deepEqual(survivors, [], `mutations that no test noticed: ${survivors.join('; ')}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
