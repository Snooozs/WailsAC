// What the code does, as far as a sentence of the privacy policy can be held against it. Every check reads source files
// through a Repo and answers with one of three verdicts:
//   holds       the code does what the sentence says (or the sentence is more cautious than the code)
//   gap         the code stores, sends or keeps something the sentences do not say, or something they say it does not
//   unreadable  the code a check looks at has moved: a file is gone or its anchor no longer matches. The answer is "ask a
//               person", never "fine".
// A gap closes by itself when the text starts to say the thing (each gap check looks at the policy text too).
import type { Evidence, Repo } from './repo.ts'
import { evidenceFor } from './repo.ts'
import type { Item } from './privacy.ts'
import { textOf } from './privacy.ts'
import { hostsIn, scanHosts } from './hosts.ts'
import { attrOf, fieldNames, hasRelationAttribute, missingFields, modelNamed, parseSchema, relations } from './schema.ts'
import type { PrismaSchema } from './schema.ts'
import { HOSTS } from './hosts-table.ts'

export type Verdict = 'holds' | 'gap' | 'unreadable'
export interface CheckResult { verdict: Verdict; facts: string[]; evidence: Evidence[] }
export interface Ctx { repo: Repo; items: Item[] }
export interface Check { id: string; items: string[]; summary: string; run(ctx: Ctx): CheckResult }

class Unreadable extends Error {}

export const PATHS = {
  schema: 'Panel/packages/database/prisma/schema.prisma',
  auth: 'Panel/apps/server/src/auth.ts',
  csp: 'Panel/apps/web/lib/content-security-policy.ts',
  globeStore: 'Panel/apps/ingress-api/src/globe-store.ts',
  globeTypes: 'Panel/packages/types/src/globe.ts',
  globeRoute: 'Panel/apps/server/src/routes/globe.ts',
  maintenance: 'Panel/apps/ingress-api/src/maintenance.ts',
  handlers: 'Panel/apps/ingress-api/src/handlers.ts',
  bansRoute: 'Panel/apps/server/src/routes/bans.ts',
  vpn: 'Panel/apps/ingress-api/src/lib/vpn-check.ts',
  botConfig: 'discord-bot/src/config.js',
  botAi: 'discord-bot/src/ai-support-service.js',
}
const SERVER_DIRS = ['Panel/apps/server/src', 'Panel/apps/ingress-api/src', 'discord-bot/src']
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs']

const file = (ctx: Ctx, path: string): string => {
  const text = ctx.repo.read(path)
  if (text === null) throw new Unreadable(`${path} cannot be read`)
  return text
}
const anchor = (ctx: Ctx, path: string, pattern: RegExp, what: string): Evidence => {
  const evidence = evidenceFor(path, file(ctx, path), pattern)
  if (!evidence) throw new Unreadable(`${path}: ${what} not found`)
  return evidence
}
const schemaOf = (ctx: Ctx): PrismaSchema => {
  const schema = parseSchema(file(ctx, PATHS.schema))
  if (schema.errors.length) throw new Unreadable(`schema.prisma cannot be read (${schema.errors[0].message})`)
  return schema
}
const model = (schema: PrismaSchema, name: string) => {
  const found = modelNamed(schema, name)
  if (!found) throw new Unreadable(`schema.prisma has no model ${name}`)
  return found
}
const needFields = (schema: PrismaSchema, name: string, fields: string[]) => {
  const missing = missingFields(model(schema, name), fields)
  if (missing.length) throw new Unreadable(`${name} has no ${missing.join(', ')} any more`)
}
const say = (ctx: Ctx, pattern: RegExp, ...selectors: string[]): boolean => pattern.test(textOf(ctx.items, ...selectors))
/** The product of the numbers in `24 * 60 * 60`, `15 * 60_000`, `90 * 86_400_000`. */
const product = (expression: string): number => expression.split('*').reduce((n, part) => n * Number(part.trim().replace(/_/g, '')), 1)
const constant = (ctx: Ctx, path: string, name: string): { value: number; evidence: Evidence } => {
  const text = file(ctx, path)
  const m = new RegExp(`(?<![A-Za-z0-9_])${name}\\s*=\\s*([0-9_ *]+)`).exec(text)
  if (!m) throw new Unreadable(`${path}: ${name} not found`)
  return { value: product(m[1]), evidence: evidenceFor(path, text, new RegExp(`(?<![A-Za-z0-9_])${name}\\s*=`))! }
}
const result = (verdict: Verdict, facts: string[], evidence: Evidence[] = []): CheckResult => ({ verdict, facts, evidence })

