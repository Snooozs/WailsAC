// Builds one chronological investigation view for a player from data the Panel already has, in the
// shape the Panel API returns it (already redacted for the viewer by serializeBan/serializeLog).
// Pure functions, no I/O: the same module can run in a route handler or in the browser.

export type Identifier = { type: string; value: string; firstSeenAt: string; lastSeenAt: string; seenCount: number; isCurrent: boolean }
export type PlayerRecord = {
  id: string
  playerName: string
  playerLicense: string
  identifiers: Identifier[]
  firstJoin: string
  lastJoin: string
  playTimeMinutes: number
  isBanned: boolean
}
export type SessionRecord = { id: string; joinedAt: string; leftAt: string | null; durationSeconds: number | null; dropReason: string | null }
export type BanRecord = {
  id: string
  playerId: string
  reason: string | null
  detectionType: string
  evidenceUrl: string | null
  ruleVersion: string | null
  evidenceHash: string | null
  bannedAt: string
  expiresAt: string | null
  bannedBy: string
  revokedAt: string | null
  revokedBy: string | null
  identifiers: { type: string; value: string }[]
}
export type LogRecord = { id: string; severity: 'info' | 'warning' | 'detection' | 'critical' | string; category: string; message: string; playerName: string | null; createdAt: string }
export type AuditRecord = { id: string; action: string; actorName: string | null; statusCode: number | null; targetType: string | null; targetId: string | null; createdAt: string }

export type TimelineInput = {
  player: PlayerRecord
  sessions: SessionRecord[]
  bans: BanRecord[]
  /** Logs whose `playerName` equals the player's name. The link is a string, not a key. */
  logs: LogRecord[]
  /** How many OTHER players of this license have the same name (0 when unique). */
  namesakes?: number
  audit?: AuditRecord[]
  /** Entries of UNVERIFIED_DETECTIONS (detections that have not run on a live server yet). */
  unverifiedDetections?: readonly string[]
  /** True while the player is connected right now (the live roster says so). */
  liveNow?: boolean
  now: string
}

export type Caution = 'beta-detection' | 'no-evidence' | 'reason-hidden' | 'expired' | 'manual'

export type TimelineEvent = {
  id: string
  kind: 'ban' | 'unban' | 'ban-expired' | 'log' | 'identifier' | 'audit'
  at: string
  title: string
  detail?: string
  severity?: string
  sessionId: string | null
  /** Logs are matched by player name only. */
  attribution?: 'by-name' | 'by-name-ambiguous'
  banId?: string
  /** Set on ban events only. */
  context?: {
    minutesIntoSession: number | null
    precedingFindings: string[]
    newIdentifiersSinceBan: string[]
    cautions: Caution[]
    hasEvidence: boolean
  }
}

export type SessionSpan = {
  id: string
  joinedAt: string
  leftAt: string | null
  durationSeconds: number | null
  dropReason: string | null
  /** No end recorded and the player is not connected now: the record may never have been closed. */
  unclosed: boolean
  ongoing: boolean
  eventIds: string[]
}

export type Timeline = {
  summary: {
    sessions: number
    totalPlaySeconds: number
    firstSeen: string | null
    lastSeen: string | null
    bans: { total: number; active: number; revoked: number; expired: number }
    logsBySeverity: Record<string, number>
    identifiers: number
  }
  sessions: SessionSpan[]
  events: TimelineEvent[]
  /** Events that fall into no session. */
  outsideSessionIds: string[]
  warnings: string[]
}

const SESSION_TOLERANCE_MS = 2_000
const UNCLOSED_AFTER_MS = 12 * 3_600_000
const INITIAL_IDENTIFIER_WINDOW_MS = 60_000
const DEFAULT_LEAD_MS = 10 * 60_000

const ms = (value: string): number => Date.parse(value)
const valid = (value: string | null | undefined): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))

