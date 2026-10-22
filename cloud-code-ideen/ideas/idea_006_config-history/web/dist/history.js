// Configuration change history rebuilt from the Panel's own audit ledger.
//
// Every configuration save the dashboard sends is recorded by discordAuditMiddleware as the submitted
// request body, and the dashboard submits the WHOLE state each time. Replaying those bodies through the
// same normalisation the server applies on save gives the stored state after each save; the difference
// between two states is the change. Nothing here reads or writes the database: it takes audit rows and
// the real normalisation helpers as input.
//
// Known blind spots (the audit record itself, not this code): webhook values are replaced by
// "[redacted]" by key name, lists are cut at 100 entries, and only the submitted body is stored.

                        
            
                
                        
                          
                           
                   
                   
 

                                                        
                                                      
                                                                                 

                       
                                                                                                
                                                                                      
                                         
                                        
                                         
                                
                                                                                                          
                                          
 

                       
                  
                                          
                                                                     
                         
                             
 

                                                                                                    

                      
              
             
                                                  
               
             
                  
                    
                        
                    
                                                                                       
                    
                                                                                       
                                                                  
 

                     
            
            
                      
              
                                             
                           
                   
                                                                                                                   
                                                                  
                                                                                        
                
                                                                                             
                        
 

                                                                                                               
                                                       

const ROUTES                         = [
  [/^PATCH \/api\/licenses\/[^/]+\/policy$/, 'policy'],
  [/^PATCH \/api\/licenses\/[^/]+\/configuration$/, 'configuration'],
  [/^PATCH \/api\/licenses\/[^/]+\/settings$/, 'settings'],
  [/^PUT \/api\/licenses\/[^/]+\/globe\/allowed-countries$/, 'allowed-countries'],
]
const AUDIT_LIST_LIMIT = 100
const SHOWN_LIST_ITEMS = 20
const SHOWN_TEXT = 80

const isRecord = (v         )                               => !!v && typeof v === 'object' && !Array.isArray(v)

export function routeOf(action        )               {
  for (const [pattern, route] of ROUTES) if (pattern.test(action)) return route
  return null
}

export function deepEqual(a         , b         )          {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]))
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]))
  }
  return false
}

const text = (v         )         => {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > SHOWN_TEXT ? `${s.slice(0, SHOWN_TEXT)}…` : s
}

/** Mirrors preserveAdminOnlySettings in Panel/apps/server/src/routes/licenses.ts (differential-tested). */
export function preserveRestricted(
  incoming                         ,
  stored                         ,
  role      ,
  helpers         ,
)                          {
  if (role === 'platform-admin') return incoming
  const preserved                          = { ...incoming }
  for (const key of helpers.adminOnlySettingKeys) preserved[key] = stored[key] ?? helpers.runtimeDefaults[key]
  if (role !== 'owner') {
    for (const key of helpers.ownerOnlySettingKeys) {
      const storedValue = stored[key]
      if (storedValue === undefined) delete preserved[key]
      else preserved[key] = storedValue
    }
    const incomingPolicy = incoming.LegacyDetectionPolicy
    const storedPolicy = stored.LegacyDetectionPolicy
    if (isRecord(incomingPolicy) && isRecord(storedPolicy)) {
      const policy = { ...incomingPolicy }
      for (const key of helpers.ownerOnlyPolicyKeys) policy[key] = Array.isArray(storedPolicy[key]) ? [...(storedPolicy[key]             )] : storedPolicy[key]
      preserved.LegacyDetectionPolicy = policy
    }
  }
  return preserved
}

function listDiff(before           , after           )                                         {
  const was = new Set(before.map(String))
  const is = new Set(after.map(String))
  return { added: [...is].filter((x) => !was.has(x)), removed: [...was].filter((x) => !is.has(x)) }
}

