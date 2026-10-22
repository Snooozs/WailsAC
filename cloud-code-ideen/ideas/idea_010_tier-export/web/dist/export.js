// Tier-aware export of bans and logs. Everything here is pure: the caller supplies the viewer's tier and a page
// reader, so the same code runs in the proposed route, in the browser demo and in the tests.
//
// The rows are built from the output of the Panel's own serializers (`serializeBan`, `serializeLog`), never from
// database rows. What a viewer may not see in the Bans or Logs page therefore cannot reach a file either.
import { csvHeader, csvRows, safeFileName, toJsonLines } from './csv.js'
                                    

                                     
                                    
                                           

/** The shapes `serializeBan` and `serializeLog` return (copied as types; the tests feed the real serializers' output). */
                         
            
                    
                       
                       
                             
                            
                  
                          
                  
                          
                          
                                                     
 
                                                                                                                                         

                                                                        

export const BAN_COLUMNS                    = [
  { key: 'id', label: 'Ban id' },
  { key: 'playerName', label: 'Player' },
  { key: 'state', label: 'State' },
  { key: 'detectionType', label: 'Detection' },
  { key: 'reason', label: 'Reason', adminOnly: true },
  { key: 'bannedAt', label: 'Banned at' },
  { key: 'expiresAt', label: 'Expires at' },
  { key: 'bannedBy', label: 'Banned by' },
  { key: 'revokedAt', label: 'Revoked at' },
  { key: 'revokedBy', label: 'Revoked by' },
  { key: 'identifiers', label: 'Identifiers' },
  { key: 'ruleVersion', label: 'Rule version' },
  { key: 'hasEvidence', label: 'Has evidence' },
]
export const LOG_COLUMNS                    = [
  { key: 'id', label: 'Log id' },
  { key: 'createdAt', label: 'Time' },
  { key: 'severity', label: 'Severity' },
  { key: 'category', label: 'Category' },
  { key: 'message', label: 'Message' },
  { key: 'playerName', label: 'Player' },
]
export const COLUMNS                                     = { bans: BAN_COLUMNS, logs: LOG_COLUMNS }

/** Identifier types that locate a person's connection or machine. Left out unless an admin asks for them. */
export const NETWORK_IDENTIFIER_TYPES                      = new Set(['IP', 'HWID'])

export const BAN_STATES = ['all', 'active', 'revoked', 'expired']         
                                                  
export const LOG_SEVERITIES = ['info', 'warning', 'detection', 'critical']         

export const PAGE_SIZE = 500
export const MAX_ROWS = 100_000
export const MAX_RANGE_DAYS = 366

                             
                  
                
                   
                     
                   
                 
                      
                                    
              
 

                                                           

const isRecord = (v         )                               => typeof v === 'object' && v !== null && !Array.isArray(v)
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/

function parseDate(value         , field        )                                          {
  if (value === undefined || value === null || value === '') return { value: null }
  if (typeof value !== 'string' || !ISO.test(value) || Number.isNaN(Date.parse(value))) return { error: 'invalid_date', field }
  // V8 reads 2026-02-30 as March 2nd; a day that does not exist is a typo, not a date
  const [y, m, d] = value.slice(0, 10).split('-').map(Number)
  if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return { error: 'invalid_date', field }
  return { value: new Date(value).toISOString() }
}

/** Strict: unknown fields, unknown columns and columns above the viewer's tier are errors, not silently dropped. */
export function parseExportRequest(input         , viewer        )                                                                        {
  const fail = (error        , field        ) => ({ ok: false         , error, field })
  if (!isRecord(input)) return fail('invalid_body', 'body')
  const known = new Set(['dataset', 'format', 'columns', 'from', 'to', 'state', 'severities', 'includeNetworkIdentifiers', 'bom'])
  for (const key of Object.keys(input)) if (!known.has(key)) return fail('unknown_field', key)
  if (input.dataset !== 'bans' && input.dataset !== 'logs') return fail('invalid_dataset', 'dataset')
  const dataset          = input.dataset
  const format = input.format ?? 'csv'
  if (format !== 'csv' && format !== 'jsonl') return fail('invalid_format', 'format')

  const defs = COLUMNS[dataset]
  let columns          
  if (input.columns === undefined) columns = defs.filter((c) => !c.adminOnly || viewer.adminTier).map((c) => c.key)
  else {
    if (!Array.isArray(input.columns) || input.columns.length === 0 || input.columns.length > defs.length || !input.columns.every((c) => typeof c === 'string')) return fail('invalid_columns', 'columns')
    const wanted = input.columns            
    if (new Set(wanted).size !== wanted.length) return fail('duplicate_column', 'columns')
    for (const key of wanted) {
      const def = defs.find((c) => c.key === key)
      if (!def) return fail('unknown_column', key)
      if (def.adminOnly && !viewer.adminTier) return fail('column_not_allowed', key)
    }
    columns = wanted
  }

  const from = parseDate(input.from, 'from')
  if ('error' in from) return { ok: false, ...from }
  const to = parseDate(input.to, 'to')
  if ('error' in to) return { ok: false, ...to }
  if (from.value && to.value) {
    const span = Date.parse(to.value) - Date.parse(from.value)
    if (span < 0) return fail('range_reversed', 'to')
    if (span > MAX_RANGE_DAYS * 86_400_000) return fail('range_too_long', 'to')
  }

  const state = input.state ?? 'all'
  if (dataset === 'bans' && !(BAN_STATES                      ).includes(state)) return fail('invalid_state', 'state')
  if (dataset === 'logs' && input.state !== undefined) return fail('unknown_field', 'state')

  let severities           = []
  if (input.severities !== undefined) {
    if (dataset !== 'logs') return fail('unknown_field', 'severities')
    if (!Array.isArray(input.severities) || !input.severities.every((s) => typeof s === 'string' && (LOG_SEVERITIES                     ).includes(s))) return fail('invalid_severities', 'severities')
    severities = [...new Set(input.severities            )]
  }

  const network = input.includeNetworkIdentifiers ?? false
  if (typeof network !== 'boolean') return fail('invalid_flag', 'includeNetworkIdentifiers')
  if (network && (dataset !== 'bans' || !viewer.adminTier)) return fail(dataset === 'bans' ? 'network_identifiers_need_admin' : 'unknown_field', 'includeNetworkIdentifiers')
  const bom = input.bom ?? false
  if (typeof bom !== 'boolean') return fail('invalid_flag', 'bom')

  return { ok: true, request: { dataset, format, columns, from: from.value, to: to.value, state: dataset === 'bans' ? (state            ) : 'all', severities, includeNetworkIdentifiers: network, bom } }
}

