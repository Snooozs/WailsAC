// Advises on the address a customer is about to pin on a license. The Panel accepts any
// syntactically valid IP (`canonicalizeIpAddress`) and an owner may change the pin only once per
// 7 days, so a LAN address, a port or a typo burns the weekly change and the server cannot connect.
// Canonicalization mirrors Panel/packages/crypto/src/index.ts and is differential-tested against it.

                     
            
             
           
              
                
                  
                   
               
                 
               
              

                        
               
                                                                                               
                                  
                                                                           
                          
                      
                       
                 
 

const DECIMAL_OCTET = /^(0|[1-9]\d{0,2})$/

export function parseIpv4(value        )                  {
  const parts = value.split('.')
  if (parts.length !== 4) return null
  const octets           = []
  for (const part of parts) {
    if (!DECIMAL_OCTET.test(part)) return null
    const n = Number(part)
    if (n > 255) return null
    octets.push(n)
  }
  return octets
}

/** Returns eight 16-bit groups, or null. Zone ids and embedded IPv4 with leading zeros are rejected. */
export function parseIpv6(value        )                  {
  if (value.includes('%') || /[^0-9a-fA-F:.]/.test(value)) return null
  let text = value
  let tail           = []
  const lastColon = text.lastIndexOf(':')
  if (text.includes('.')) {
    const v4 = parseIpv4(text.slice(lastColon + 1))
    if (!v4) return null
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]]
    text = text.slice(0, lastColon + 1) + '0:0'
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parse = (chunk        )                  => {
    if (chunk === '') return []
    const out           = []
    for (const group of chunk.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null
      out.push(parseInt(group, 16))
    }
    return out
  }
  const head = parse(halves[0])
  const rest = halves.length === 2 ? parse(halves[1]) : []
  if (!head || !rest) return null
  let groups          
  if (halves.length === 2) {
    const fill = 8 - head.length - rest.length
    if (fill < 1) return null
    groups = [...head, ...new Array        (fill).fill(0), ...rest]
  } else {
    groups = head
    if (groups.length !== 8) return null
  }
  if (tail.length) {
    groups[6] = tail[0]
    groups[7] = tail[1]
  }
  return groups.length === 8 ? groups : null
}

/** WHATWG host serializer: lowercase hex, no leading zeros, longest zero run (>=2) compressed. */
export function serializeIpv6(groups          )         {
  let bestStart = -1
  let bestLength = 0
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++
      continue
    }
    let j = i
    while (j < 8 && groups[j] === 0) j++
    if (j - i > bestLength) {
      bestStart = i
      bestLength = j - i
    }
    i = j
  }
  if (bestLength < 2) bestStart = -1
  let out = ''
  for (let i = 0; i < 8; i++) {
    if (i === bestStart) {
      out += i === 0 ? '::' : ':'
      i += bestLength - 1
      continue
    }
    out += groups[i].toString(16)
    if (i < 7) out += ':'
  }
  return out
}

/** Same result as the Panel's `canonicalizeIpAddress`, or null. */
export function canonicalizeIp(value        )                                                                 {
  const input = value.trim()
  const v4 = parseIpv4(input)
  if (v4) return { canonical: v4.join('.'), family: 4 }
  const groups = parseIpv6(input)
  if (!groups) return null
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return { canonical: [groups[6] >>> 8, groups[6] & 255, groups[7] >>> 8, groups[7] & 255].join('.'), family: 4 }
  }
  const canonical = serializeIpv6(groups)
  if (canonical === '::1') return { canonical: '127.0.0.1', family: 4 }
  return { canonical, family: 6, groups }
}

function classifyV4(o          )          {
  const [a, b, c] = o
  if (a === 0) return 'unspecified'
  if (a === 10) return 'private'
  if (a === 100 && b >= 64 && b <= 127) return 'cgnat'
  if (a === 127) return 'loopback'
  if (a === 169 && b === 254) return 'link-local'
  if (a === 172 && b >= 16 && b <= 31) return 'private'
  if (a === 192 && b === 168) return 'private'
  if (a === 192 && b === 0 && c === 0) return 'reserved'
  if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return 'documentation'
  if (a === 198 && (b === 18 || b === 19)) return 'reserved'
  if (a >= 224 && a <= 239) return 'multicast'
  if (a === 255 && b === 255 && c === 255 && o[3] === 255) return 'broadcast'
  if (a >= 240) return 'reserved'
  return 'public'
}

