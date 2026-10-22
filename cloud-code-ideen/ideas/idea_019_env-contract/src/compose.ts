// The part of a Docker Compose file that decides what a container sees as environment: `environment:` (map or list),
// `build.args`, `env_file` and the `${VAR}` references anywhere in the service. Not a YAML parser: it reads the indentation
// style of docker-compose.prod.yml (two spaces, plain scalars, block lists) and says in `notes` when a line is something it
// does not understand, so that an unreadable line is a visible gap and not a missing variable.

export interface Reference { name: string; form: 'plain' | 'default' | 'required'; fallback: string | null }
export interface Service {
  name: string
  environment: Record<string, string>
  buildArgs: Record<string, string>
  envFile: string[]
  /** Every `${VAR}` reference in the service block, with the line it is on. */
  references: (Reference & { line: number })[]
}
export interface Compose { services: Record<string, Service>; notes: string[] }

const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?-)([^}]*)|(:?\?)([^}]*))?\}/g

export function referencesIn(text: string): Reference[] {
  const out: Reference[] = []
  for (const m of text.matchAll(REFERENCE)) {
    if (m[2] !== undefined) out.push({ name: m[1], form: 'default', fallback: m[3] })
    else if (m[4] !== undefined) out.push({ name: m[1], form: 'required', fallback: null })
    else out.push({ name: m[1], form: 'plain', fallback: null })
  }
  return out
}

/** A scalar with its quotes and a trailing ` # comment` taken off. */
export function scalar(text: string): string {
  let value = text.trim()
  const quote = value[0] === '"' || value[0] === "'" ? value[0] : null
  if (quote) {
    const end = value.indexOf(quote, 1)
    return end > 0 ? value.slice(1, end) : value.slice(1)
  }
  const hash = value.search(/\s#/)
  if (hash >= 0) value = value.slice(0, hash)
  return value.trim()
}

const indentOf = (line: string) => line.length - line.trimStart().length
const blank = (line: string) => line.trim() === '' || line.trim().startsWith('#')

export function parseCompose(text: string): Compose {
  const lines = text.split(/\r?\n/)
  const notes: string[] = []
  const services: Record<string, Service> = {}
  const start = lines.findIndex((l) => /^services:\s*$/.test(l))
  if (start < 0) return { services, notes: ['no `services:` block found'] }
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) if (!blank(lines[i]) && indentOf(lines[i]) === 0) { end = i; break }

  let current: Service | null = null
  let serviceStart = start + 1
  const closeService = (stop: number) => {
    if (!current) return
    readService(lines, serviceStart, stop, current, notes)
    services[current.name] = current
  }
  for (let i = start + 1; i < end; i++) {
    const line = lines[i]
    if (blank(line)) continue
    const m = /^ {2}([A-Za-z0-9_.-]+):\s*(?:#.*)?$/.exec(line)
    if (m) {
      closeService(i)
      current = { name: m[1], environment: {}, buildArgs: {}, envFile: [], references: [] }
      serviceStart = i + 1
    }
  }
  closeService(end)
  return { services, notes }
}

function readService(lines: string[], from: number, to: number, service: Service, notes: string[]): void {
  for (let i = from; i < to; i++) {
    for (const ref of referencesIn(lines[i].replace(/\s+#.*$/, ''))) service.references.push({ ...ref, line: i + 1 })
  }
  for (let i = from; i < to; i++) {
    const line = lines[i]
    if (blank(line)) continue
    const code = line.replace(/\s+#.*$/, '')
    const key = /^ {4}([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(code)
    if (!key) continue
    if (key[1] === 'environment') readEnvironment(lines, i + 1, to, service, notes, key[2])
    else if (key[1] === 'build') readBuild(lines, i + 1, to, service, notes)
    else if (key[1] === 'env_file') readEnvFile(lines, i + 1, to, service, key[2])
  }
}

function block(lines: string[], from: number, to: number, minIndent: number): [number, number] {
  let last = from - 1
  for (let i = from; i < to; i++) {
    if (blank(lines[i])) continue
    if (indentOf(lines[i]) < minIndent) break
    last = i
  }
  return [from, last]
}

function readEnvironment(lines: string[], from: number, to: number, service: Service, notes: string[], inline: string): void {
  const [a, b] = block(lines, from, to, 6)
  if (inline.trim() !== '') notes.push(`${service.name}: environment is written inline and is not read`)
  for (let i = a; i <= b; i++) {
    if (blank(lines[i])) continue
    const text = lines[i].trim()
    const item = /^-\s*([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$/.exec(text)
    const pair = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(text)
    if (item) service.environment[item[1]] = scalar(item[2] ?? '')
    else if (pair) service.environment[pair[1]] = scalar(pair[2])
    else notes.push(`${service.name}: line ${i + 1} of the environment block is not understood: ${text.slice(0, 60)}`)
  }
}

function readBuild(lines: string[], from: number, to: number, service: Service, notes: string[]): void {
  const [a, b] = block(lines, from, to, 6)
  for (let i = a; i <= b; i++) {
    if (!/^ {6}args:\s*(?:#.*)?$/.test(lines[i])) continue
    const [c, d] = block(lines, i + 1, to, 8)
    for (let j = c; j <= d; j++) {
      if (blank(lines[j])) continue
      const text = lines[j].trim()
      const pair = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(text)
      const item = /^-\s*([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$/.exec(text)
      if (pair) service.buildArgs[pair[1]] = scalar(pair[2])
      else if (item) service.buildArgs[item[1]] = scalar(item[2] ?? '')
      else notes.push(`${service.name}: line ${j + 1} of build.args is not understood: ${text.slice(0, 60)}`)
    }
  }
}

function readEnvFile(lines: string[], from: number, to: number, service: Service, inline: string): void {
  if (inline.trim() !== '') {
    for (const part of inline.replace(/[[\]]/g, '').split(',')) if (scalar(part)) service.envFile.push(scalar(part))
  } else {
    const [a, b] = block(lines, from, to, 6)
    for (let i = a; i <= b; i++) {
      const m = /^-\s*(.*)$/.exec(lines[i].trim())
      if (m) service.envFile.push(scalar(m[1]))
    }
  }
}
