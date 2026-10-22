// The Prisma `where` objects of the export, built as data so they can be tested against an independent evaluator
// and read by the index analysis. A ban is "active" exactly as `GET /licenses/:id/bans` defines it.
import { afterCursor } from './export.js'
                                                        

export const BAN_ORDER = [{ bannedAt: 'desc' }, { id: 'desc' }]         
export const LOG_ORDER = [{ createdAt: 'desc' }, { id: 'desc' }]         

const range = (field        , request                                    )                          =>
  request.from || request.to ? { [field]: { ...(request.from ? { gte: request.from } : {}), ...(request.to ? { lte: request.to } : {}) } } : {}

export function banWhere(licenseId        , request               , now      , cursor                = null)                          {
  const and                                 = []
  if (request.state === 'active') and.push({ revokedAt: null }, { OR: [{ expiresAt: null }, { expiresAt: { gt: now.toISOString() } }] })
  if (request.state === 'revoked') and.push({ revokedAt: { not: null } })
  if (request.state === 'expired') and.push({ revokedAt: null }, { expiresAt: { lte: now.toISOString() } })
  if (cursor) and.push(afterCursor('bannedAt', cursor))
  return { licenseId, ...range('bannedAt', request), ...(and.length ? { AND: and } : {}) }
}

export function logWhere(licenseId        , request               , cursor                = null)                          {
  return {
    licenseId,
    ...(request.severities.length ? { severity: { in: request.severities } } : {}),
    ...range('createdAt', request),
    ...(cursor ? { AND: [afterCursor('createdAt', cursor)] } : {}),
  }
}
