// The environment contract of the deployed services: what the code reads, what the compose file hands to each container, and
// what `.env.production.example` tells the operator to set. Six rules find the places where those three disagree.
import type { Compose, Service } from './compose.ts'
import type { DockerEnv } from './dockerfile.ts'
import type { DotenvEntry } from './dotenv.ts'
import { mentionedIn, scanReads } from './reads.ts'
import type { EnvRead } from './reads.ts'
import type { Evidence, Repo } from './repo.ts'
import { evidenceFor } from './repo.ts'

export type Severity = 'error' | 'warn' | 'info'
export interface Finding { rule: string; severity: Severity; service: string; name: string; message: string; evidence: Evidence[] }

export interface ServiceSpec {
  name: string
  sources: string[]
  /** Where the container's environment comes from: the compose file, or (for a process run by hand) a documented .env file. */
  provider: 'compose' | 'envfile'
  dockerfile?: string
  envFile?: string
  /** Files in which variables arrive as `env.NAME` (a parameter that defaults to process.env). */
  paramFiles?: string[]
  /** The service runs Prisma, which reads the variables named in schema.prisma. */
  prisma?: boolean
}

export const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs']
export const PATHS = {
  compose: 'Panel/docker-compose.prod.yml',
  example: 'Panel/.env.production.example',
  schema: 'Panel/packages/database/prisma/schema.prisma',
  deploy: 'dist/Panel/deploy-remote.sh',
}

/** The workspace packages both Express services import (their scripts folders are tooling and not scanned). */
const PACKAGE_SOURCES = ['Panel/packages/database/src', 'Panel/packages/crypto/src', 'Panel/packages/types/src']

export const SERVICES: ServiceSpec[] = [
  { name: 'server', sources: ['Panel/apps/server/src', ...PACKAGE_SOURCES], provider: 'compose', dockerfile: 'Panel/apps/server/Dockerfile', prisma: true },
  { name: 'ingress-api', sources: ['Panel/apps/ingress-api/src', ...PACKAGE_SOURCES], provider: 'compose', dockerfile: 'Panel/apps/ingress-api/Dockerfile', prisma: true },
  { name: 'web', sources: ['Panel/apps/web/app', 'Panel/apps/web/components', 'Panel/apps/web/lib'], provider: 'compose', dockerfile: 'Panel/apps/web/Dockerfile' },
  { name: 'discord-bot', sources: ['discord-bot/src'], provider: 'envfile', envFile: 'discord-bot/.env.example', paramFiles: ['discord-bot/src/config.js'] },
]

/** Variables the platform provides to every process, or that only tests and tooling read. */
export const LIBRARY_ENV: Record<string, string> = {
  BETTER_AUTH_URL: 'read by the sign-in library itself',
  BETTER_AUTH_SECRET: 'read by the sign-in library itself',
}

/** Bare reads whose value is checked right after, with a constant to fall back on (reviewed by reading the line named). */
export const DOWNSTREAM_DEFAULT: Record<string, string> = {
  EVIDENCE_UPLOAD_BUDGET_BYTES_PER_HOUR: 'ingress-api/src/evidence-budget.ts:8 uses 1 GiB unless the value is a positive integer',
}

export const PLATFORM = new Set(['CI', 'TZ', 'HOME', 'PATH', 'NODE_OPTIONS', 'NEXT_RUNTIME', 'NODE_TEST_CONTEXT', 'VITEST'])

/** The variables Prisma reads through `env("NAME")` in schema.prisma. */
export function prismaEnvIn(text: string): string[] {
  return [...new Set([...text.matchAll(/\benv\(\s*"([A-Z][A-Z0-9_]*)"\s*\)/g)].map((m) => m[1]))]
}

export interface ContractInput {
  repo: Repo
  compose: Compose
  example: DotenvEntry[]
  botExample: DotenvEntry[]
  dockerfiles: Record<string, DockerEnv>
}

interface Provided { names: Set<string>; source: (name: string) => string }

/** A fallback that is a value, as opposed to one that only turns the feature off. */
const EMPTY_FALLBACKS = new Set(['""', "''", '``', 'null', 'undefined', 'false', '0'])
export const hasRealDefault = (reads: EnvRead[]): boolean => reads.length > 0 && reads.every((r) => r.fallback !== null && !EMPTY_FALLBACKS.has(r.fallback))