function classifyV6(g          )          {
  if (g.every((x) => x === 0)) return 'unspecified'
  if ((g[0] & 0xfe00) === 0xfc00) return 'unique-local'
  if ((g[0] & 0xffc0) === 0xfe80) return 'link-local'
  if ((g[0] & 0xff00) === 0xff00) return 'multicast'
  if (g[0] === 0x2001 && g[1] === 0x0db8) return 'documentation'
  if ((g[0] & 0xe000) === 0x2000) return 'public'
  return 'reserved'
}

const CLASS_ADVICE                                                              = {
  public: {
    level: 'good',
    note: 'Looks like a public address. Pin the address your server connects out from, the one Wails prints as "Detected public IP". On a machine with several addresses the outgoing one counts, which is not always the one in endpoint_add_tcp.',
  },
  private: {
    level: 'warn',
    note: 'This is a private (LAN) address. The license server sees the public address of your connection, so this value will never match. Use the "Detected public IP" that Wails prints.',
  },
  cgnat: {
    level: 'warn',
    note: 'This is a carrier-grade NAT address (100.64.0.0/10), shared between customers of one provider. A server behind it is not reachable under a stable public address; ask your host or provider for a dedicated IPv4 address.',
  },
  loopback: {
    level: 'warn',
    note: 'Loopback only matches a Wails backend running on the same machine (local development). A production server never connects from 127.0.0.1.',
  },
  'link-local': { level: 'warn', note: 'Link-local addresses are only valid on one network segment and are never the address the license server sees.' },
  'unique-local': { level: 'warn', note: 'This is a private IPv6 range (fc00::/7), the IPv6 counterpart of a LAN address. Use the public address Wails prints.' },
  documentation: { level: 'warn', note: 'This range is reserved for documentation examples and can never be a real server address.' },
  multicast: { level: 'error', note: 'Multicast addresses cannot identify a single server.' },
  unspecified: {
    level: 'error',
    note: '0.0.0.0 and :: mean "all interfaces" in a server configuration. They are not an address the license server can see. Use the "Detected public IP" that Wails prints.',
  },
  broadcast: { level: 'error', note: 'The broadcast address cannot identify a server.' },
  reserved: { level: 'warn', note: 'This address is in a reserved range and is very unlikely to be the address your server connects from.' },
}

export function adviseIp(input        )           {
  const notes           = []
  let text = input.trim()
  const original = text
  const advice = (partial                                             )           => ({
    input: original,
    canonical: null,
    family: null,
    klass: null,
    notes,
    ...partial,
  })

  if (text === '') return advice({ level: 'error', notes: ['Enter the address Wails printed, e.g. "Detected public IP: 203.0.113.7" (without the dot at the end).'] })

  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(text)
  if (scheme) {
    text = text.slice(scheme[0].length)
    notes.push('Removed the URL scheme; only the bare address is stored.')
  }
  const slash = text.indexOf('/')
  if (slash >= 0) {
    text = text.slice(0, slash)
    notes.push('Removed everything after "/"; only the bare address is stored.')
  }
  const bracketed = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(text)
  if (bracketed) {
    text = bracketed[1]
    if (bracketed[2]) notes.push(`Removed the port :${bracketed[2]}. Enter the address only, without a port.`)
  } else if (/^[^:]+:\d{1,5}$/.test(text) && parseIpv4(text.split(':')[0])) {
    notes.push(`Removed the port :${text.split(':')[1]}. Enter the address only, without a port.`)
    text = text.split(':')[0]
  }
  if (text.endsWith('.') && parseIpv4(text.slice(0, -1))) {
    text = text.slice(0, -1)
    notes.push('Removed the trailing dot (it belongs to the sentence in the console, not to the address).')
  }

  const canon = canonicalizeIp(text)
  if (!canon) {
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(text) && /[a-z]/i.test(text)) notes.push('This looks like a hostname. The license is matched by IP address, not by name.')
    else if (parseIpv4(text.replace(/\b0+(\d)/g, '$1')) && /(^|\.)0\d/.test(text)) notes.push('Remove leading zeros from the numbers (010 is not 10).')
    else if (text.includes('%')) notes.push('Remove the zone id (the part after "%").')
    else notes.push('This is not a valid IPv4 or IPv6 address.')
    return advice({ level: 'error' })
  }

  const klass = canon.family === 4 ? classifyV4(parseIpv4(canon.canonical) ) : classifyV6(canon.groups )
  const info = CLASS_ADVICE[klass]
  if (canon.canonical !== text) notes.push(`Wails will store it as ${canon.canonical}.`)
  notes.push(info.note)
  if (canon.family === 6 && klass === 'public') notes.push('IPv6: the pin only matches if your server really connects out over IPv6. Use the exact address Wails printed.')
  notes.push('Owners can change the pinned IP only once every 7 days, so check it before saving.')
  return advice({ level: info.level, canonical: canon.canonical, family: canon.family, klass })
}