function describeGroupChange(before                         , after                         )           {
  const details           = []
  for (const flag of ['enabled', 'allDetections']         ) {
    if (before[flag] !== after[flag]) details.push(`${flag === 'enabled' ? 'enabled' : 'all detections'}: ${before[flag]} → ${after[flag]}`)
  }
  // Identifiers are personal data: only the number changes, never the values.
  for (const [field, label, showValues] of [['identifiers', 'identifier', false], ['aceObjects', 'ACE object', true], ['detections', 'detection', true]]         ) {
    const diff = listDiff(Array.isArray(before[field]) ? (before[field]             ) : [], Array.isArray(after[field]) ? (after[field]             ) : [])
    if (diff.added.length) details.push(`+${diff.added.length} ${label}${diff.added.length === 1 ? '' : 's'}${showValues ? `: ${diff.added.slice(0, 5).join(', ')}${diff.added.length > 5 ? ', …' : ''}` : ''}`)
    if (diff.removed.length) details.push(`−${diff.removed.length} ${label}${diff.removed.length === 1 ? '' : 's'}${showValues ? `: ${diff.removed.slice(0, 5).join(', ')}${diff.removed.length > 5 ? ', …' : ''}` : ''}`)
  }
  return details
}

function diffGroups(before         , after         )                {
  const prev = (Array.isArray(before) ? before : []).filter(isRecord)
  const next = (Array.isArray(after) ? after : []).filter(isRecord)
  const nameOf = (g                         , i        ) => (typeof g.name === 'string' && g.name ? g.name : `#${i + 1}`)
  const prevByName = new Map(prev.map((g, i) => [nameOf(g, i), g]))
  const nextByName = new Map(next.map((g, i) => [nameOf(g, i), g]))
  const out                = []
  for (const [name, group] of nextByName) {
    const old = prevByName.get(name)
    if (!old) {
      // A new group starts as "enabled, not all detections"; only a deviation from that is worth a line.
      const details = describeGroupChange({ enabled: true, allDetections: false }, group).map((line) => line === 'enabled: true → false' ? 'disabled' : line === 'all detections: false → true' ? 'all detections' : line)
      out.push({ name, kind: 'added', details })
    }
    else {
      const details = describeGroupChange(old, group)
      if (details.length) out.push({ name, kind: 'changed', details })
    }
  }
  for (const name of prevByName.keys()) if (!nextByName.has(name)) out.push({ name, kind: 'removed', details: [] })
  return out
}

function diffValue(scope       , key        , before         , after         , ownerOnly         , staffOnly = false)                {
  if (deepEqual(before, after)) return null
  if (key === 'BypassGroups') {
    const groups = diffGroups(before, after)
    return groups.length ? { scope, key, kind: 'groups', groups, ownerOnly, staffOnly } : null
  }
  if (Array.isArray(after) || Array.isArray(before)) {
    const diff = listDiff(Array.isArray(before) ? before : [], Array.isArray(after) ? after : [])
    if (!diff.added.length && !diff.removed.length) return null
    return { scope, key, kind: 'list', added: diff.added.slice(0, SHOWN_LIST_ITEMS), removed: diff.removed.slice(0, SHOWN_LIST_ITEMS), ownerOnly, staffOnly }
  }
  if (typeof before === 'boolean' && typeof after === 'boolean') return { scope, key, kind: after ? 'on' : 'off', ownerOnly, staffOnly }
  return { scope, key, kind: 'value', from: text(before), to: text(after), ownerOnly, staffOnly }
}

function limitedListKeys(settings                         , limit        )           {
  const keys           = []
  const visit = (label        , value         ) => { if (Array.isArray(value) && value.length >= limit) keys.push(label) }
  for (const [key, value] of Object.entries(settings)) {
    if (key === 'LegacyDetectionPolicy' && isRecord(value)) for (const [k, v] of Object.entries(value)) visit(k, v)
    else if (key === 'BypassGroups' && Array.isArray(value)) value.forEach((group) => {
      if (isRecord(group)) for (const field of ['identifiers', 'aceObjects', 'detections']) visit(`BypassGroups › ${String(group.name ?? '?')} › ${field}`, group[field])
    })
    else visit(key, value)
  }
  return keys
}