function composeProvided(service: Service | undefined, docker: DockerEnv | undefined): Provided {
  const names = new Set<string>([...Object.keys(service?.environment ?? {}), ...Object.keys(docker?.env ?? {}), ...(docker?.args ?? []).filter((a) => a in (service?.buildArgs ?? {}))])
  return { names, source: (name) => (service && name in service.environment ? 'compose environment' : service && name in service.buildArgs ? 'build arg' : 'Dockerfile ENV') }
}

export interface InventoryRow { service: string; name: string; reads: number; forms: string[]; providedBy: string; documented: boolean }

/** Every variable a service reads or is given, with what reads it, who provides it and whether the example documents it. */
export function inventory(input: ContractInput): InventoryRow[] {
  const { repo, compose, example, botExample, dockerfiles } = input
  const exampleNames = new Set(example.map((e) => e.name))
  const botNames = new Set(botExample.map((e) => e.name))
  const prisma = prismaEnvIn(repo.read(PATHS.schema) ?? '')
  const rows: InventoryRow[] = []
  for (const spec of SERVICES) {
    const reads = scanReads(repo, spec.sources, EXTENSIONS, spec.paramFiles).filter((r) => r.name !== '<computed>')
    const names = new Set(reads.map((r) => r.name))
    if (spec.prisma) for (const name of prisma) names.add(name)
    const provided = spec.provider === 'compose' ? composeProvided(compose.services[spec.name], spec.dockerfile ? dockerfiles[spec.dockerfile] : undefined) : { names: botNames, source: () => spec.envFile ?? '.env' }
    for (const name of provided.names) names.add(name)
    for (const name of [...names].sort()) {
      const mine = reads.filter((r) => r.name === name)
      rows.push({
        service: spec.name, name, reads: mine.length + (spec.prisma && prisma.includes(name) ? 1 : 0),
        forms: [...new Set(mine.map((r) => r.form))].sort(),
        providedBy: provided.names.has(name) ? provided.source(name) : PLATFORM.has(name) ? 'platform' : name in LIBRARY_ENV ? 'library' : '—',
        documented: spec.provider === 'compose' ? exampleNames.has(name) : botNames.has(name),
      })
    }
  }
  return rows
}

