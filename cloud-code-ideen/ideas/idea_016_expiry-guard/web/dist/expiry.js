// What a license's end date means for its owner, in one place. The Panel today shows "Expires <relative date>" and nothing
// else: no warning before the end, no "expired" state after it, no time zone. The rules here follow what the ingress does:
// a license is expired when its end is strictly in the past (ingress-api/src/lib/license-check.ts), so it still counts at
// the exact millisecond of its end. test/consistency.test.mjs runs the real ingress function at that boundary.

export const DAY_MS = 86_400_000
export const HOUR_MS = 3_600_000
/** Days before the end at which a notice is due, nearest last. 0 stands for "expired". */
export const STAGE_DAYS = [14, 7, 3, 1]         
                                      
                                                                                               

                              
            
                    
                     
                                                                                          
                          
                    
 

                              
              
                     
                                                                                                          
                       
                  
                
 

/** An ISO-8601 instant with an explicit zone (`Z` or an offset), or null. `Date.parse` alone accepts far looser text. */
export function parseInstant(value                           )                {
  if (typeof value !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(value)
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m
  const probe = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)))
  if (probe.getUTCFullYear() !== Number(y) || probe.getUTCMonth() !== Number(mo) - 1 || probe.getUTCDate() !== Number(d) || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return null
  const t = Date.parse(value)
  return Number.isFinite(t) ? t : null
}

/** Expired exactly when the end is strictly before `now`, like the ingress. */
export function isExpired(expiresAt               , now      )          {
  const end = parseInstant(expiresAt)
  return end !== null && end < now.getTime()
}

export function stageOf(msLeft        )               {
  if (msLeft < 0) return 0
  for (const days of [1, 3, 7, 14]         ) if (msLeft <= days * DAY_MS) return days
  return null
}

const LEVEL_OF_STAGE                       = { 14: 'notice', 7: 'warning', 3: 'urgent', 1: 'urgent', 0: 'expired' }

/** "12 days", "5 hours", "less than an hour". Whole days from 48 hours on, whole hours below. */
export function describeSpan(ms        )         {
  const abs = Math.abs(ms)
  if (abs >= 2 * DAY_MS) return `${Math.floor(abs / DAY_MS)} days`
  if (abs >= 2 * HOUR_MS) return `${Math.floor(abs / HOUR_MS)} hours`
  if (abs >= HOUR_MS) return '1 hour'
  return 'less than an hour'
}

export function expiryState(expiresAt               , now      )              {
  if (expiresAt === null) return { level: 'lifetime', stage: null, msLeft: null, headline: 'Never expires', detail: 'This license has no end date.' }
  const end = parseInstant(expiresAt)
  if (end === null) return { level: 'unknown', stage: null, msLeft: null, headline: 'End date unreadable', detail: 'The end date of this license could not be read.' }
  const msLeft = end - now.getTime()
  const stage = stageOf(msLeft)
  if (stage === null) return { level: 'ok', stage, msLeft, headline: `Expires in ${describeSpan(msLeft)}`, detail: '' }
  if (stage === 0) {
    const span = describeSpan(msLeft)
    return { level: 'expired', stage, msLeft, headline: span === 'less than an hour' ? 'Expired just now' : `Expired ${span} ago`, detail: 'Protection for this server has stopped. Open a ticket in our Discord to bring it back.' }
  }
  const when = msLeft === 0 ? 'now' : `in ${describeSpan(msLeft)}`
  return { level: LEVEL_OF_STAGE[stage], stage, msLeft, headline: `Expires ${when}`, detail: 'When the license ends, Wails stops protecting this server and connected players are disconnected.' }
}

/** "Oct 31, 2026, 22:59 UTC" for a named zone. */
export function formatInstant(iso        , timeZone        )         {
  const t = parseInstant(iso)
  if (t === null) return iso
  return new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(new Date(t))
}

/** The end in UTC and, when the zone differs, in the viewer's zone. */
export function formatEnd(iso        , viewerZone        )         {
  const utc = formatInstant(iso, 'UTC')
  if (viewerZone === 'UTC') return utc
  const local = formatInstant(iso, viewerZone)
  return local === utc ? utc : `${utc} (${local})`
}

const BIDI_AND_CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

/** A server name is free text (it follows `sv_hostname`). As plain text for a page or a message: no control or
 * direction-override characters (an override would reverse the text after it), one line, at most 64 characters, cut
 * between code points. */
export function plainServerName(name        , fallback = 'Unnamed server')         {
  const cleaned = name.replace(BIDI_AND_CONTROL, ' ').replace(/\s+/g, ' ').trim()
  const points = Array.from(cleaned)
  const text = points.length > 64 ? `${points.slice(0, 63).join('')}…` : cleaned
  return text || fallback
}

                                                                                                                                         

/** Licenses that end within `days` days or ended within the last `days`, nearest end first. Lifetime, banned and unreadable are left out. */
export function endingAround(licenses               , now      , days        )             {
  const rows             = []
  for (const license of licenses) {
    if (license.isBanned) continue
    const end = parseInstant(license.expiresAt)
    if (end === null) continue
    const msLeft = end - now.getTime()
    if (msLeft > days * DAY_MS || msLeft < -days * DAY_MS) continue
    rows.push({ id: license.id, serverName: license.serverName, licenseType: license.licenseType, expiresAt: license.expiresAt , stage: stageOf(msLeft), msLeft })
  }
  return rows.sort((a, b) => a.msLeft - b.msLeft || (a.id < b.id ? -1 : 1))
}

                         
                   
                    
              
              
                
                                                                                   
                
 

const BANNER_RANK                        = { 0: 4, 1: 3, 3: 3, 7: 2, 14: 1 }

/** The one license the owner should hear about first: a recently expired one, then the nearest end. Never lifetime,
 * banned, unreadable, or expired longer than `expiredWindowDays` ago (that license is a settled matter, not news). */
export function bannerFor(licenses               , now      , expiredWindowDays = 7)                {
  const due                                                           = []
  for (const license of licenses) {
    if (license.isBanned) continue
    const end = parseInstant(license.expiresAt)
    if (end === null) continue
    const msLeft = end - now.getTime()
    const stage = stageOf(msLeft)
    if (stage === null) continue
    if (stage === 0 && -msLeft > expiredWindowDays * DAY_MS) continue
    due.push({ license, stage, msLeft })
  }
  if (due.length === 0) return null
  due.sort((a, b) => BANNER_RANK[b.stage] - BANNER_RANK[a.stage] || Math.abs(a.msLeft) - Math.abs(b.msLeft) || (a.license.id < b.license.id ? -1 : 1))
  const top = due[0]
  return { licenseId: top.license.id, serverName: top.license.serverName, level: LEVEL_OF_STAGE[top.stage], stage: top.stage, msLeft: top.msLeft, others: due.length - 1 }
}