function bodyOf(row          )                                 {
  const metadata = row.metadata
  return isRecord(metadata) && isRecord(metadata.body) ? metadata.body : null
}

export function buildHistory(rows                     , options         )         {
  const { helpers } = options
  const limit = options.auditListLimit ?? AUDIT_LIST_LIMIT
  const ordered = rows
    .map((row) => ({ row, route: routeOf(row.action) }))
    .filter((x)                                       => x.route !== null)
    .sort((a, b) => Date.parse(a.row.createdAt) - Date.parse(b.row.createdAt) || a.row.id.localeCompare(b.row.id))
  let state        = { configuration: null, settings: null }
  const entries          = []

  for (const { row, route } of ordered) {
    const role = options.roleOf(row.actorId)
    const base        = { id: row.id, at: row.createdAt, actor: row.actorName, route, status: 'applied', statusCode: row.statusCode, changes: [], ignored: [], hidden: 0, limitedLists: [] }
    const failed = row.statusCode === null || row.statusCode < 200 || row.statusCode >= 300
    const body = bodyOf(row)
    if (failed || !body) { entries.push({ ...base, status: 'rejected' }); continue }

    let nextConfiguration = state.configuration
    let nextSettings = state.settings
    let submittedSettings                                 = null

    if (route === 'policy' || route === 'configuration') {
      const submitted = route === 'policy' ? body.configuration : body
      nextConfiguration = helpers.withConfigurationDefaults(isRecord(submitted) ? (submitted                           ) : {})
    }
    if (route === 'policy' || route === 'settings') {
      const raw = route === 'policy' ? body.settings : body
      submittedSettings = helpers.withSettingsDefaults(isRecord(raw) ? raw : {})
      nextSettings = preserveRestricted(submittedSettings, state.settings ?? {}, role, helpers)
    }
    if (route === 'allowed-countries') {
      const countries = isRecord(body) && Array.isArray(body.countries) ? body.countries : []
      nextSettings = state.settings === null ? null : { ...state.settings, AllowedCountries: helpers.withSettingsDefaults({ AllowedCountries: countries }).AllowedCountries }
    }

    const changes           = []
    const isBaseline = (route === 'policy' && state.configuration === null && state.settings === null)
      || (route === 'configuration' && state.configuration === null)
      || (route === 'settings' && state.settings === null)
    if (!isBaseline) {
      if (nextConfiguration && state.configuration) {
        for (const [key, value] of Object.entries(nextConfiguration)) {
          if (!(key in state.configuration)) continue
          const change = diffValue('detection', key, state.configuration[key], value, false, false)
          if (change) changes.push(change)
        }
      }
      if (nextSettings && state.settings) {
        for (const [key, value] of Object.entries(nextSettings)) {
          if (helpers.webhookKeys.includes(key) || !(key in state.settings)) continue
          if (key === 'LegacyDetectionPolicy' && isRecord(value) && isRecord(state.settings[key])) {
            const previous = state.settings[key]                           
            for (const [policyKey, policyValue] of Object.entries(value)) {
              if (!(policyKey in previous)) continue
              const change = diffValue('policy', policyKey, previous[policyKey], policyValue, helpers.ownerOnlyPolicyKeys.includes(policyKey), false)
              if (change) changes.push(change)
            }
            continue
          }
          const change = diffValue('setting', key, state.settings[key], value, helpers.ownerOnlySettingKeys.includes(key), helpers.adminOnlySettingKeys.includes(key))
          if (change) changes.push(change)
        }
      }
    }

    const ignored                                                          = []
    if (submittedSettings && nextSettings && role !== 'platform-admin' && !isBaseline) {
      const restricted                                     = [
        ...helpers.adminOnlySettingKeys.map((key)                    => [key, 'staff']),
        ...(role === 'member' ? helpers.ownerOnlySettingKeys.map((key)                    => [key, 'owner']) : []),
      ]
      for (const [key, restrictedTo] of restricted) {
        if (helpers.webhookKeys.includes(key)) continue
        if (key in submittedSettings && !deepEqual(submittedSettings[key], nextSettings[key])) ignored.push({ key, restrictedTo })
      }
      if (role === 'member' && isRecord(submittedSettings.LegacyDetectionPolicy) && isRecord(nextSettings.LegacyDetectionPolicy)) {
        for (const key of helpers.ownerOnlyPolicyKeys) {
          if (!deepEqual((submittedSettings.LegacyDetectionPolicy                           )[key], (nextSettings.LegacyDetectionPolicy                           )[key])) ignored.push({ key, restrictedTo: 'owner' })
        }
      }
    }

    entries.push({
      ...base,
      status: isBaseline ? 'baseline' : 'applied',
      changes,
      ignored,
      hidden: 0,
      limitedLists: nextSettings && (route === 'policy' || route === 'settings') ? limitedListKeys(submittedSettings ?? {}, limit) : [],
    })
    state = { configuration: nextConfiguration, settings: nextSettings }
  }

  markRestores(entries, options.restoreWindowHours ?? 48)
  return { entries, final: state }
}

