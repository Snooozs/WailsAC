// The Prisma `where` objects of the export, built as data so they can be tested against an independent evaluator
// and read by the index analysis. A ban is "active" exactly as `GET /licenses/:id/bans` defines it.
import { afterCursor } from './export.ts'
import type { Cursor, ExportRequest } from './export.ts'

export const BAN_ORDER = [{ bannedAt: 'desc' }, { id: 'desc' }] as const
export const LOG_ORDER = [{ createdAt: 'desc' }, { id: 'desc' }] as const

const range = (field: string, request: Pick<ExportRequest, 'from' | 'to'>): Record<string, unknown> =>
  request.from || request.to ? { [field]: { ...(request.from ? { gte: request.from } : {}), ...(request.to ? { lte: request.to } : {}) } } : {}

export function banWhere(licenseId: string, request: ExportRequest, now: Date, cursor: Cursor | null = null): Record<string, unknown> {
  const and: Array<Record<string, unknown>> = []
  if (request.state === 'active') and.push({ revokedAt: null }, { OR: [{ expiresAt: null }, { expiresAt: { gt: now.toISOString() } }] })
  if (request.state === 'revoked') and.push({ revokedAt: { not: null } })
  if (request.state === 'expired') and.push({ revokedAt: null }, { expiresAt: { lte: now.toISOString() } })
  if (cursor) and.push(afterCursor('bannedAt', cursor))
  return { licenseId, ...range('bannedAt', request), ...(and.length ? { AND: and } : {}) }
}

export function logWhere(licenseId: string, request: ExportRequest, cursor: Cursor | null = null): Record<string, unknown> {
  return {
    licenseId,
    ...(request.severities.length ? { severity: { in: request.severities } } : {}),
    ...range('createdAt', request),
    ...(cursor ? { AND: [afterCursor('createdAt', cursor)] } : {}),
  }
}
