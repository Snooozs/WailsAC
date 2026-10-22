// Removes private data from log text so it can be pasted into a public or semi-public ticket.
// Placeholders are stable inside one call (the same value always maps to the same placeholder), so
// the text stays readable ("<ip-1> connected, then <ip-1> was kicked"). The mapping is returned for
// the customer to keep; it must never be shared.

export type RedactOptions = {
  /** Keep the address printed after "Detected public IP:" (support needs it; the customer decides). */
  keepServerIp?: boolean
}

export type Redaction = {
  text: string
  /** placeholder -> original, for the customer only. */
  mapping: Record<string, string>
  counts: Record<string, number>
}

const IDENTIFIER_PREFIXES = 'steam|license2|license|discord|fivem|xbl|live|ip|hwid|license_token'

type Rule = { kind: string; pattern: RegExp; replace?: (match: RegExpExecArray, take: (value: string) => string) => string }

export function redact(input: string, options: RedactOptions = {}): Redaction {
  const mapping: Record<string, string> = {}
  const counts: Record<string, number> = {}
  const byValue = new Map<string, string>()
  const perKind: Record<string, number> = {}

  const placeholderFor = (kind: string, value: string): string => {
    const key = `${kind}\u0000${value}`
    let placeholder = byValue.get(key)
    if (!placeholder) {
      perKind[kind] = (perKind[kind] ?? 0) + 1
      placeholder = `<${kind}-${perKind[kind]}>`
      byValue.set(key, placeholder)
      mapping[placeholder] = value
    }
    counts[kind] = (counts[kind] ?? 0) + 1
    return placeholder
  }

  let text = input

  // 1. Secrets first: webhook URLs and URLs with credentials in the query.
  text = text.replace(/https?:\/\/(?:[a-z0-9-]+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+/gi, (m) => placeholderFor('discord-webhook', m))
  text = text.replace(/([?&](?:token|key|secret|sig|signature|auth|password|api[_-]?key)=)[^&\s"']+/gi, (_m, prefix: string) => `${prefix}<redacted>`)
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, (_m, scheme: string) => `${scheme} <redacted>`)

  // 2. Typed identifiers (steam:..., license:..., discord:..., ip:...).
  text = text.replace(new RegExp(`\\b(${IDENTIFIER_PREFIXES}):([0-9a-zA-Z._:-]{3,})`, 'gi'), (_m, prefix: string, value: string) => {
    const lower = prefix.toLowerCase()
    if (lower === 'ip') return `ip:${placeholderFor('ip', value)}`
    return `${lower}:${placeholderFor(lower, value)}`
  })

  // 3. Long hex strings: session tokens, boot ids, routing secrets, capture ids, hashes (>= 32 hex).
  //    UUIDs written with dashes (ban ids) are kept: support needs them and they carry no personal data.
  text = text.replace(/\b[0-9a-fA-F]{32,}\b/g, (m) => placeholderFor('hex', m))

  // 4. Webhooks / emails / filesystem user names.
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\b/g, (m) => placeholderFor('email', m))
  text = text.replace(/([A-Za-z]:\\Users\\)([^\\\s"']+)/g, (_m, prefix: string, name: string) => `${prefix}${placeholderFor('user', name)}`)
  text = text.replace(/(\/(?:home|Users)\/)([^/\s"']+)/g, (_m, prefix: string, name: string) => `${prefix}${placeholderFor('user', name)}`)

  // 5. IP addresses. The address behind "Detected public IP:" is the server's own and optionally kept.
  const keep = options.keepServerIp === true
  const keptServerIps = new Set<string>()
  if (keep) {
    for (const m of text.matchAll(/Detected public IP:\s*([0-9a-fA-F:.]+?)\.?(?=\s|$)/g)) keptServerIps.add(m[1])
  }
  text = text.replace(/\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g, (m) => {
    if (m === '127.0.0.1' || m === '0.0.0.0') return m
    if (keptServerIps.has(m)) return m
    return placeholderFor('ip', m)
  })
  // IPv6: candidate runs are validated by a real parser, so clock times (12:34:56) and prose are untouched
  // while compressed forms (2a00:1450::1, fe80::1) are found.
  text = text.replace(/(?<![\w:.])[0-9a-fA-F:.]{2,}(?![\w:])/g, (run) => {
    // A sentence period right behind the address ("Detected public IP: 2a00::1.") is not part of it.
    const lead = /^\.+/.exec(run)?.[0] ?? ''
    const trail = /\.+$/.exec(run.slice(lead.length))?.[0] ?? ''
    const core = run.slice(lead.length, run.length - trail.length)
    if ((core.match(/:/g) ?? []).length < 2) return run
    if (core === '::1' || core === '::') return run
    if (!isIpv6(core)) return run
    if (keptServerIps.has(core)) return run
    return `${lead}${placeholderFor('ip', core)}${trail}`
  })

  // 6. Discord snowflakes (17-20 digits) that are not part of something already replaced.
  text = text.replace(/(?<![\w<-])\d{17,20}(?![\w>-])/g, (m) => placeholderFor('id', m))

  // 7. Player names, but only where Wails prints them in a known template. A name anywhere else in a
  //    log cannot be recognised; the page tells the customer to read the result before posting it.
  text = text.replace(/(BANNED(?: \(offline, queued\))?(?:\^\d)* )(?:\^\d)*(.+?)((?:\^\d)* (?:\^\d)*\|)/g, (_m, a: string, name: string, c: string) => `${a}${placeholderFor('player', name)}${c}`)
  text = text.replace(/(BLOCKED BAN EVASION(?:\^\d)* )(?:\^\d)*(.+?)((?:\^\d)* (?:\^\d)*\|)/g, (_m, a: string, name: string, c: string) => `${a}${placeholderFor('player', name)}${c}`)
  text = text.replace(/(\^3)([^^\n]+?)(\^7 \[\d+\] (?:joined the server\.|disconnected\.|connection rejected:))/g, (_m, a: string, name: string, c: string) => `${a}${placeholderFor('player', name)}${c}`)
  text = text.replace(/((?:^|\] )(?:\^\d)*)([^\n\]^]+?)( \[\d+\] (?:joined the server\.|disconnected\.|connection rejected:))/gm, (_m, a: string, name: string, c: string) => `${a}${placeholderFor('player', name)}${c}`)
  text = text.replace(/(The Player )(.+?)( Was manually banned)/g, (_m, a: string, name: string, c: string) => `${a}${placeholderFor('player', name)}${c}`)
  text = text.replace(/(Unbanned )(.+?)(\.(?:\s|$))/g, (_m, a: string, name: string, c: string) => `${a}${placeholderFor('player', name)}${c}`)

  return { text, mapping, counts }
}

function isIpv4(value: string): boolean {
  const parts = value.split('.')
  return parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
}

/** Structural IPv6 check (same grammar as the Panel accepts: no zone id, optional IPv4 tail). */
function isIpv6(value: string): boolean {
  if (/[^0-9a-fA-F:.]/.test(value)) return false
  let text = value
  if (text.includes('.')) {
    const lastColon = text.lastIndexOf(':')
    if (!isIpv4(text.slice(lastColon + 1))) return false
    text = text.slice(0, lastColon + 1) + '0:0'
  }
  const halves = text.split('::')
  if (halves.length > 2) return false
  const count = (chunk: string): number => {
    if (chunk === '') return 0
    const groups = chunk.split(':')
    return groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g)) ? groups.length : -1
  }
  const head = count(halves[0])
  const rest = halves.length === 2 ? count(halves[1]) : 0
  if (head < 0 || rest < 0) return false
  return halves.length === 2 ? head + rest <= 7 : head === 8
}