/** A change that puts a key back to the value it had before another person's change is marked, not judged. */
function markRestores(entries         , windowHours        )       {
  // Values are kept as the display strings that were stored on the changes (toggle direction for booleans).
                                              
  const history = new Map                ()
  const signature = (change        ) => `${change.scope}:${change.key}`
  const previousValue = (change        )         => change.kind === 'on' ? 'off' : change.kind === 'off' ? 'on' : change.kind === 'value' ? `v:${change.from}` : `l:${(change.removed ?? []).join('|')}/${(change.added ?? []).join('|')}`
  const newValue = (change        )         => change.kind === 'on' ? 'on' : change.kind === 'off' ? 'off' : change.kind === 'value' ? `v:${change.to}` : `l:${(change.added ?? []).join('|')}/${(change.removed ?? []).join('|')}`
  for (const entry of entries) {
    if (entry.status !== 'applied') continue
    for (const change of entry.changes) {
      if (change.kind === 'groups') continue
      const earlier = (history.get(signature(change)) ?? []).filter((s) => s.entry.actor !== entry.actor && Date.parse(entry.at) - Date.parse(s.entry.at) <= windowHours * 3_600_000)
      const last = earlier[earlier.length - 1]
      if (last && newValue(change) === previousValue(last.change)) {
        change.restores = { entryId: last.entry.id, actor: last.entry.actor, at: last.entry.at }
      }
    }
    for (const change of entry.changes) {
      const list = history.get(signature(change)) ?? []
      list.push({ entry, change })
      history.set(signature(change), list)
    }
  }
}

/** Changes to the given keys in the `hours` before `at`: the answer to "what changed before these bans?". */
export function changesNear(entries                  , keys                   , at        , hours        )                                          {
  const end = Date.parse(at)
  const start = end - hours * 3_600_000
  const out                                          = []
  for (const entry of entries) {
    const t = Date.parse(entry.at)
    if (entry.status !== 'applied' || t < start || t > end) continue
    for (const change of entry.changes) if (keys.includes(change.key)) out.push({ entry, change })
  }
  return out
}

/** Bans of one detection in the `hours` before and after a moment: context for a switch, never a verdict. */
export function bansAround(bans                                                            , detectionType        , at        , hours        )                                    {
  const t = Date.parse(at)
  const span = hours * 3_600_000
  let before = 0
  let after = 0
  for (const ban of bans) {
    if (ban.detectionType !== detectionType) continue
    const b = Date.parse(ban.bannedAt)
    if (b >= t - span && b < t) before++
    else if (b >= t && b <= t + span) after++
  }
  return { before, after }
}

                                                                                