export function checkContract(input: ContractInput): Finding[] {
  const { repo, compose, example, botExample, dockerfiles } = input
  const out: Finding[] = []
  const exampleNames = new Set(example.map((e) => e.name))
  const activeExample = example.filter((e) => !e.commented)
  const find = (finding: Finding) => out.push(finding)
  const exampleEvidence = (name: string): Evidence[] => {
    const entry = example.find((e) => e.name === name)
    return entry ? [{ file: PATHS.example, line: entry.line, text: `${entry.commented ? '# ' : ''}${entry.name}=${entry.value}`.slice(0, 160) }] : []
  }

  const schemaText = repo.read(PATHS.schema) ?? ''
  const prisma = prismaEnvIn(schemaText)

  for (const spec of SERVICES) {
    let reads: EnvRead[] = scanReads(repo, spec.sources, EXTENSIONS, spec.paramFiles)
    if (spec.prisma) {
      const fromPrisma = prisma.map((name) => {
        const at = evidenceFor(PATHS.schema, schemaText, new RegExp(`\\benv\\(\\s*"${name}"`))!
        return { name, form: 'bare' as const, file: at.file, line: at.line, text: at.text, fallback: null }
      })
      reads = [...reads, ...fromPrisma]
    }
    const byName = new Map<string, EnvRead[]>()
    for (const r of reads) if (r.name !== '<computed>') byName.set(r.name, [...(byName.get(r.name) ?? []), r])

    let provided: Provided
    if (spec.provider === 'compose') provided = composeProvided(compose.services[spec.name], spec.dockerfile ? dockerfiles[spec.dockerfile] : undefined)
    else provided = { names: new Set(botExample.map((e) => e.name)), source: () => spec.envFile ?? '.env' }

    // E1: read, but nothing ever sets it
    for (const [name, list] of byName) {
      if (provided.names.has(name) || PLATFORM.has(name)) continue
      if (name in LIBRARY_ENV) continue
      const real = hasRealDefault(list) || name in DOWNSTREAM_DEFAULT
      const where = list[0]
      if (spec.provider === 'envfile') {
        find({ rule: 'E1', severity: 'warn', service: spec.name, name, message: `read in ${where.file}:${where.line} and not in ${spec.envFile}: nobody setting up the bot is told about it`, evidence: [{ file: where.file, line: where.line, text: where.text }] })
      } else {
        const documented = exampleNames.has(name)
        find({
          rule: 'E1', severity: documented && !real ? 'error' : documented || !real ? 'warn' : 'info', service: spec.name, name,
          message: `${spec.name} reads ${name} (${where.file}:${where.line}) and the compose file never passes it${documented ? `; ${PATHS.example} tells the operator to set it, so a value there cannot take effect${real ? ' (the code has a default, which is all production gets)' : ''}` : real ? '; only the default in the code is possible in production' : '; without it the feature the read belongs to is off or broken'}`,
          evidence: [{ file: where.file, line: where.line, text: where.text }, ...exampleEvidence(name)],
        })
      }
    }

    // E4: passed, but the code of the service never mentions it
    if (spec.provider === 'compose') {
      const service = compose.services[spec.name]
      for (const name of Object.keys(service?.environment ?? {})) {
        if (byName.has(name) || PLATFORM.has(name) || name in LIBRARY_ENV) continue
        if (mentionedIn(repo, spec.sources, EXTENSIONS, name)) continue
        find({ rule: 'E4', severity: 'info', service: spec.name, name, message: `the compose file passes ${name} to ${spec.name} and nothing in its source names it`, evidence: [] })
      }
    }

    // E5: the empty string beats a `??` fallback
    if (spec.provider === 'compose') {
      const service = compose.services[spec.name]
      for (const [name, value] of Object.entries(service?.environment ?? {})) {
        const only = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value)
        const read = (byName.get(name) ?? []).find((r) => r.form === 'nullish-default' && hasRealDefault([r]))
        if (only && read) {
          find({ rule: 'E5', severity: 'warn', service: spec.name, name, message: `${name}: ${value} is passed without a default, and ${read.file}:${read.line} falls back with \`??\`: an unset ${only[1]} arrives as an empty string and the fallback (${read.fallback}) is never used`, evidence: [{ file: read.file, line: read.line, text: read.text }] })
        }
      }
    }
  }

  // E2: the compose file substitutes a variable the example does not document
  const seen = new Set<string>()
  for (const service of Object.values(compose.services)) {
    for (const ref of service.references) {
      if (exampleNames.has(ref.name) || seen.has(ref.name)) continue
      seen.add(ref.name)
      find({ rule: 'E2', severity: ref.form === 'default' ? 'info' : 'warn', service: service.name, name: ref.name, message: `${PATHS.compose}:${ref.line} substitutes \${${ref.name}}${ref.form === 'default' ? ' (with a default)' : ''} and ${PATHS.example} does not list it`, evidence: [{ file: PATHS.compose, line: ref.line, text: `\${${ref.name}}` }] })
    }
  }

  // E3: the example documents a variable that nothing consumes
  const consumed = new Set<string>()
  for (const service of Object.values(compose.services)) for (const ref of service.references) consumed.add(ref.name)
  const deploy = repo.read(PATHS.deploy) ?? ''
  for (const entry of activeExample) {
    if (consumed.has(entry.name)) continue
    if (new RegExp(`(?<![A-Za-z0-9_])${entry.name}(?![A-Za-z0-9_])`).test(deploy)) continue
    const fixed = Object.values(compose.services).filter((s) => entry.name in s.environment || entry.name in s.buildArgs).map((s) => s.name)
    find({ rule: 'E3', severity: 'warn', service: '(example)', name: entry.name, message: `${PATHS.example}:${entry.line} lists ${entry.name} and nothing substitutes it: no \${${entry.name}} in the compose file, no mention in the deploy script${fixed.length ? `; the compose file sets ${entry.name} for ${fixed.join(', ')} to a fixed value` : ''}`, evidence: exampleEvidence(entry.name) })
  }

  const order: Record<Severity, number> = { error: 0, warn: 1, info: 2 }
  return out.sort((a, b) => order[a.severity] - order[b.severity] || a.rule.localeCompare(b.rule) || a.service.localeCompare(b.service) || a.name.localeCompare(b.name))
}