export const CHECKS: Check[] = [
  {
    id: 'login-discord-only', items: ['3.1'], summary: 'The only way to sign in is Discord',
    run(ctx) {
      const auth = file(ctx, PATHS.auth)
      const enabledNow = evidenceFor(PATHS.auth, auth, /emailAndPassword:\s*\{\s*enabled:\s*true/)
      if (enabledNow) return result('gap', ['email and password sign-in is switched on'], [enabledNow])
      const disabled = anchor(ctx, PATHS.auth, /emailAndPassword:\s*\{\s*enabled:\s*false/, 'email and password sign-in switched off')
      const start = auth.indexOf('socialProviders')
      const end = auth.indexOf('plugins:')
      if (start < 0 || end < start) throw new Unreadable(`${PATHS.auth}: socialProviders block not found`)
      const block = auth.slice(start, end)
      const others = ['github', 'google', 'twitter', 'apple', 'microsoft', 'facebook', 'twitch', 'steam', 'gitlab', 'spotify'].filter((p) => new RegExp(`\\b${p}\\s*:`).test(block))
      const facts = ['email and password sign-in is switched off', others.length ? `other sign-in providers: ${others.join(', ')}` : 'one social provider block, Discord']
      return result(others.length || !/\bdiscord\s*:/.test(block) ? 'gap' : 'holds', facts, [disabled])
    },
  },
  {
    id: 'no-password-storage', items: ['3.1'], summary: '"We have no passwords"',
    run(ctx) {
      const schema = schemaOf(ctx)
      if (!fieldNames(model(schema, 'Account')).includes('password')) return result('holds', ['Account has no password column'])
      const verify = evidenceFor(PATHS.auth, file(ctx, PATHS.auth), /password:\s*\{\s*hash:/)
      const column = evidenceFor(PATHS.schema, file(ctx, PATHS.schema), /^\s*password\s+String\?/m)
      const evidence = [column, verify].filter((e): e is Evidence => e !== null)
      const claimed = say(ctx, /no passwords/i, '3.1')
      if (!verify || !claimed) return result('holds', ['no code path verifies a stored password' + (claimed ? '' : ', or the text no longer says "no passwords"')], evidence)
      return result('gap', [
        'Account.password exists and auth.ts verifies stored password hashes (for two-factor, "stored before the Discord-only switch")',
        'whether any such rows exist cannot be seen from the code',
      ], evidence)
    },
  },
  {
    id: 'profile-fields', items: ['3.2'], summary: 'Discord link, username, display name, email and avatar are stored and refreshed at login',
    run(ctx) {
      const schema = schemaOf(ctx)
      needFields(schema, 'User', ['username', 'email', 'name', 'image'])
      needFields(schema, 'Account', ['accountId', 'providerId'])
      const refresh = anchor(ctx, PATHS.auth, /overrideUserInfoOnSignIn:\s*true/, 'profile refresh at every sign-in')
      return result('holds', ['User holds username, email, name and image; Account holds the provider link; the profile is overwritten at every sign-in'], [refresh])
    },
  },
  {
    id: 'oauth-tokens-stored', items: ['3.2'], summary: 'Discord access and refresh tokens are not among the stored profile fields',
    run(ctx) {
      const schema = schemaOf(ctx)
      const columns = ['accessToken', 'refreshToken', 'idToken', 'scope'].filter((c) => fieldNames(modelNamed(schema, 'Account')).includes(c))
      if (!columns.length) return result('holds', ['Account stores no OAuth tokens'])
      const used: Evidence[] = []
      for (const path of ctx.repo.list('Panel/apps/server/src', SOURCE_EXTENSIONS)) {
        const e = evidenceFor(path, ctx.repo.read(path) ?? '', /\b(accessToken|refreshToken)\b/)
        if (e && path !== PATHS.auth) used.push(e)
      }
      const encrypted = /encryptOAuthTokens/.test(file(ctx, PATHS.auth))
      const facts = [`Account stores ${columns.join(', ')}`, used.length ? `code that handles the tokens: ${used.map((e) => e.file).join(', ')}` : 'no code reads the tokens', encrypted ? 'token encryption is configured' : 'auth.ts does not configure token encryption']
      const listed = say(ctx, /token/i, '3.2')
      return result(listed ? 'holds' : 'gap', facts, [evidenceFor(PATHS.schema, file(ctx, PATHS.schema), /^\s*accessToken\s/m), ...used.slice(0, 2)].filter((e): e is Evidence => e !== null))
    },
  },
  {
    id: 'guild-join-scope', items: ['3.3'], summary: 'Sign-in asks Discord for permission to add the user to the Wails server',
    run(ctx) {
      const scope = anchor(ctx, PATHS.auth, /scope:\s*\[\s*"guilds\.join"\s*\]/, 'the guilds.join scope')
      return result('holds', ['the sign-in requests the guilds.join scope'], [scope])
    },
  },
  {
    id: 'session-no-ip-ua', items: ['3.4'], summary: 'No IP address or browser details in the login session',
    run(ctx) {
      const schema = schemaOf(ctx)
      const columns = ['ipAddress', 'userAgent'].filter((c) => fieldNames(modelNamed(schema, 'Session')).includes(c))
      const hooks = anchor(ctx, PATHS.auth, /databaseHooks:/, 'database hooks')
      const nulled = evidenceFor(PATHS.auth, file(ctx, PATHS.auth), /session:\s*\{\s*create:\s*\{\s*async before[\s\S]{0,800}?ipAddress:\s*null,\s*userAgent:\s*null/)
      if (!columns.length) return result('holds', ['Session has no IP or browser column'], [hooks])
      if (nulled) return result('holds', [`Session has ${columns.join(' and ')} columns; a hook empties both when a session is created`], [nulled])
      return result('gap', [`Session has ${columns.join(' and ')} columns and no hook empties them at creation`], [hooks])
    },
  },
  {
    id: 'twofactor-secret', items: ['3.5'], summary: 'A two-factor secret is stored when the user turns it on',
    run(ctx) {
      const schema = schemaOf(ctx)
      needFields(schema, 'TwoFactor', ['secret'])
      const backup = fieldNames(modelNamed(schema, 'TwoFactor')).includes('backupCodes')
      return result('holds', ['TwoFactor.secret is stored' + (backup ? ', and backupCodes next to it' : '')], [evidenceFor(PATHS.schema, file(ctx, PATHS.schema), /^\s*secret\s+String/m)].filter((e): e is Evidence => e !== null))
    },
  },
  {
    id: 'audit-with-ip-ua', items: ['3.6'], summary: 'The audit log keeps time, account, IP address and browser details, and survives deletions',
    run(ctx) {
      const schema = schemaOf(ctx)
      needFields(schema, 'AuditEvent', ['actorId', 'actorName', 'ipAddress', 'userAgent', 'createdAt'])
      const audit = model(schema, 'AuditEvent')
      const linked = hasRelationAttribute(audit)
      return result(linked ? 'gap' : 'holds', [linked ? 'AuditEvent has a relation, so a deletion can reach it' : 'AuditEvent has no relation to User or License, so no deletion reaches it'], [evidenceFor(PATHS.schema, file(ctx, PATHS.schema), /^model AuditEvent/m)].filter((e): e is Evidence => e !== null))
    },
  },
  {
    id: 'license-fields', items: ['4.1', '4.2'], summary: 'Server IP, name, settings, members and permissions; connection status, version and health',
    run(ctx) {
      const schema = schemaOf(ctx)
      needFields(schema, 'License', ['serverIp', 'serverName', 'settings'])
      needFields(schema, 'Member', ['permissions'])
      needFields(schema, 'ServerInfo', ['isOnline', 'version', 'health'])
      return result('holds', ['License, Member and ServerInfo carry the fields the two sentences name'])
    },
  },
  {
    id: 'identifier-types', items: ['5.1'], summary: 'The identifiers a player brings: Rockstar licence, Steam, FiveM, Discord, Xbox/Live, IP, hardware',
    run(ctx) {
      const schema = schemaOf(ctx)
      const e = schema.enums.find((x) => x.name === 'IdentifierType')
      if (!e) throw new Unreadable('schema.prisma has no enum IdentifierType')
      const names = e.values.map((v) => v.name)
      const missing = ['STEAM', 'DISCORD', 'LICENSE', 'FIVEM', 'XBL', 'LIVE', 'IP', 'HWID'].filter((n) => !names.includes(n))
      if (missing.length) return result('gap', [`the text names identifiers the schema cannot hold: ${missing.join(', ')}`])
      const extra = names.filter((n) => !['STEAM', 'DISCORD', 'LICENSE', 'FIVEM', 'XBL', 'LIVE', 'IP', 'HWID'].includes(n))
      return result('holds', ['all eight identifier kinds the sentence names exist' + (extra.length ? `; also ${extra.join(', ')}` : '')])
    },
  },
  {
    id: 'player-history-fields', items: ['5.2'], summary: 'Join and leave times, play time, ban records and log lines naming the player',
    run(ctx) {
      const schema = schemaOf(ctx)
      needFields(schema, 'PlayerSession', ['joinedAt', 'leftAt', 'durationSeconds'])
      needFields(schema, 'Player', ['playTimeSeconds', 'playerName'])
      needFields(schema, 'Ban', ['reason', 'detectionType', 'bannedBy', 'bannedAt'])
      needFields(schema, 'ServerLog', ['playerName', 'message'])
      return result('holds', ['PlayerSession, Player, Ban and ServerLog carry the fields the sentence names'])
    },
  },
  {
    id: 'live-values-redis-only', items: ['5.3'], summary: 'Live position, health, ping and status are held for seconds and not written to the database',
    run(ctx) {
      const ttl = constant(ctx, PATHS.handlers, 'LIVE_PLAYERS_TTL_SECONDS')
      const set = anchor(ctx, PATHS.handlers, /redis\.set\(livePlayersKey\(license\.id\),\s*snapshotJson,\s*"EX",\s*LIVE_PLAYERS_TTL_SECONDS\)/, 'the live snapshot written with an expiry')
      const schema = schemaOf(ctx)
      const stored = ['Player', 'PlayerSession', 'PlayerIdentifier'].flatMap((m) => fieldNames(modelNamed(schema, m)).filter((f) => /health|ping|position|coord|heading|armor|armour/i.test(f)).map((f) => `${m}.${f}`))
      if (stored.length) return result('gap', [`columns that could hold live values: ${stored.join(', ')}`], [set])
      return result(ttl.value <= 60 ? 'holds' : 'gap', [`the live snapshot lives ${ttl.value} seconds in Redis; the player tables have no position, health or ping column`], [set, ttl.evidence])
    },
  },
  {
    id: 'geo-no-ip', items: ['5.4'], summary: 'Only country and a blurred position are kept for the map; the IP is not stored for it',
    run(ctx) {
      const type = anchor(ctx, PATHS.globeTypes, /export type GlobeGeoRecord = \{([^}]*)\}/, 'the stored record type')
      const m = /export type GlobeGeoRecord = \{([^}]*)\}/.exec(file(ctx, PATHS.globeTypes))!
      const keys = m[1].split(';').map((part) => part.split(':')[0].trim()).filter(Boolean)
      const write = anchor(ctx, PATHS.globeStore, /hset\(geoKey,\s*playerLicense,\s*JSON\.stringify\(record\)\)/, 'the record written to Redis')
      const extra = keys.filter((k) => !['c', 'la', 'lo', 't'].includes(k))
      if (extra.length) return result('gap', [`the stored record has fields beyond country, position and time: ${extra.join(', ')}`], [type, write])
      return result('holds', [`the stored record is { ${keys.join(', ')} }: country, blurred latitude and longitude, time`], [type, write])
    },
  },
  {
    id: 'geo-retention', items: ['5.4'], summary: 'The map position is kept while the player is online and for 15 minutes after joining',
    run(ctx) {
      const stored = constant(ctx, PATHS.globeStore, 'GEO_HASH_TTL_SECONDS')
      const window = constant(ctx, PATHS.globeTypes, 'GLOBE_RECENT_JOIN_WINDOW_MS')
      const refreshed = anchor(ctx, PATHS.globeStore, /redis\.expire\(geoKey,\s*GEO_HASH_TTL_SECONDS\)/, 'the expiry set on every write')
      const pruned = anchor(ctx, PATHS.globeRoute, /void pruneStaleGeo\(/, 'pruning when the map is read')
      const hours = stored.value / 3600
      const minutes = window.value / 60_000
      const facts = [
        `the map shows a player only while online or ${minutes} minutes after the join`,
        `the stored record expires ${hours} hours after the last write for any player of that server (the expiry is on the whole hash)`,
        'older records are removed earlier only when somebody opens the map page',
      ]
      const says = say(ctx, /\b(24|twenty-four)\b|hours|a day/i, '5.4')
      return result(hours * 60 > minutes && !says ? 'gap' : 'holds', facts, [stored.evidence, window.evidence, refreshed, pruned])
    },
  },
  {
    id: 'vpn-lookup', items: ['5.5'], summary: 'The IP of a joining player is checked against ipinfo.app, and the answer is shown to staff',
    run(ctx) {
      const endpoint = anchor(ctx, PATHS.vpn, /https:\/\/blackbox\.ipinfo\.app\/lookup\//, 'the lookup address')
      const cache = constant(ctx, PATHS.globeStore, 'VPN_CACHE_TTL_SECONDS')
      return result('holds', [`the player's IP goes to blackbox.ipinfo.app; an answer is cached ${cache.value / 3600} hours under a SHA-256 digest of the address (so fewer sends than "every time", plus a digest the text does not mention)`], [endpoint, cache.evidence])
    },
  },
  {
    id: 'evidence-deleted-on-unban', items: ['8.2'], summary: 'Ban evidence is deleted when the ban is lifted',
    run(ctx) {
      const handlers = file(ctx, PATHS.handlers)
      const start = handlers.indexOf('export async function handleUnban')
      if (start < 0) throw new Unreadable(`${PATHS.handlers}: handleUnban not found`)
      const body = handlers.slice(start, start + 2600)
      const del = body.indexOf('deleteEvidenceCapture(')
      const revoke = body.search(/data:\s*\{\s*revokedAt/)
      const route = file(ctx, PATHS.bansRoute)
      const routeStart = route.indexOf('bansRouter.delete(')
      if (routeStart < 0) throw new Unreadable(`${PATHS.bansRoute}: the ban delete route not found`)
      const routeBody = route.slice(routeStart, routeStart + 1800)
      const routeDel = routeBody.indexOf('method: "DELETE"')
      const routeRevoke = routeBody.indexOf('revokedAt: new Date()')
      if (del < 0 || revoke < 0 || routeDel < 0 || routeRevoke < 0) throw new Unreadable('the order of evidence deletion and revocation cannot be read any more')
      const evidence = [evidenceFor(PATHS.handlers, handlers, /await deleteEvidenceCapture\(/), evidenceFor(PATHS.bansRoute, route, /method:\s*"DELETE"/)].filter((e): e is Evidence => e !== null)
      const ordered = del < revoke && routeDel < routeRevoke
      return result(ordered ? 'holds' : 'gap', [ordered ? 'both the console command (ingress) and the panel route delete the evidence first and revoke the ban only if that worked' : 'a ban can be revoked before its evidence is deleted'], evidence)
    },
  },
  {
    id: 'revoked-bans-kept', items: ['8.2'], summary: '"Ban records … are kept as long as the ban exists"',
    run(ctx) {
      const deleting: Evidence[] = []
      for (const dir of ['Panel/apps/server/src', 'Panel/apps/ingress-api/src']) {
        for (const path of ctx.repo.list(dir, SOURCE_EXTENSIONS)) {
          const e = evidenceFor(path, ctx.repo.read(path) ?? '', /\b(db|tx|prisma)\.ban\.(delete|deleteMany)\(/)
          if (e) deleting.push(e)
        }
      }
      const revoke = anchor(ctx, PATHS.bansRoute, /revokedAt:\s*new Date\(\)/, 'the soft delete of a ban')
      const stated = say(ctx, /revoked/i, '8.2')
      if (deleting.length) return result('holds', ['some code deletes ban rows'], deleting)
      return result(stated ? 'holds' : 'gap', ['a lifted ban is marked revoked, never deleted: its row and its identifier receipts (including IP identifiers) stay until the license is deleted; the text says nothing about lifted bans except for the evidence'], [revoke])
    },
  },
  {
    id: 'retention-jobs', items: ['8.1'], summary: 'Statistics and server metrics are deleted after 90 days, developer log batches after 14',
    run(ctx) {
      const metrics = constant(ctx, PATHS.maintenance, 'RETENTION_MS')
      const dev = constant(ctx, PATHS.maintenance, 'DEV_LOG_RETENTION_MS')
      anchor(ctx, PATHS.maintenance, /db\.serverMetrics\.deleteMany/, 'metrics deletion')
      anchor(ctx, PATHS.maintenance, /db\.globalStats\.deleteMany/, 'statistics deletion')
      anchor(ctx, PATHS.maintenance, /db\.devLogBatch\.deleteMany/, 'developer log deletion')
      const text = textOf(ctx.items, '8.1')
      const stated = { metrics: /metrics are deleted after (\d+) days/.exec(text), dev: /batches are deleted after (\d+) days/.exec(text) }
      if (!stated.metrics || !stated.dev) throw new Unreadable('the text no longer states both periods in the form this check reads')
      const days = (ms: number) => ms / 86_400_000
      const ok = Number(stated.metrics[1]) === days(metrics.value) && Number(stated.dev[1]) === days(dev.value)
      return result(ok ? 'holds' : 'gap', [`the code deletes metrics after ${days(metrics.value)} days and developer logs after ${days(dev.value)}; the text says ${stated.metrics[1]} and ${stated.dev[1]}`], [metrics.evidence, dev.evidence])
    },
  },
  {
    id: 'license-delete-cascades', items: ['8.3'], summary: 'Deleting a license deletes the player history and the server logs',
    run(ctx) {
      const schema = schemaOf(ctx)
      const rel = relations(schema)
      const direct = ['Player', 'PlayerSession', 'ServerLog', 'Ban', 'DevLogBatch']
      const chained: [string, string][] = [['PlayerIdentifier', 'Player'], ['BanIdentifier', 'Ban'], ['BanIdentifierAlias', 'Ban']]
      const broken: string[] = []
      for (const name of direct) if (!rel.some((r) => r.model === name && r.target === 'License' && r.onDelete === 'Cascade')) broken.push(`${name} does not cascade from License`)
      for (const [name, parent] of chained) if (!rel.some((r) => r.model === name && r.target === parent && r.onDelete === 'Cascade')) broken.push(`${name} does not cascade from ${parent}`)
      const survivors = schema.models.filter((m) => fieldNames(m).includes('licenseId') && !rel.some((r) => r.model === m.name && r.target === 'License')).map((m) => m.name)
      const unexpected = survivors.filter((n) => n !== 'AuditEvent')
      const facts = broken.length ? broken : [`${direct.length} tables cascade from License and ${chained.length} more from Player and Ban`]
      if (unexpected.length) facts.push(`tables with a licenseId and no relation: ${unexpected.join(', ')}`)
      return result(broken.length || unexpected.length ? 'gap' : 'holds', facts)
    },
  },
  {
    id: 'account-delete-leftovers', items: ['8.4'], summary: 'Account data is kept until the account is deleted',
    run(ctx) {
      const schema = schemaOf(ctx)
      const rel = relations(schema).filter((r) => r.target === 'User' && r.onDelete !== 'Cascade')
      const leftovers: string[] = []
      for (const r of rel) {
        const personal = fieldNames(modelNamed(schema, r.model)).filter((f) => /^(displayName|discordId|playerName|email|username)$/.test(f))
        if (personal.length) leftovers.push(`${r.model}: ${personal.join(', ')} ${personal.length > 1 ? 'remain' : 'remains'} when the account goes (${r.field} is set to null)`)
      }
      const redemption = fieldNames(modelNamed(schema, 'RedemptionKey')).includes('discordId') ? ['RedemptionKey.discordId remains on the row'] : []
      const transcripts = modelNamed(schema, 'TicketTranscript') ? ['TicketTranscript holds author names and message texts as plain copies, with no link to the account'] : []
      const all = [...leftovers, ...redemption.filter((r) => !leftovers.some((l) => l.startsWith('RedemptionKey'))), ...transcripts]
      const stated = say(ctx, /member|redemption|transcript|Discord ID/i, '8.4')
      return result(all.length && !stated ? 'gap' : 'holds', all.length ? all : ['everything linked to an account goes with it'])
    },
  },
  {
    id: 'legacy-support-tables', items: ['8.4'], summary: 'Tickets and chat only exist on Discord now; the panel tables hold no data nobody can reach',
    run(ctx) {
      const schema = schemaOf(ctx)
      const present = ['Ticket', 'TicketMessage', 'TicketTranscript', 'ChatMessage'].filter((n) => modelNamed(schema, n))
      if (!present.length) return result('holds', ['the panel has no ticket or chat tables'])
      const used: Evidence[] = []
      for (const dir of ['Panel/apps/server/src', 'Panel/apps/ingress-api/src', 'Panel/apps/web/app', 'Panel/apps/web/lib']) {
        for (const path of ctx.repo.list(dir, SOURCE_EXTENSIONS)) {
          const e = evidenceFor(path, ctx.repo.read(path) ?? '', /\b(db|tx|prisma)\.(ticket|ticketMessage|ticketTranscript|chatMessage)\./)
          if (e) used.push(e)
        }
      }
      if (used.length) return result('holds', [`the tables are still in use (${used[0].file})`], used)
      const stated = say(ctx, /ticket|chat/i, '8.1', '8.2', '8.3', '8.4', '8.5')
      return result(stated ? 'holds' : 'gap', [`${present.join(', ')} remain in the schema and no code reads, writes or deletes them: whatever rows exist are kept without end; the retention section does not mention them`])
    },
  },
  {
    id: 'no-third-party-scripts-fonts', items: ['2.1'], summary: 'No scripts or fonts from third parties',
    run(ctx) {
      const csp = file(ctx, PATHS.csp)
      const sources = /const scriptSources = \[([^\]]*)\]/.exec(csp)
      const fontLine = /`?"?font-src ([^"`]*)["`]/.exec(csp)
      if (!sources || !fontLine) throw new Unreadable(`${PATHS.csp}: the script-src or font-src source list not found`)
      const pushes = [...csp.matchAll(/scriptSources\.push\(([^)]*)\)/g)].map((m) => m[1])
      const external = [...hostsIn(sources[1]), ...pushes.filter((p) => /https?:|\*/.test(p))]
      const fonts = fontLine[1].trim()
      const evidence = [evidenceFor(PATHS.csp, csp, /const scriptSources/), evidenceFor(PATHS.csp, csp, /font-src/)].filter((e): e is Evidence => e !== null)
      if (external.length || fonts !== "'self' data:") return result('gap', [`script sources beyond the site itself: ${external.join(', ') || 'none'}; font-src is ${fonts}`], evidence)
      return result('holds', ['the policy for scripts allows the site and a per-response nonce, and fonts only the site and data: URLs'], evidence)
    },
  },
  {
    id: 'browser-third-party-contacts', items: ['2.3', '7.1'], summary: 'The browser is told to contact only Discord for profile pictures',
    run(ctx) {
      const csp = file(ctx, PATHS.csp)
      const hosts = hostsIn(csp)
      const unclassified = hosts.filter((h) => !HOSTS[h])
      if (unclassified.length) throw new Unreadable(`hosts without a decision in the ledger: ${unclassified.join(', ')}`)
      const unmentioned = hosts.filter((h) => (HOSTS[h].contact === 'browser' || HOSTS[h].contact === 'both') && !HOSTS[h].mention.test(textOf(ctx.items, '2.', '7.')))
      const facts = hosts.map((h) => `${h}: ${HOSTS[h].why}`)
      return result(unmentioned.length ? 'gap' : 'holds', unmentioned.length ? [`the browser may contact ${unmentioned.join(', ')} and sections 2 and 7 do not name them`, ...facts] : facts, hosts.map((h) => evidenceFor(PATHS.csp, csp, new RegExp(h.replace(/\./g, '\\.')))).filter((e): e is Evidence => e !== null))
    },
  },
  {
    id: 'server-third-party-contacts', items: ['7.1', '7.2', '7.3', '7.4'], summary: 'The servers talk to Discord, Google, NVIDIA and ipinfo.app, and to nobody else with personal data',
    run(ctx) {
      const found = scanHosts(ctx.repo, SERVER_DIRS, SOURCE_EXTENSIONS)
      if (found.size === 0) throw new Unreadable(`no address found in the source below ${SERVER_DIRS.join(', ')}: the folders moved or are empty`)
      const unclassified = [...found.keys()].filter((h) => !HOSTS[h])
      if (unclassified.length) throw new Unreadable(`hosts without a decision in the ledger: ${unclassified.join(', ')}`)
      const recipients = [...found.keys()].filter((h) => (HOSTS[h].contact === 'server' || HOSTS[h].contact === 'both'))
      const unmentioned = recipients.filter((h) => !HOSTS[h].mention.test(textOf(ctx.items, '7.')))
      const facts = recipients.map((h) => `${h}: ${HOSTS[h].why}`)
      return result(unmentioned.length ? 'gap' : 'holds', unmentioned.length ? [`server code sends data to ${unmentioned.join(', ')} and section 7 does not name them`, ...facts] : facts, recipients.flatMap((h) => found.get(h)!.slice(0, 1)))
    },
  },
  {
    id: 'ai-support-gated', items: ['6.2'], summary: 'Ticket messages go to the AI provider only when AI support is switched on',
    run(ctx) {
      const enabled = anchor(ctx, PATHS.botConfig, /enabled:\s*Boolean\(nvidiaApiKey\)/, 'AI support enabled only with a key')
      const guard = anchor(ctx, PATHS.botAi, /if \(!this\.config\.ai\.enabled \|\| !this\.nvidiaClient\.configured\) return/, 'the guard in the message handler')
      return result('holds', ['AI support is on only when an API key is configured, and the message handler returns before any request when it is off'], [enabled, guard])
    },
  },
]

export function runCheck(check: Check, ctx: Ctx): CheckResult {
  try {
    return check.run(ctx)
  } catch (error) {
    if (error instanceof Unreadable) return { verdict: 'unreadable', facts: [error.message], evidence: [] }
    throw error
  }
}

export const runAll = (ctx: Ctx): Map<string, CheckResult> => new Map(CHECKS.map((check) => [check.id, runCheck(check, ctx)]))
export { attrOf }