export function buildTimeline(input: TimelineInput, options: { leadMs?: number } = {}): Timeline {
  const warnings: string[] = []
  const now = ms(input.now)
  const unverified = new Set(input.unverifiedDetections ?? [])
  const leadMs = options.leadMs ?? DEFAULT_LEAD_MS
  const events: TimelineEvent[] = []

  // ---- sessions ------------------------------------------------------------------------------
  const sessions: SessionSpan[] = []
  for (const record of input.sessions) {
    if (!valid(record.joinedAt)) {
      warnings.push(`Session ${record.id} has an unreadable join time and was skipped.`)
      continue
    }
    const open = record.leftAt === null
    const end = open ? null : valid(record.leftAt) ? record.leftAt : null
    if (!open && end === null) warnings.push(`Session ${record.id} has an unreadable leave time.`)
    if (end !== null && ms(end) < ms(record.joinedAt)) warnings.push(`Session ${record.id} ends before it starts.`)
    const duration = record.durationSeconds ?? (end ? Math.max(0, Math.round((ms(end) - ms(record.joinedAt)) / 1000)) : null)
    sessions.push({
      id: record.id,
      joinedAt: record.joinedAt,
      leftAt: end,
      durationSeconds: duration,
      dropReason: record.dropReason,
      unclosed: open && input.liveNow !== true && now - ms(record.joinedAt) > UNCLOSED_AFTER_MS,
      ongoing: open && input.liveNow === true,
      eventIds: [],
    })
  }
  sessions.sort((a, b) => ms(b.joinedAt) - ms(a.joinedAt))
  for (let i = 0; i + 1 < sessions.length; i++) {
    const later = sessions[i]
    const earlier = sessions[i + 1]
    if (earlier.leftAt && ms(earlier.leftAt) > ms(later.joinedAt) + SESSION_TOLERANCE_MS) warnings.push(`Sessions ${earlier.id} and ${later.id} overlap.`)
  }

  const sessionAt = (at: number): SessionSpan | null => {
    for (const session of sessions) {
      const start = ms(session.joinedAt) - SESSION_TOLERANCE_MS
      const end = session.leftAt ? ms(session.leftAt) + SESSION_TOLERANCE_MS : session.ongoing || session.unclosed ? Infinity : ms(session.joinedAt) + SESSION_TOLERANCE_MS
      if (at >= start && at <= end) return session
    }
    return null
  }

  const push = (event: Omit<TimelineEvent, 'sessionId'>) => {
    if (!valid(event.at)) {
      warnings.push(`Event ${event.id} has an unreadable time and was skipped.`)
      return
    }
    const session = sessionAt(ms(event.at))
    const full: TimelineEvent = { ...event, sessionId: session?.id ?? null }
    events.push(full)
    session?.eventIds.push(full.id)
  }

  // ---- logs (attributed by name) ---------------------------------------------------------------
  const ambiguous = (input.namesakes ?? 0) > 0
  if (ambiguous) warnings.push(`${input.namesakes} other player(s) on this server share the name "${input.player.playerName}". Log lines are matched by name and may belong to them.`)
  const logEvents: { at: number; severity: string; text: string }[] = []
  for (const log of input.logs) {
    push({
      id: `log:${log.id}`,
      kind: 'log',
      at: log.createdAt,
      title: `${log.category}`,
      detail: log.message,
      severity: log.severity,
      attribution: ambiguous ? 'by-name-ambiguous' : 'by-name',
    })
    if (valid(log.createdAt)) logEvents.push({ at: ms(log.createdAt), severity: log.severity, text: `${log.category}: ${log.message}` })
  }

  // ---- identifiers --------------------------------------------------------------------------------
  const firstJoin = valid(input.player.firstJoin) ? ms(input.player.firstJoin) : null
  const initial = input.player.identifiers.filter((id) => valid(id.firstSeenAt) && firstJoin !== null && Math.abs(ms(id.firstSeenAt) - firstJoin) <= INITIAL_IDENTIFIER_WINDOW_MS)
  if (initial.length > 0) {
    push({ id: 'identifier:initial', kind: 'identifier', at: input.player.firstJoin, title: `First join: ${initial.length} identifier${initial.length === 1 ? '' : 's'} recorded`, detail: initial.map((id) => id.type).join(', ') })
  }
  for (const identifier of input.player.identifiers) {
    if (!valid(identifier.firstSeenAt) || initial.includes(identifier)) continue
    push({ id: `identifier:${identifier.type}:${identifier.value}`, kind: 'identifier', at: identifier.firstSeenAt, title: `New ${identifier.type} identifier`, detail: identifier.value })
  }

  // ---- bans ---------------------------------------------------------------------------------------
  const banCounts = { total: 0, active: 0, revoked: 0, expired: 0 }
  for (const ban of input.bans) {
    banCounts.total++
    const revoked = ban.revokedAt !== null
    const expired = !revoked && ban.expiresAt !== null && valid(ban.expiresAt) && ms(ban.expiresAt) <= now
    if (revoked) banCounts.revoked++
    else if (expired) banCounts.expired++
    else banCounts.active++

    const bannedAt = ms(ban.bannedAt)
    const session = valid(ban.bannedAt) ? sessionAt(bannedAt) : null
    const known = new Set(ban.identifiers.map((id) => `${id.type}\u0000${id.value}`))
    const newIdentifiers = input.player.identifiers
      .filter((id) => valid(id.firstSeenAt) && valid(ban.bannedAt) && ms(id.firstSeenAt) > bannedAt && !known.has(`${id.type}\u0000${id.value}`))
      .map((id) => `${id.type}: ${id.value}`)
    const preceding = logEvents
      .filter((log) => log.at <= bannedAt && bannedAt - log.at <= leadMs && (log.severity === 'detection' || log.severity === 'critical'))
      .sort((a, b) => b.at - a.at)
      .slice(0, 5)
      .map((log) => log.text)
    const manual = ban.detectionType === 'Manuell'
    const hasEvidence = ban.evidenceUrl !== null && !revoked
    const cautions: Caution[] = []
    if (unverified.has(ban.detectionType)) cautions.push('beta-detection')
    if (manual) cautions.push('manual')
    if (!manual && !hasEvidence && !revoked) cautions.push('no-evidence')
    if (ban.reason === null) cautions.push('reason-hidden')
    if (expired) cautions.push('expired')

    push({
      id: `ban:${ban.id}`,
      kind: 'ban',
      at: ban.bannedAt,
      title: `Banned: ${ban.detectionType}`,
      detail: ban.reason ?? undefined,
      banId: ban.id,
      context: {
        minutesIntoSession: session && valid(ban.bannedAt) ? Math.max(0, Math.round((bannedAt - ms(session.joinedAt)) / 60_000)) : null,
        precedingFindings: preceding,
        newIdentifiersSinceBan: newIdentifiers,
        cautions,
        hasEvidence,
      },
    })
    if (revoked && valid(ban.revokedAt)) push({ id: `unban:${ban.id}`, kind: 'unban', at: ban.revokedAt, title: `Unbanned by ${ban.revokedBy ?? 'unknown'}`, detail: `Ban ${ban.detectionType} from ${ban.bannedAt.slice(0, 10)}`, banId: ban.id })
    else if (expired && ban.expiresAt) push({ id: `expired:${ban.id}`, kind: 'ban-expired', at: ban.expiresAt, title: 'Ban expired', detail: ban.detectionType, banId: ban.id })
  }

  // ---- panel actions on this player's bans (staff data, only when the caller supplies it) -------------
  const banIds = new Set(input.bans.map((b) => b.id))
  for (const row of input.audit ?? []) {
    if (!row.targetId || !banIds.has(row.targetId)) continue
    push({ id: `audit:${row.id}`, kind: 'audit', at: row.createdAt, title: `Panel: ${row.action}`, detail: `${row.actorName ?? 'unknown'} · HTTP ${row.statusCode ?? '?'}`, banId: row.targetId })
  }

  // ---- ordering and summary --------------------------------------------------------------------------
  events.sort((a, b) => ms(b.at) - ms(a.at) || a.id.localeCompare(b.id))
  const known = events.filter((e) => valid(e.at))
  const outsideSessionIds = events.filter((e) => e.sessionId === null && e.kind !== 'identifier').map((e) => e.id)
  const playSeconds = sessions.reduce((sum, s) => sum + (s.durationSeconds ?? 0), 0)
  if (sessions.length > 0 && Math.abs(playSeconds / 60 - input.player.playTimeMinutes) > Math.max(5, input.player.playTimeMinutes * 0.1)) {
    warnings.push(`Session total (${Math.round(playSeconds / 60)} min) differs from the stored play time (${input.player.playTimeMinutes} min).`)
  }
  const logsBySeverity: Record<string, number> = {}
  for (const log of input.logs) logsBySeverity[log.severity] = (logsBySeverity[log.severity] ?? 0) + 1
  return {
    summary: {
      sessions: sessions.length,
      totalPlaySeconds: playSeconds,
      firstSeen: valid(input.player.firstJoin) ? input.player.firstJoin : null,
      lastSeen: valid(input.player.lastJoin) ? input.player.lastJoin : null,
      bans: banCounts,
      logsBySeverity,
      identifiers: input.player.identifiers.length,
    },
    sessions,
    events: known,
    outsideSessionIds,
    warnings,
  }
}

/** Which kinds of data a viewer may receive. Mirrors the checks the existing routes apply one by one. */
export type Viewer = {
  permissions: string[]
  isLicenseOwner: boolean
  hasTemporaryAdminAccess: boolean
  isPlatformAdmin: boolean
}

export type Scope = { player: boolean; sessions: boolean; bans: boolean; logs: boolean; banReasons: boolean; logDetails: boolean; audit: boolean }

export function timelineScope(viewer: Viewer): Scope {
  const has = (permission: string) => viewer.permissions.includes(permission) || viewer.permissions.includes('ALL')
  const tier = viewer.isLicenseOwner || viewer.hasTemporaryAdminAccess || has('MANAGE_ADMINS')
  return {
    player: has('PLAYERS_LOOKUP'),
    sessions: has('PLAYERS_LOOKUP'),
    bans: has('MANAGE_BANS'),
    logs: has('VIEW_LOGS'),
    banReasons: has('MANAGE_BANS') && tier,
    logDetails: has('VIEW_LOGS') && tier,
    audit: viewer.isPlatformAdmin && has('PLAYERS_LOOKUP'),
  }
}