export function banState(ban                                            , now      )                                   {
  if (ban.revokedAt) return 'revoked'
  if (ban.expiresAt && Date.parse(ban.expiresAt) <= now.getTime()) return 'expired'
  return 'active'
}

export function flattenBan(ban           , request                                                  , now      )                       {
  const identifiers = ban.identifiers
    .filter((i) => request.includeNetworkIdentifiers || !NETWORK_IDENTIFIER_TYPES.has(i.type))
    .map((i) => (i.value.toLowerCase().startsWith(`${i.type.toLowerCase()}:`) ? i.value : `${i.type.toLowerCase()}:${i.value}`))
    .join(' ')
  return {
    id: ban.id,
    playerName: ban.playerName,
    state: banState(ban, now),
    detectionType: ban.detectionType,
    reason: ban.reason,
    bannedAt: ban.bannedAt,
    expiresAt: ban.expiresAt,
    bannedBy: ban.bannedBy,
    revokedAt: ban.revokedAt,
    revokedBy: ban.revokedBy,
    identifiers,
    ruleVersion: ban.ruleVersion,
    hasEvidence: ban.evidenceHash !== null,
  }
}

export const flattenLog = (log           )                       => ({
  id: log.id, createdAt: log.createdAt, severity: log.severity, category: log.category, message: log.message, playerName: log.playerName,
})

// ---------------------------------------------------------------- reading in pages

/** Keyset position: rows are read newest first, ties on the timestamp are ordered by id, both descending. */
                                               
                                                                                 

/** The `where` that returns the rows strictly after a cursor in (time desc, id desc) order. */
export const afterCursor = (timeField        , cursor        )                          => ({
  OR: [{ [timeField]: { lt: cursor.at } }, { [timeField]: cursor.at, id: { lt: cursor.id } }],
})

/**
 * Walks a result set page by page. The reader must return at most `take` rows strictly after the cursor in
 * (time desc, id desc) order. Stops at the end, at `maxRows`, or when the signal aborts (a closed connection).
 */
export async function* pages                          (
  read               ,
  at                    ,
  options                                                                         = {},
)                      {
  const pageSize = options.pageSize ?? PAGE_SIZE
  const maxRows = options.maxRows ?? MAX_ROWS
  let cursor                = null
  let sent = 0
  while (sent < maxRows) {
    if (options.signal?.aborted) return
    const take = Math.min(pageSize, maxRows - sent)
    const rows = await read(cursor, take)
    if (rows.length === 0) return
    sent += rows.length
    yield rows
    const last = rows[rows.length - 1]
    cursor = { at: at(last), id: last.id }
    if (rows.length < take) return
  }
}

// ---------------------------------------------------------------- the file

                                                                                                                                         

/** The file as a sequence of text chunks: the header first, then one chunk per page. */
export async function* exportChunks(input                                                 )                         {
  const { request, now } = input
  const csv = request.format === 'csv'
  if (csv) yield csvHeader(request.columns.map((k) => COLUMNS[request.dataset].find((c) => c.key === k) .label), { bom: request.bom })
  const labels = new Map(COLUMNS[request.dataset].map((c) => [c.key, c.label]))
  const read = input.read                                     
  const at = (row                       ) => (request.dataset === 'bans' ? row.bannedAt : row.createdAt)
  for await (const rows of pages(read, at, { signal: input.signal, pageSize: input.pageSize })) {
    const flat = rows.map((row) => (request.dataset === 'bans' ? flattenBan(row, request, now) : flattenLog(row)))
    if (csv) {
      const byLabel = flat.map((r) => Object.fromEntries(request.columns.map((k) => [labels.get(k) , r[k]])))
      yield csvRows(request.columns.map((k) => labels.get(k) ), byLabel)
    } else yield toJsonLines(request.columns, flat)
  }
}

export function exportFileName(serverName        , request               , now      )         {
  const range = [request.from, request.to].filter(Boolean).map((d) => (d          ).slice(0, 10)).join('_to_')
  return safeFileName(['wails', request.dataset, serverName, range || now.toISOString().slice(0, 10)], request.format === 'csv' ? 'csv' : 'jsonl')
}

export const contentType = (format        )         => (format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8')