/**
 * What a role may see. Owner-only changes (webhooks, bypass, ignored scripts ...) are for the owner and
 * staff, staff-only ones (DevMode, AutoUpdate: the configuration page hides them from everyone else) for
 * staff alone. Hidden changes are only counted, never named.
 */
export function forViewer(entries                  , viewer            )                                              {
  const staff = viewer.canSeeStaffOnly === true
  const owner = viewer.canSeeOwnerOnly || staff
  let hiddenTotal = 0
  const masked = entries.map((entry) => {
    const visible = entry.changes.filter((change) => (!change.staffOnly || staff) && (!change.ownerOnly || owner))
    const hidden = entry.changes.length - visible.length
    hiddenTotal += hidden
    return {
      ...entry,
      // The allowed-countries route is owner-only, so its name would reveal what the hidden change was.
      route: !owner && entry.route === 'allowed-countries' ? 'settings' : entry.route,
      changes: visible,
      hidden,
      // `ignored` names restricted keys too, so it is filtered by the same levels.
      ignored: entry.ignored.filter((item) => (item.restrictedTo === 'staff' ? staff : owner)),
      // Names of cut lists can be owner-only keys or bypass group names, so only the owner gets them.
      limitedLists: owner ? entry.limitedLists : [],
    }
  })
  return { entries: masked, hiddenChanges: hiddenTotal }
}

                                                                                                                                  

/** Compares the replayed state with what the database holds now; every difference is a change the ledger did not carry. */
export function compareWithCurrent(
  final       ,
  current                                                                               ,
  helpers         ,
  limit = AUDIT_LIST_LIMIT,
)               {
  const out               = []
  if (final.configuration) {
    const now = helpers.withConfigurationDefaults(current.configuration)
    for (const key of Object.keys(now)) if (key in final.configuration && final.configuration[key] !== now[key]) out.push({ scope: 'detection', key, reason: 'unexplained' })
  }
  if (final.settings) {
    const now = helpers.withSettingsDefaults(current.settings)
    for (const [key, value] of Object.entries(now)) {
      if (!(key in final.settings)) continue
      if (key === 'LegacyDetectionPolicy' && isRecord(value) && isRecord(final.settings[key])) {
        for (const [policyKey, policyValue] of Object.entries(value)) {
          const replayed = (final.settings[key]                           )[policyKey]
          if (deepEqual(replayed, policyValue)) continue
          out.push({ scope: 'policy', key: policyKey, reason: Array.isArray(replayed) && replayed.length >= limit ? 'limited' : 'unexplained' })
        }
        continue
      }
      if (deepEqual(final.settings[key], value)) continue
      const replayed = final.settings[key]
      out.push({
        scope: 'setting',
        key,
        reason: helpers.webhookKeys.includes(key) ? 'webhook' : listsLimited(replayed, limit) ? 'limited' : 'unexplained',
      })
    }
  }
  return out
}

/** The completeness differences a role may be told about: a hidden setting never appears by name. */
export function differencesForViewer(differences                       , viewer            , helpers         )               {
  const staff = viewer.canSeeStaffOnly === true
  const owner = viewer.canSeeOwnerOnly || staff
  return differences.filter((d) => {
    if (!staff && helpers.adminOnlySettingKeys.includes(d.key)) return false
    if (!owner && (helpers.ownerOnlySettingKeys.includes(d.key) || helpers.ownerOnlyPolicyKeys.includes(d.key) || d.reason === 'webhook')) return false
    return true
  })
}

function listsLimited(value         , limit        )          {
  if (Array.isArray(value) && value.length >= limit) return true
  if (key_isGroups(value)) return (value             ).some((g) => isRecord(g) && ['identifiers', 'aceObjects', 'detections'].some((f) => Array.isArray(g[f]) && (g[f]             ).length >= limit))
  return false
}
const key_isGroups = (value         )          => Array.isArray(value) && value.some((g) => isRecord(g) && 'identifiers' in g)
