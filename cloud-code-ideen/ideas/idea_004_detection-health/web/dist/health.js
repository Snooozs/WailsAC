// Per-detection ban statistics for owners and, aggregated, for platform staff.
// "Revoked" is not "wrong": owners also unban after appeals or after testing on their own account.
// The numbers are a reason to look at a detection, never a verdict, and small samples say so.

                      
                  
                       
                  
                          
                          
                                                                                                
                      
 

                                                                       

                         
                       
               
                
                 
                 
                                                      
                      
                         
                                    
                         
                                                                
                  
               
                                                                                             
                              
                                                            
                                                          
                      
                
 

                             
             
                     
                
                                
                                         
                                                       
                                  
 

export const QUICK_REVOKE_HOURS = 24
export const MIN_BANS_TO_JUDGE = 5
const REVIEW_THRESHOLD = 0.2
const DAY = 86_400_000
const HOUR = 3_600_000

/** Wilson score interval for a proportion (z = 1.96, 95 %). Sensible for small n, unlike value ± error. */
export function wilson(successes        , n        )                                               {
  if (n <= 0) return { value: 0, low: 0, high: 1 }
  const z = 1.959963984540054
  const p = successes / n
  const denominator = 1 + (z * z) / n
  const centre = p + (z * z) / (2 * n)
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))
  return { value: p, low: Math.max(0, (centre - margin) / denominator), high: Math.min(1, (centre + margin) / denominator) }
}

function median(values          )                {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const pct = (value        ) => `${Math.round(value * 100)} %`

function judge(row                                         )                                           {
  if (row.total < MIN_BANS_TO_JUDGE) {
    return { attention: 'insufficient-data', reason: `Only ${row.total} ban${row.total === 1 ? '' : 's'} in the period; at least ${MIN_BANS_TO_JUDGE} are needed before a ratio means anything.` }
  }
  if (row.quickRatio.low >= REVIEW_THRESHOLD) {
    return { attention: 'review', reason: `${row.quickRevoked} of ${row.total} bans (${pct(row.quickRatio.value)}) were revoked within ${QUICK_REVOKE_HOURS} h; even the cautious estimate is at least ${pct(row.quickRatio.low)}. Look at these bans.` }
  }
  if (row.revokedRatio.low >= REVIEW_THRESHOLD) {
    return { attention: 'watch', reason: `${row.revoked} of ${row.total} bans (${pct(row.revokedRatio.value)}) were revoked later; the cautious estimate is at least ${pct(row.revokedRatio.low)}.` }
  }
  return { attention: 'ok', reason: `${row.revoked} of ${row.total} bans revoked (${pct(row.revokedRatio.value)}); no clear signal.` }
}

export function detectionHealth(rows          , options               )              {
  const now = Date.parse(options.now)
  const windowStart = now - (options.windowDays ?? 30) * DAY
  const weeks = options.weeks ?? 8
  const unverified = new Set(options.unverified ?? [])
  const excluded = new Set(options.excludeTypes ?? ['Manuell'])
                                                     
  const byType = new Map             ()
  for (const row of rows) {
    const bannedAt = Date.parse(row.bannedAt)
    if (!Number.isFinite(bannedAt) || bannedAt < windowStart || bannedAt > now || excluded.has(row.detectionType)) continue
    const acc = byType.get(row.detectionType) ?? { rows: [], players: new Set() }
    acc.rows.push(row)
    acc.players.add(row.playerId)
    byType.set(row.detectionType, acc)
  }

  const out              = []
  for (const [detectionType, acc] of byType) {
    let revoked = 0
    let quick = 0
    let expired = 0
    let withoutEvidence = 0
    const hours           = []
    const weekly = new Array        (weeks).fill(0)
    for (const row of acc.rows) {
      const bannedAt = Date.parse(row.bannedAt)
      const revokedAt = row.revokedAt === null ? null : Date.parse(row.revokedAt)
      if (revokedAt !== null && Number.isFinite(revokedAt)) {
        revoked++
        const elapsed = revokedAt - bannedAt
        // A revoke stamped before the ban is a data problem: it counts as revoked but never as "quick" or in the median.
        if (elapsed >= 0) {
          hours.push(elapsed / HOUR)
          if (elapsed < QUICK_REVOKE_HOURS * HOUR) quick++
        }
      } else if (row.expiresAt !== null && Date.parse(row.expiresAt) <= now) expired++
      if (!row.hadEvidence) withoutEvidence++
      const weeksAgo = Math.floor((now - bannedAt) / (7 * DAY))
      if (weeksAgo >= 0 && weeksAgo < weeks) weekly[weeks - 1 - weeksAgo]++
    }
    const total = acc.rows.length
    const partial = {
      detectionType,
      total,
      active: total - revoked - expired,
      revoked,
      expired,
      quickRevoked: quick,
      distinctPlayers: acc.players.size,
      medianHoursToRevoke: median(hours),
      withoutEvidence,
      weekly,
      beta: unverified.has(detectionType),
      enabled: options.configuration ? options.configuration[detectionType] : undefined,
      revokedRatio: wilson(revoked, total),
      quickRatio: wilson(quick, total),
    }
    out.push({ ...partial, ...judge(partial) })
  }
  const rank                            = { review: 0, watch: 1, ok: 2, 'insufficient-data': 3 }
  return out.sort((a, b) => rank[a.attention] - rank[b.attention] || b.total - a.total || a.detectionType.localeCompare(b.detectionType))
}

// ---- fleet view for platform staff: counts only, no identifiers, no license ids ---------------------------

                        
                       
                  
                                 
               
                 
                      
                                                          
               
                      
 

export function fleetHealth(perLicense            , options               )             {
  const acc = new Map                                                                                                ()
  const unverified = new Set(options.unverified ?? [])
  for (const rows of perLicense) {
    for (const row of detectionHealth(rows, options)) {
      const entry = acc.get(row.detectionType) ?? { licenses: 0, withQuick: 0, total: 0, revoked: 0, quick: 0 }
      entry.licenses++
      if (row.quickRevoked > 0) entry.withQuick++
      entry.total += row.total
      entry.revoked += row.revoked
      entry.quick += row.quickRevoked
      acc.set(row.detectionType, entry)
    }
  }
  const out             = [...acc].map(([detectionType, e]) => {
    const quickRatio = wilson(e.quick, e.total)
    const attention            = e.total < MIN_BANS_TO_JUDGE ? 'insufficient-data' : quickRatio.low >= REVIEW_THRESHOLD && e.withQuick >= 2 ? 'review' : e.withQuick >= 2 && e.revoked / e.total >= REVIEW_THRESHOLD ? 'watch' : 'ok'
    return { detectionType, licenses: e.licenses, licensesWithQuickRevoke: e.withQuick, total: e.total, revoked: e.revoked, quickRevoked: e.quick, quickRatio, beta: unverified.has(detectionType), attention }
  })
  const rank                            = { review: 0, watch: 1, ok: 2, 'insufficient-data': 3 }
  return out.sort((a, b) => rank[a.attention] - rank[b.attention] || b.total - a.total || a.detectionType.localeCompare(b.detectionType))
}
