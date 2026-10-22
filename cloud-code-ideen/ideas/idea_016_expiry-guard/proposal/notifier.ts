// PROPOSED, NOT APPLIED. The job the Discord bot would run every few minutes: ask the Panel which licenses are due, work out
// which messages are new, send them, remember what was sent. All I/O is passed in (fetch, store, send, clock), so the
// behaviour on failures can be run here against fakes. The bot is CommonJS (`module.exports`): this file is erasable
// TypeScript with ESM imports and needs a mechanical port, not a redesign.
import { DIGEST_MAX_LINES, planNotices, renderDigest } from '../src/notices.ts'
import type { Notice, RenderedNotice } from '../src/notices.ts'
import type { LicenseLike } from '../src/expiry.ts'

export interface Target extends LicenseLike {
  discordId: string | null
}

export interface Store {
  has(key: string): boolean
  /** Must be durable when it resolves. Called after the message was handed to Discord. */
  record(keys: string[], outcome: 'sent' | 'undeliverable'): Promise<void> | void
}

export type SendResult = 'sent' | 'undeliverable'
/** A send that fails throws. `transient` means "stop for now, try again next run" (a rate limit); anything else is skipped. */
export type Send = (discordId: string, message: RenderedNotice) => Promise<SendResult>

export interface RunOptions {
  /** Hard cap on messages per run: the rest waits for the next run. */
  maxMessages?: number
  discordUrl?: string
  viewerZone?: string
}

export interface RunReport {
  fetched: number
  sent: number
  undeliverable: number
  /** Due, but the owner has no Discord account linked: the panel is the only way to reach them. */
  unreachable: number
  failed: number
  /** Still due after the cap or after a transient stop. */
  deferred: number
  stoppedBy: 'rate_limit' | 'fetch_failed' | null
}

export const isTransient = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { transient?: unknown }).transient === true

export async function runExpiryNotifications(deps: { now: Date; fetchTargets: () => Promise<Target[]>; store: Store; send: Send }, options: RunOptions = {}): Promise<RunReport> {
  const report: RunReport = { fetched: 0, sent: 0, undeliverable: 0, unreachable: 0, failed: 0, deferred: 0, stoppedBy: null }
  let targets: Target[]
  try {
    targets = await deps.fetchTargets()
  } catch {
    report.stoppedBy = 'fetch_failed'
    return report
  }
  report.fetched = targets.length
  const owners = new Map<string, string | null>(targets.map((t) => [t.id, t.discordId]))
  const due = planNotices(targets, deps.now, deps.store)

  // one message per owner and run, most urgent license first (planNotices already sorted); an owner with more licenses
  // than one message can name gets several, so that nothing is recorded as told without being named
  const byOwner = new Map<string, Notice[]>()
  for (const notice of due) {
    const discordId = owners.get(notice.licenseId) ?? null
    if (discordId === null) { report.unreachable++; continue }
    byOwner.set(discordId, [...(byOwner.get(discordId) ?? []), notice])
  }
  const queue: { discordId: string; group: Notice[] }[] = []
  for (const [discordId, notices] of byOwner) for (let i = 0; i < notices.length; i += DIGEST_MAX_LINES) queue.push({ discordId, group: notices.slice(i, i + DIGEST_MAX_LINES) })

  const cap = options.maxMessages ?? 25
  let messages = 0
  for (const { discordId, group } of queue) {
    if (report.stoppedBy !== null || messages >= cap) { report.deferred += group.length; continue }
    try {
      const result = await deps.send(discordId, renderDigest(group, { discordUrl: options.discordUrl, viewerZone: options.viewerZone }))
      messages++
      // At-least-once: the message is out before the record is written. A crash in between repeats this one message on
      // the next run, which is better than a warning that never arrives.
      await deps.store.record(group.map((n) => n.key), result)
      if (result === 'sent') report.sent += group.length
      else report.undeliverable += group.length
    } catch (error) {
      if (isTransient(error)) { report.stoppedBy = 'rate_limit'; report.deferred += group.length } else report.failed += group.length
    }
  }
  return report
}
