// Every check against a made-up repository in which it holds, and against that repository changed in the one way that
// should move its answer. A check that cannot say both is not a check.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CHECKS, PATHS, runAll, runCheck } from './load.mjs'
import { baseFiles, edit, policyItems, repoWith } from './fixtures.mjs'

const S = PATHS.schema
const A = PATHS.auth
const answer = (id, changes = {}, policy = {}) => {
  const check = CHECKS.find((c) => c.id === id)
  assert.ok(check, `no check ${id}`)
  return runCheck(check, { repo: repoWith(changes), items: policyItems(policy) })
}
const verdict = (...args) => answer(...args).verdict
const withSchema = (find, replace) => edit(S, find, replace)

test('in the made-up repository every check holds, and every check is in this file', () => {
  const results = runAll({ repo: repoWith(), items: policyItems() })
  for (const [id, r] of results) assert.equal(r.verdict, 'holds', `${id}: ${r.facts.join(' / ')}`)
  assert.equal(results.size, CHECKS.length)
  assert.equal(new Set(CHECKS.map((c) => c.id)).size, CHECKS.length, 'check ids are unique')
})

test('a check that fails for another reason than a missing anchor is not hidden as "unreadable"', () => {
  assert.throws(() => runCheck({ id: 'x', items: [], summary: '', run() { throw new TypeError('boom') } }, { repo: repoWith(), items: [] }), /boom/)
  assert.equal(runCheck({ id: 'y', items: [], summary: '', run() { return { verdict: 'holds', facts: [], evidence: [] } } }, { repo: repoWith(), items: [] }).verdict, 'holds')
})

test('a file that is gone makes a check unreadable and names the file', () => {
  const r = answer('guild-join-scope', { [A]: undefined })
  assert.equal(r.verdict, 'unreadable')
  assert.match(r.facts[0], /auth\.ts cannot be read/)
  assert.deepEqual(r.evidence, [])
})

test('login-discord-only: another provider, or e-mail sign-in switched on, is a gap; a moved block is unreadable', () => {
  assert.equal(verdict('login-discord-only', edit(A, 'discord: {', 'github: {},\n    discord: {')), 'gap')
  assert.match(answer('login-discord-only', edit(A, 'discord: {', 'github: {},\n    discord: {')).facts.join(' '), /github/)
  assert.equal(verdict('login-discord-only', edit(A, 'enabled: false', 'enabled: true')), 'gap')
  assert.equal(verdict('login-discord-only', edit(A, 'emailAndPassword', 'somethingElse')), 'unreadable')
  assert.equal(verdict('login-discord-only', edit(A, 'socialProviders', 'providers')), 'unreadable')
  assert.equal(verdict('login-discord-only', edit(A, 'plugins:', 'extras:')), 'unreadable')
  assert.equal(verdict('login-discord-only', edit(A, 'discord: {', 'steam: {')), 'gap', 'a provider block without Discord')
  assert.deepEqual(answer('login-discord-only').evidence.map((e) => e.line), [2])
})

const PASSWORD_COLUMN = withSchema('model Account {\n  id         String @id', 'model Account {\n  id         String @id\n  password   String?')
const PASSWORD_HOOK = edit(A, 'enabled: false,', 'enabled: false,\n    password: { hash: hashPassword, verify: check },')
test('no-password-storage: a password column that the code still verifies contradicts "no passwords"; without either, it holds', () => {
  const both = { ...PASSWORD_COLUMN, ...PASSWORD_HOOK }
  assert.equal(verdict('no-password-storage', both, { '3.1': 'We have no passwords.' }), 'gap')
  assert.equal(verdict('no-password-storage', both, { '3.1': 'Sign in with Discord.' }), 'holds', 'the text does not claim it')
  assert.equal(verdict('no-password-storage', PASSWORD_COLUMN, { '3.1': 'We have no passwords.' }), 'holds', 'a column nothing verifies')
  assert.equal(verdict('no-password-storage', PASSWORD_HOOK, { '3.1': 'We have no passwords.' }), 'holds', 'a hook with no column')
  assert.equal(verdict('no-password-storage', both, { '3.1': 'WE HAVE NO PASSWORDS' }), 'gap', 'case does not matter')
  assert.equal(answer('no-password-storage', both, { '3.1': 'We have no passwords.' }).evidence.length, 2)
  assert.equal(verdict('no-password-storage', { [S]: undefined }), 'unreadable')
})

test('profile-fields: every field the sentence names must exist, and the profile must be overwritten at each sign-in', () => {
  for (const find of ['  image    String?\n', '  email    String\n']) assert.equal(verdict('profile-fields', withSchema(find, '')), 'unreadable', find)
  assert.equal(verdict('profile-fields', withSchema('  accountId  String\n', '')), 'unreadable')
  assert.equal(verdict('profile-fields', edit(A, 'overrideUserInfoOnSignIn: true', 'overrideUserInfoOnSignIn: false')), 'unreadable')
})

const TOKENS = withSchema('  accountId  String\n', '  accountId  String\n  accessToken String?\n  refreshToken String?\n  idToken String?\n  scope String?\n')
const TOKEN_USER = { 'Panel/apps/server/src/lib/session-avatar.ts': 'const t = account.accessToken;\n' }
test('oauth-tokens-stored: tokens that are stored, used and not mentioned are a gap; saying so, or not storing them, closes it', () => {
  const stored = { ...TOKENS, ...TOKEN_USER }
  assert.equal(verdict('oauth-tokens-stored', stored, { '3.2': 'We store your username and email.' }), 'gap')
  assert.equal(verdict('oauth-tokens-stored', stored), 'holds', 'the made-up policy says tokens')
  assert.equal(verdict('oauth-tokens-stored', stored, { '3.2': 'We keep your Discord Token.' }), 'holds', 'case does not matter')
  assert.equal(verdict('oauth-tokens-stored', {}, { '3.2': 'We store your username and email.' }), 'holds', 'no token columns')
  const r = answer('oauth-tokens-stored', stored, { '3.2': 'nothing' })
  assert.match(r.facts[0], /accessToken, refreshToken, idToken, scope/)
  assert.match(r.facts[1], /session-avatar\.ts/)
  assert.match(r.facts[2], /does not configure token encryption/)
  assert.match(answer('oauth-tokens-stored', { ...stored, ...edit(A, 'plugins:', 'encryptOAuthTokens: true,\n  plugins:') }, { '3.2': 'nothing' }).facts[2], /token encryption is configured/)
  assert.match(answer('oauth-tokens-stored', TOKENS, { '3.2': 'nothing' }).facts[1], /no code reads the tokens/)
  assert.equal(verdict('oauth-tokens-stored', { ...TOKENS, 'Panel/apps/server/src/lib/x.test.ts': 'accessToken' }, { '3.2': 'nothing' }), 'gap')
})

test('guild-join-scope: the scope must be the one the sentence describes', () => {
  assert.equal(verdict('guild-join-scope', edit(A, '"guilds.join"', '"identify"')), 'unreadable')
  assert.deepEqual(answer('guild-join-scope').evidence.map((e) => e.line), [7])
})

test('session-no-ip-ua: columns without a hook that empties them are a gap', () => {
  const noHook = edit(A, 'return { data: { ...session, ipAddress: null, userAgent: null } };', 'return { data: session };')
  assert.equal(verdict('session-no-ip-ua', noHook), 'gap')
  assert.equal(verdict('session-no-ip-ua', { ...noHook, ...withSchema('  ipAddress String?\n  userAgent String?\n  userId    String\n  user      User    @relation(fields: [userId], references: [id], onDelete: Cascade)\n}\nmodel TwoFactor', '  userId    String\n  user      User    @relation(fields: [userId], references: [id], onDelete: Cascade)\n}\nmodel TwoFactor') }), 'holds', 'no columns, no problem')
  assert.equal(verdict('session-no-ip-ua', edit(A, 'databaseHooks', 'hooks')), 'unreadable')
  assert.equal(verdict('session-no-ip-ua', edit(A, 'session: {\n      create', 'user: {\n      create')), 'gap', 'a hook on something else')
  assert.equal(verdict('session-no-ip-ua', edit(A, 'ipAddress: null, userAgent: null', 'ipAddress: null')), 'gap', 'only one of the two')
  const only = withSchema('  ipAddress String?\n  userAgent String?\n  userId    String\n  user      User    @relation(fields: [userId], references: [id], onDelete: Cascade)\n}\nmodel TwoFactor', '  userAgent String?\n  userId    String\n  user      User    @relation(fields: [userId], references: [id], onDelete: Cascade)\n}\nmodel TwoFactor')
  assert.match(answer('session-no-ip-ua', only).facts[0], /Session has userAgent columns/)
  const addressOnly = withSchema('  ipAddress String?\n  userAgent String?\n  userId    String\n  user      User    @relation(fields: [userId], references: [id], onDelete: Cascade)\n}\nmodel TwoFactor', '  ipAddress String?\n  userId    String\n  user      User    @relation(fields: [userId], references: [id], onDelete: Cascade)\n}\nmodel TwoFactor')
  assert.match(answer('session-no-ip-ua', { ...noHook, ...addressOnly }).facts[0], /Session has ipAddress columns and no hook/)
  const gap = answer('session-no-ip-ua', noHook)
  assert.deepEqual(gap.evidence.map((e) => [e.file, e.line]), [[A, 12]], 'the gap points at the hooks')
})

test('twofactor-secret: the secret column must exist', () => {
  assert.equal(verdict('twofactor-secret', withSchema('  secret      String\n', '')), 'unreadable')
  assert.match(answer('twofactor-secret').facts[0], /and backupCodes next to it/)
  assert.doesNotMatch(answer('twofactor-secret', withSchema('  backupCodes String\n', '')).facts[0], /backupCodes/)
})

test('audit-with-ip-ua: an audit table that something can delete through is a gap', () => {
  assert.equal(verdict('audit-with-ip-ua', withSchema('  actorName String?\n  licenseId String?', '  actorName String?\n  licenseId String?\n  who User? @relation(fields: [actorId], references: [id])')), 'gap')
  assert.equal(verdict('audit-with-ip-ua', withSchema('  userAgent String?\n  createdAt', '  createdAt')), 'unreadable')
})

test('license-fields: a field the sentences name that is gone is unreadable', () => {
  for (const find of ['  health    Json?\n', '  serverIp   String?\n', '  permissions String[]\n']) assert.equal(verdict('license-fields', withSchema(find, '')), 'unreadable', find)
})

test('identifier-types: an identifier kind the sentence names but the schema cannot hold is a gap; extra kinds are only noted', () => {
  const r = answer('identifier-types', withSchema('  XBL\n', ''))
  assert.equal(r.verdict, 'gap')
  assert.match(r.facts[0], /XBL/)
  assert.equal(verdict('identifier-types', withSchema('  XBL\n  LIVE\n', '')), 'gap')
  assert.match(answer('identifier-types').facts[0], /also OTHER$/)
  assert.doesNotMatch(answer('identifier-types', withSchema('  OTHER\n', '')).facts[0], /also/)
  assert.equal(verdict('identifier-types', withSchema('enum IdentifierType', 'enum IdType')), 'unreadable')
})

test('player-history-fields: every named field must exist', () => {
  for (const find of ['  bannedBy      String\n', '  playTimeSeconds Int\n', '  durationSeconds Int?\n', '  message    String\n']) assert.equal(verdict('player-history-fields', withSchema(find, '')), 'unreadable', find)
})

test('live-values-redis-only: a long-lived snapshot, or a column that could hold live values, is a gap', () => {
  const H = PATHS.handlers
  assert.equal(verdict('live-values-redis-only', edit(H, 'LIVE_PLAYERS_TTL_SECONDS = 10', 'LIVE_PLAYERS_TTL_SECONDS = 3600')), 'gap')
  assert.equal(verdict('live-values-redis-only', edit(H, 'LIVE_PLAYERS_TTL_SECONDS = 10', 'LIVE_PLAYERS_TTL_SECONDS = 60')), 'holds', 'a minute is still "seconds"')
  assert.equal(verdict('live-values-redis-only', edit(H, 'LIVE_PLAYERS_TTL_SECONDS = 10', 'LIVE_PLAYERS_TTL_SECONDS = 61')), 'gap')
  for (const column of ['position', 'health Int', 'lastPing Int', 'armour Int', 'coords Json', 'heading Float']) {
    assert.equal(verdict('live-values-redis-only', withSchema('  playerName      String\n', `  playerName      String\n  ${column.includes(' ') ? column : `${column} Json`}\n`)), 'gap', column)
  }
  assert.equal(verdict('live-values-redis-only', edit(H, '"EX", LIVE_PLAYERS_TTL_SECONDS', '"PX", 5')), 'unreadable')
})

test('geo-no-ip: any field beyond country, position and time in the stored record is a gap', () => {
  const G = PATHS.globeTypes
  assert.equal(verdict('geo-no-ip', edit(G, 't: number }', 't: number; ip: string }')), 'gap')
  assert.match(answer('geo-no-ip', edit(G, 't: number }', 't: number; ip: string }')).facts[0], /ip/)
  assert.equal(verdict('geo-no-ip', edit(G, 'GlobeGeoRecord', 'GeoRecord')), 'unreadable')
  assert.equal(verdict('geo-no-ip', edit(PATHS.globeStore, 'JSON.stringify(record)', 'record')), 'unreadable')
  assert.match(answer('geo-no-ip').facts[0], /\{ c, la, lo, t \}/)
})

test('geo-retention: stored longer than shown and not said is a gap; equal, or said, is not', () => {
  const stored = (seconds) => edit(PATHS.globeStore, 'GEO_HASH_TTL_SECONDS = 24 * 60 * 60', `GEO_HASH_TTL_SECONDS = ${seconds}`)
  const silent = { '5.4': 'The position is kept while the player is online and for 15 minutes after joining.' }
  assert.equal(verdict('geo-retention', {}, silent), 'gap')
  assert.equal(verdict('geo-retention', {}), 'holds', 'the made-up policy says 24 hours')
  assert.equal(verdict('geo-retention', {}, { '5.4': 'It is kept for a day.' }), 'holds')
  assert.equal(verdict('geo-retention', stored('15 * 60'), silent), 'holds', 'exactly the window')
  assert.equal(verdict('geo-retention', stored('16 * 60'), silent), 'gap', 'a minute over')
  assert.equal(verdict('geo-retention', stored('10 * 60'), silent), 'holds', 'shorter')
  assert.equal(verdict('geo-retention', edit(PATHS.globeTypes, '15 * 60_000', '1440 * 60_000'), silent), 'holds', 'the window grew to the stored 24 hours')
  assert.equal(verdict('geo-retention', edit(PATHS.globeTypes, '15 * 60_000', '30 * 60_000'), silent), 'gap', 'a longer window, still shorter than what is stored')
  assert.equal(verdict('geo-retention', edit(PATHS.globeRoute, 'void pruneStaleGeo(', 'void other(')), 'unreadable')
  assert.equal(verdict('geo-retention', edit(PATHS.globeStore, 'redis.expire(geoKey, GEO_HASH_TTL_SECONDS)', 'redis.expire(geoKey, 5)')), 'unreadable')
  const facts = answer('geo-retention', {}, silent).facts
  assert.match(facts[0], /15 minutes after the join/)
  assert.match(facts[1], /24 hours after the last write/)
})

test('vpn-lookup: the address of the lookup service must be the one the sentence names', () => {
  assert.equal(verdict('vpn-lookup', edit(PATHS.vpn, 'blackbox.ipinfo.app', 'other.example')), 'unreadable')
  assert.match(answer('vpn-lookup').facts[0], /cached 6 hours/)
})

test('evidence-deleted-on-unban: revoking before the evidence is gone, in either place, is a gap', () => {
  const swap = (path, first, second) => ({ [path]: baseFiles()[path].replace(first, '@@1').replace(second, '@@2').replace('@@1', second).replace('@@2', first) })
  assert.equal(verdict('evidence-deleted-on-unban', swap(PATHS.handlers, 'cleaned = captureId ? await deleteEvidenceCapture(license.id, captureId) : false;', 'const revoked = await db.ban.updateMany({\n    where: { id: ban.id },\n    data: { revokedAt, revokedBy: "Wails Console" },\n  });')), 'gap')
  assert.equal(verdict('evidence-deleted-on-unban', swap(PATHS.bansRoute, 'const cleanup = await fetch(url, { method: "DELETE" });', 'await tx.ban.update({ where: { id: ban.id }, data: { revokedAt: new Date(), revokedBy: name } });')), 'gap')
  assert.equal(verdict('evidence-deleted-on-unban', edit(PATHS.handlers, 'handleUnban', 'handleOther')), 'unreadable')
  assert.equal(verdict('evidence-deleted-on-unban', edit(PATHS.bansRoute, 'bansRouter.delete(', 'bansRouter.post(')), 'unreadable')
  assert.equal(verdict('evidence-deleted-on-unban', edit(PATHS.bansRoute, 'method: "DELETE"', 'method: "GET"')), 'unreadable')
  assert.equal(answer('evidence-deleted-on-unban').evidence.length, 2)
})

test('revoked-bans-kept: ban rows that are never deleted, with a policy that does not say so, are a gap', () => {
  assert.equal(verdict('revoked-bans-kept', {}, { '8.2': 'Ban records are kept as long as the ban exists.' }), 'gap')
  assert.equal(verdict('revoked-bans-kept', {}), 'holds', 'the made-up policy says revoked')
  assert.equal(verdict('revoked-bans-kept', { 'Panel/apps/server/src/lib/purge.ts': 'await db.ban.deleteMany({});' }, { '8.2': 'nothing' }), 'holds', 'something deletes bans')
  assert.equal(verdict('revoked-bans-kept', { 'Panel/apps/ingress-api/src/lib/purge.ts': 'await tx.ban.delete({ where });' }, { '8.2': 'nothing' }), 'holds')
  assert.equal(verdict('revoked-bans-kept', { 'Panel/apps/server/src/lib/purge.test.ts': 'await db.ban.deleteMany({});' }, { '8.2': 'nothing' }), 'gap', 'a test does not count')
  assert.equal(verdict('revoked-bans-kept', edit(PATHS.bansRoute, 'revokedAt: new Date()', 'x: 1'), { '8.2': 'nothing' }), 'unreadable')
})

test('retention-jobs: the periods in the code and the periods in the text must be the same numbers', () => {
  const M = PATHS.maintenance
  assert.equal(verdict('retention-jobs', edit(M, 'RETENTION_MS = 90 *', 'RETENTION_MS = 30 *')), 'gap')
  assert.equal(verdict('retention-jobs', edit(M, 'DEV_LOG_RETENTION_MS = 14 *', 'DEV_LOG_RETENTION_MS = 7 *')), 'gap')
  assert.equal(verdict('retention-jobs', {}, { '8.1': 'Statistics and server metrics are deleted after 60 days. Developer log batches are deleted after 14 days.' }), 'gap')
  assert.equal(verdict('retention-jobs', {}, { '8.1': 'Statistics and server metrics are deleted after 90 days. Developer log batches are deleted after 30 days.' }), 'gap')
  assert.equal(verdict('retention-jobs', {}, { '8.1': 'Everything is deleted eventually.' }), 'unreadable')
  for (const table of ['serverMetrics', 'globalStats', 'devLogBatch']) assert.equal(verdict('retention-jobs', edit(M, `db.${table}.deleteMany`, `db.${table}.findMany`)), 'unreadable', table)
  assert.match(answer('retention-jobs').facts[0], /metrics after 90 days and developer logs after 14; the text says 90 and 14/)
})

test('license-delete-cascades: a table that no longer cascades, or a new one that keeps a license id without a relation, is a gap', () => {
  assert.equal(verdict('license-delete-cascades', withSchema('model Ban {\n  id            String   @id\n  licenseId     String\n  license       License  @relation(fields: [licenseId], references: [id], onDelete: Cascade)', 'model Ban {\n  id            String   @id\n  licenseId     String\n  license       License  @relation(fields: [licenseId], references: [id])')), 'gap')
  assert.equal(verdict('license-delete-cascades', withSchema('model BanIdentifier {\n  id    String @id\n  banId String\n  ban   Ban    @relation(fields: [banId], references: [id], onDelete: Cascade)', 'model BanIdentifier {\n  id    String @id\n  banId String\n  ban   Ban    @relation(fields: [banId], references: [id], onDelete: SetNull)')), 'gap')
  assert.equal(verdict('license-delete-cascades', withSchema('model PlayerIdentifier {\n  id       String @id\n  playerId String\n  player   Player @relation(fields: [playerId], references: [id], onDelete: Cascade)', 'model PlayerIdentifier {\n  id       String @id\n  playerId String')), 'gap')
  const extra = answer('license-delete-cascades', withSchema('model ServerInfo {', 'model Note {\n  id String @id\n  licenseId String\n  text String\n}\nmodel ServerInfo {'))
  assert.equal(extra.verdict, 'gap')
  assert.match(extra.facts.join(' '), /tables with a licenseId and no relation: Note/)
  assert.equal(verdict('license-delete-cascades', withSchema('model ServerInfo {', 'model Note {\n  id String @id\n  licenseId String\n  license License @relation(fields: [licenseId], references: [id], onDelete: Cascade)\n}\nmodel ServerInfo {')), 'holds')
  assert.match(answer('license-delete-cascades').facts[0], /5 tables cascade from License and 3 more from Player and Ban/)
  assert.match(answer('license-delete-cascades', withSchema('model Ban {\n  id            String   @id\n  licenseId     String\n  license       License  @relation(fields: [licenseId], references: [id], onDelete: Cascade)', 'model Ban {\n  id            String   @id\n  licenseId     String\n  license       License  @relation(fields: [licenseId], references: [id])')).facts[0], /Ban does not cascade from License/)
})

const LEFTOVERS = withSchema('model Member {\n  id          String       @id', 'model Member {\n  id          String       @id\n  displayName String\n  discordId   String?\n  userId      String?\n  user        User? @relation(fields: [userId], references: [id], onDelete: SetNull)')
test('account-delete-leftovers: personal columns that stay when the account goes, and a policy that does not say so, are a gap', () => {
  const quiet = { '8.4': 'Account data is kept until the account is deleted.' }
  assert.equal(verdict('account-delete-leftovers', LEFTOVERS, quiet), 'gap')
  assert.equal(verdict('account-delete-leftovers', LEFTOVERS), 'holds', 'the made-up policy says members remain')
  assert.equal(verdict('account-delete-leftovers', {}, quiet), 'holds')
  assert.match(answer('account-delete-leftovers', LEFTOVERS, quiet).facts[0], /Member: displayName, discordId remain when the account goes \(user is set to null\)/)
  assert.equal(verdict('account-delete-leftovers', withSchema('model Member {\n  id          String       @id', 'model Member {\n  id          String       @id\n  userId      String?\n  user        User? @relation(fields: [userId], references: [id], onDelete: SetNull)'), quiet), 'holds', 'a SetNull relation on a table with nothing personal')
  assert.equal(verdict('account-delete-leftovers', withSchema('model Member {\n  id          String       @id', 'model Member {\n  id          String       @id\n  displayName String\n  userId      String?\n  user        User? @relation(fields: [userId], references: [id], onDelete: Cascade)'), quiet), 'holds', 'a cascade takes the row along')
  assert.match(answer('account-delete-leftovers', withSchema('model Member {\n  id          String       @id', 'model Member {\n  id          String       @id\n  discordId String?\n  userId      String?\n  user        User? @relation(fields: [userId], references: [id], onDelete: SetNull)'), quiet).facts[0], /discordId remains when/)
  const redemption = withSchema('model Member {', 'model RedemptionKey {\n  id String @id\n  discordId String?\n}\nmodel Member {')
  assert.match(answer('account-delete-leftovers', redemption, quiet).facts.join(' '), /RedemptionKey.discordId remains on the row/)
  const transcript = answer('account-delete-leftovers', withSchema('model Member {', 'model TicketTranscript {\n  id String @id\n}\nmodel Member {'), quiet)
  assert.equal(transcript.verdict, 'gap')
  assert.match(transcript.facts[0], /TicketTranscript holds author names/)
  assert.equal(verdict('account-delete-leftovers', LEFTOVERS, { '8.4': 'The Discord ID of members remains.' }), 'holds')
})

const TICKETS = withSchema('model Member {', 'model Ticket {\n  id String @id\n}\nmodel Member {')
test('legacy-support-tables: tables nobody reads, writes or deletes, that the retention section does not mention, are a gap', () => {
  const quiet = { '8.1': 'x', '8.2': 'x', '8.4': 'x' }
  assert.equal(verdict('legacy-support-tables', TICKETS, quiet), 'gap')
  assert.equal(verdict('legacy-support-tables', TICKETS), 'holds', 'the made-up policy mentions tickets')
  assert.equal(verdict('legacy-support-tables', {}, quiet), 'holds', 'no such tables')
  assert.equal(verdict('legacy-support-tables', { ...TICKETS, 'Panel/apps/server/src/routes/t.ts': 'const t = await db.ticket.findMany();' }, quiet), 'holds', 'still in use')
  assert.equal(verdict('legacy-support-tables', { ...TICKETS, 'Panel/apps/web/lib/t.ts': 'await prisma.chatMessage.create({});' }, quiet), 'holds')
  assert.equal(verdict('legacy-support-tables', { ...TICKETS, 'Panel/apps/server/src/routes/t.test.ts': 'db.ticket.findMany()' }, quiet), 'gap', 'a test does not count')
  assert.equal(verdict('legacy-support-tables', { ...TICKETS, 'Panel/apps/ingress-api/src/t.ts': 'await tx.ticketTranscript.deleteMany();' }, quiet), 'holds')
  assert.equal(verdict('legacy-support-tables', TICKETS, { '8.1': 'x', '8.2': 'x', '8.3': 'x', '8.4': 'x', '8.5': 'Old chat messages are deleted.' }), 'holds', 'any retention sentence may say it')
  assert.match(answer('legacy-support-tables', TICKETS, quiet).facts[0], /^Ticket remain in the schema and no code reads/)
})

test('no-third-party-scripts-fonts: a script source or a font source beyond the site is a gap', () => {
  const C = PATHS.csp
  assert.equal(verdict('no-third-party-scripts-fonts', edit(C, "if (isDevelopment) scriptSources.push(\"'unsafe-eval'\");", 'scriptSources.push("https://cdn.example.com");')), 'gap')
  assert.equal(verdict('no-third-party-scripts-fonts', edit(C, "\"font-src 'self' data:\"", "\"font-src 'self' https://fonts.example.com\"")), 'gap')
  assert.equal(verdict('no-third-party-scripts-fonts', edit(C, "const scriptSources = [\"'self'\"", "const scriptSources = [\"'self'\", \"https://scripts.example.com\"")), 'gap')
  assert.equal(verdict('no-third-party-scripts-fonts', edit(C, 'const scriptSources', 'const sources')), 'unreadable')
  assert.equal(verdict('no-third-party-scripts-fonts', edit(C, 'font-src', 'other-src')), 'unreadable')
  assert.equal(verdict('no-third-party-scripts-fonts', edit(C, "scriptSources.push(\"'unsafe-eval'\")", "scriptSources.push('*')")), 'gap')
})

test('browser-third-party-contacts: a host the browser may contact and the text does not name is a gap; an undecided host is unreadable', () => {
  const C = PATHS.csp
  const add = (host) => edit(C, 'https://cdn.discordapp.com', `https://cdn.discordapp.com ${host}`)
  assert.equal(verdict('browser-third-party-contacts', add('https://docs.fivem.net')), 'holds', 'the made-up policy names it')
  assert.equal(verdict('browser-third-party-contacts', add('https://docs.fivem.net'), { '2.3': 'Profile pictures come from Discord.', '7.1': 'Discord.' }), 'gap')
  assert.equal(verdict('browser-third-party-contacts', add('https://gibs.earthdata.nasa.gov'), { '2.3': 'Pictures from Discord.', '7.1': 'Discord' }), 'gap')
  assert.equal(verdict('browser-third-party-contacts', add('https://gibs.earthdata.nasa.gov'), { '2.3': 'Pictures from Discord.', '7.1': 'Discord and NASA' }), 'holds')
  assert.equal(verdict('browser-third-party-contacts', add('https://unknown.example')), 'unreadable')
  assert.match(answer('browser-third-party-contacts', add('https://unknown.example')).facts[0], /unknown\.example/)
  const r = answer('browser-third-party-contacts', add('https://docs.fivem.net'), { '2.3': 'Pictures from Discord.', '7.1': 'Discord' })
  assert.match(r.facts[0], /docs\.fivem\.net and sections 2 and 7 do not name them/)
  assert.equal(verdict('browser-third-party-contacts', add('https://discord.gg'), { '2.3': 'Discord', '7.1': 'x' }), 'holds', 'a link nobody fetches')
  assert.equal(verdict('browser-third-party-contacts', {}, { '2.3': 'x', '7.1': 'x' }), 'gap', 'even Discord has to be named')
  assert.equal(verdict('browser-third-party-contacts', add('https://docs.fivem.net'), { '2.3': 'Discord', '7.1': 'x', '3.1': 'docs.fivem.net' }), 'gap', 'only sections 2 and 7 count')
})

test('server-third-party-contacts: a host the servers send data to and section 7 does not name is a gap', () => {
  const steam = { 'Panel/apps/ingress-api/src/steam.ts': 'const u = "https://api.steampowered.com/ISteamUser/GetPlayerBans/v1/";\n' }
  assert.equal(verdict('server-third-party-contacts', steam), 'holds')
  const quiet = { '7.1': 'Discord.', '7.2': 'Google.', '7.3': 'NVIDIA.', '7.4': 'ipinfo.app.' }
  assert.equal(verdict('server-third-party-contacts', steam, quiet), 'gap')
  assert.equal(verdict('server-third-party-contacts', steam, { ...quiet, '7.4': 'ipinfo.app and Valve.' }), 'holds')
  assert.match(answer('server-third-party-contacts', steam, quiet).facts[0], /api\.steampowered\.com and section 7 does not name them/)
  assert.equal(verdict('server-third-party-contacts', { 'discord-bot/src/x.js': '"https://mystery.example/"' }), 'unreadable')
  assert.equal(verdict('server-third-party-contacts', { 'Panel/apps/ingress-api/src/steam.test.ts': '"https://api.steampowered.com/"' }, quiet), 'holds', 'tests are not scanned')
  assert.equal(verdict('server-third-party-contacts', { 'Panel/apps/web/lib/x.ts': '"https://api.steampowered.com/"' }, quiet), 'holds', 'only server code is scanned here')
  assert.equal(verdict('server-third-party-contacts', { 'Panel/apps/server/src/heleket.ts': '"https://api.heleket.com/v1"' }, quiet), 'holds', 'a switched-off integration is decided as such')
  assert.equal(verdict('server-third-party-contacts', {}, { '7.1': 'Discord.', '7.2': 'Google.', '7.3': 'x', '7.4': 'ipinfo.app.' }), 'gap', 'NVIDIA unnamed')
})

test('server-third-party-contacts: no source files to scan is unreadable, not "nobody is contacted"', () => {
  const nothing = Object.fromEntries(['Panel/apps/server/src/lib/discord.ts', 'Panel/apps/ingress-api/src/drive.ts', 'Panel/apps/ingress-api/src/lib/vpn-check.ts', 'discord-bot/src/nvidia-client.js'].map((path) => [path, undefined]))
  const r = answer('server-third-party-contacts', nothing)
  assert.equal(r.verdict, 'unreadable')
  assert.match(r.facts[0], /folders moved or are empty/)
})

test('ai-support-gated: the guard that keeps ticket messages away from the provider must be there', () => {
  assert.equal(verdict('ai-support-gated', edit(PATHS.botConfig, 'enabled: Boolean(nvidiaApiKey)', 'enabled: true')), 'unreadable')
  assert.equal(verdict('ai-support-gated', edit(PATHS.botAi, 'if (!this.config.ai.enabled || !this.nvidiaClient.configured) return', 'if (!this.nvidiaClient.configured) return')), 'unreadable')
})

test('a schema that does not parse, or a model that is gone, is unreadable and says why', () => {
  const broken = answer('twofactor-secret', withSchema('model TwoFactor {\n  id          String @id', 'model TwoFactor {\n  id'))
  assert.equal(broken.verdict, 'unreadable')
  assert.match(broken.facts[0], /^schema\.prisma cannot be read \(field TwoFactor\.id has no type\)$/)
  const gone = answer('twofactor-secret', withSchema('model TwoFactor {\n  id          String @id\n  secret      String\n  backupCodes String\n}\n', ''))
  assert.equal(gone.verdict, 'unreadable')
  assert.equal(gone.facts[0], 'schema.prisma has no model TwoFactor')
  assert.equal(answer('twofactor-secret', withSchema('  secret      String\n', '')).facts[0], 'TwoFactor has no secret any more')
  assert.equal(answer('license-fields', withSchema('  serverIp   String?\n  serverName String\n', '')).facts[0], 'License has no serverIp, serverName any more')
})

test('login-discord-only: every other provider the check knows is noticed, and the order of the blocks matters', () => {
  for (const provider of ['github', 'google', 'twitter', 'apple', 'microsoft', 'facebook', 'twitch', 'steam', 'gitlab', 'spotify']) {
    assert.equal(verdict('login-discord-only', edit(A, 'discord: {', `${provider}: {},\n    discord: {`)), 'gap', provider)
  }
  assert.equal(verdict('login-discord-only', edit(A, 'discord: {', 'mastodon: {},\n    discord: {')), 'holds', 'a provider name it does not know is not noticed')
  assert.equal(verdict('login-discord-only', edit(A, 'discord: {', 'mastodon: {')), 'gap', 'a block without Discord')
  assert.equal(verdict('login-discord-only', edit(A, 'discord: {', 'notgithub: {},\n    discord: {')), 'holds', 'a name that only ends in a provider name is not that provider')
  const pluginsFirst = baseFiles()[A].replace('  plugins: [twoFactor({ allowPasswordless: true })],\n', '').replace('export const auth = betterAuth({\n', 'export const auth = betterAuth({\n  plugins: [],\n')
  assert.equal(verdict('login-discord-only', { [A]: pluginsFirst }), 'unreadable', 'plugins before socialProviders: the block cannot be cut out')
})

test('profile-fields: each of the six columns it names is needed', () => {
  const lines = { username: '  username String\n', email: '  email    String\n', name: '  name     String?\n', image: '  image    String?\n', accountId: '  accountId  String\n', providerId: '  providerId String\n' }
  for (const [column, line] of Object.entries(lines)) {
    const r = answer('profile-fields', withSchema(line, ''))
    assert.equal(r.verdict, 'unreadable', column)
    assert.match(r.facts[0], new RegExp(`has no ${column} any more`), column)
  }
})

test('oauth-tokens-stored: only code outside auth.ts counts as using the tokens, and either token counts', () => {
  const inAuth = { ...TOKENS, ...edit(A, 'plugins:', 'const t = account.accessToken\n  plugins:') }
  assert.match(answer('oauth-tokens-stored', inAuth, { '3.2': 'nothing' }).facts[1], /no code reads the tokens/)
  const refreshOnly = { ...TOKENS, 'Panel/apps/server/src/lib/renew.ts': 'const r = account.refreshToken;\n' }
  assert.match(answer('oauth-tokens-stored', refreshOnly, { '3.2': 'nothing' }).facts[1], /renew\.ts/)
  const several = { ...TOKENS, 'Panel/apps/server/src/lib/a.ts': 'accessToken', 'Panel/apps/server/src/lib/b.ts': 'refreshToken' }
  assert.match(answer('oauth-tokens-stored', several, { '3.2': 'nothing' }).facts[1], /a\.ts, Panel\/apps\/server\/src\/lib\/b\.ts/)
  const onlyScope = withSchema('  accountId  String\n', '  accountId  String\n  scope String?\n')
  assert.match(answer('oauth-tokens-stored', onlyScope, { '3.2': 'nothing' }).facts[0], /^Account stores scope$/)
})

// ---- exhaustive variants: one case per name a check looks for

const MODEL_FIELDS = {
  AuditEvent: { actorId: '  actorId   String?\n', actorName: '  actorName String?\n', ipAddress: '  ipAddress String?\n', userAgent: '  userAgent String?\n', createdAt: '  createdAt DateTime\n' },
  License: { serverIp: '  serverIp   String?\n', serverName: '  serverName String\n', settings: '  settings   Json\n' },
  ServerInfo: { isOnline: '  isOnline  Boolean\n', version: '  version   String?\n', health: '  health    Json?\n' },
  PlayerSession: { joinedAt: '  joinedAt        DateTime\n', leftAt: '  leftAt          DateTime?\n', durationSeconds: '  durationSeconds Int?\n' },
  Ban: { reason: '  reason        String\n', detectionType: '  detectionType String\n', bannedBy: '  bannedBy      String\n', bannedAt: '  bannedAt      DateTime\n' },
  ServerLog: { message: '  message    String\n', playerName: '  playerName String?\n' },
  Player: { playTimeSeconds: '  playTimeSeconds Int\n', playerName: '  playerName      String\n' },
}

const dropFrom = (model, line) => {
  const text = baseFiles()[S]
  const at = text.indexOf(line, text.indexOf(`model ${model} {`))
  assert.ok(at > 0, `${model} has no ${line}`)
  return { [S]: text.slice(0, at) + text.slice(at + line.length) }
}

test('every field a check needs makes it unreadable when it is gone', () => {
  const checkOf = { AuditEvent: 'audit-with-ip-ua', License: 'license-fields', ServerInfo: 'license-fields', PlayerSession: 'player-history-fields', Ban: 'player-history-fields', ServerLog: 'player-history-fields', Player: 'player-history-fields' }
  let cases = 0
  for (const [model, fields] of Object.entries(MODEL_FIELDS)) {
    for (const [field, line] of Object.entries(fields)) {
      const r = answer(checkOf[model], dropFrom(model, line))
      assert.equal(r.verdict, 'unreadable', `${model}.${field}`)
      assert.match(r.facts[0], new RegExp(`${model} has no .*${field}`), `${model}.${field}`)
      cases++
    }
  }
  assert.equal(cases, 22)
})

test('identifier-types: each of the eight kinds the sentence names is needed, and is named when it is gone', () => {
  for (const kind of ['STEAM', 'DISCORD', 'LICENSE', 'FIVEM', 'XBL', 'LIVE', 'IP', 'HWID']) {
    const r = answer('identifier-types', withSchema(`  ${kind}\n`, ''))
    assert.equal(r.verdict, 'gap', kind)
    assert.match(r.facts[0], new RegExp(`cannot hold: ${kind}$`), kind)
  }
})

test('live-values-redis-only: every table and every word that could hold a live value is noticed', () => {
  const tables = { Player: '  playerName      String\n', PlayerSession: '  joinedAt        DateTime\n', PlayerIdentifier: '  value    String\n' }
  for (const [table, anchorLine] of Object.entries(tables)) {
    const r = answer('live-values-redis-only', withSchema(anchorLine, `${anchorLine}  health Int\n`))
    assert.equal(r.verdict, 'gap', table)
    assert.match(r.facts[0], new RegExp(`columns that could hold live values: ${table}\\.health$`), table)
  }
  for (const word of ['health', 'ping', 'position', 'coord', 'heading', 'armor', 'armour', 'Health', 'PING']) {
    assert.equal(verdict('live-values-redis-only', withSchema('  playerName      String\n', `  playerName      String\n  my${word}  Int\n`)), 'gap', word)
  }
  assert.equal(verdict('live-values-redis-only', edit(PATHS.handlers, '"EX", LIVE_PLAYERS_TTL_SECONDS', '"PX", LIVE_PLAYERS_TTL_SECONDS')), 'unreadable')
})

test('geo-retention: any of the words that say how long counts, alone', () => {
  const stored = {}
  for (const text of ['It is kept for 24.', 'It is kept for twenty-four.', 'It is kept for some hours.', 'It is kept for a day.']) assert.equal(verdict('geo-retention', stored, { '5.4': text }), 'holds', text)
  for (const text of ['It is kept for 240.', 'It is kept for a week.', 'It is kept briefly.', 'x24x']) assert.equal(verdict('geo-retention', stored, { '5.4': text }), 'gap', text)
  assert.equal(verdict('geo-retention', stored, { '5.4': 'It is kept for HOURS.', '5.5': 'x' }), 'holds')
})

test('retention-jobs: a missing constant or a missing period is named, one period alone is not enough, and a constant that is gone is unreadable', () => {
  const M = PATHS.maintenance
  const missing = answer('retention-jobs', edit(M, 'RETENTION_MS = 90', 'RETENTION_X = 90'))
  assert.equal(missing.verdict, 'unreadable')
  assert.match(missing.facts[0], /RETENTION_MS not found/)
  const onlyMetrics = answer('retention-jobs', {}, { '8.1': 'Statistics and server metrics are deleted after 90 days.' })
  assert.equal(onlyMetrics.verdict, 'unreadable')
  assert.match(onlyMetrics.facts[0], /no longer states both periods/)
  assert.equal(verdict('retention-jobs', {}, { '8.1': 'Developer log batches are deleted after 14 days.' }), 'unreadable')
  assert.equal(answer('retention-jobs', {}, { '8.1': 'Statistics and server metrics are deleted after 90 days. Developer log batches are deleted after 14 days.' }).verdict, 'holds')
})

test('evidence-deleted-on-unban: what cannot be found is named', () => {
  assert.match(answer('evidence-deleted-on-unban', edit(PATHS.handlers, 'handleUnban', 'handleOther')).facts[0], /handleUnban not found/)
  assert.match(answer('evidence-deleted-on-unban', edit(PATHS.bansRoute, 'bansRouter.delete(', 'bansRouter.post(')).facts[0], /ban delete route not found/)
  assert.match(answer('evidence-deleted-on-unban', edit(PATHS.handlers, 'deleteEvidenceCapture', 'otherCall')).facts[0], /order of evidence deletion and revocation cannot be read/)
  assert.match(answer('evidence-deleted-on-unban', edit(PATHS.handlers, 'data: { revokedAt', 'data: { when')).facts[0], /order of evidence deletion/)
  assert.match(answer('evidence-deleted-on-unban', edit(PATHS.bansRoute, 'method: "DELETE"', 'method: "GET"')).facts[0], /order of evidence deletion/)
  assert.match(answer('evidence-deleted-on-unban', edit(PATHS.bansRoute, 'revokedAt: new Date()', 'when: new Date()')).facts[0], /order of evidence deletion/)
  const late = 'x'.repeat(2700)
  const handlerLate = baseFiles()[PATHS.handlers].replace('export async function handleUnban(license, payload) {\n', `export async function handleUnban(license, payload) {\n  const pad = "${late}";\n`)
  assert.equal(verdict('evidence-deleted-on-unban', { [PATHS.handlers]: handlerLate }), 'unreadable', 'the handler body is only read as far as a handler reasonably goes')
  const routeLate = baseFiles()[PATHS.bansRoute].replace('bansRouter.delete("/bans/:id", async (req, res) => {\n', `bansRouter.delete("/bans/:id", async (req, res) => {\n  const pad = "${late}";\n`)
  assert.equal(verdict('evidence-deleted-on-unban', { [PATHS.bansRoute]: routeLate }), 'unreadable')
})

test('revoked-bans-kept: prisma-style access and capital letters are read too', () => {
  assert.equal(verdict('revoked-bans-kept', { 'Panel/apps/server/src/lib/purge.ts': 'await prisma.ban.deleteMany({});' }, { '8.2': 'nothing' }), 'holds')
  assert.equal(verdict('revoked-bans-kept', { 'Panel/apps/server/src/lib/purge.ts': 'await database.ban.deleteMany({});' }, { '8.2': 'nothing' }), 'gap', 'another name for the client is not a deletion this check knows')
  assert.equal(verdict('revoked-bans-kept', {}, { '8.2': 'Lifted bans stay as Revoked records.' }), 'holds')
  assert.equal(verdict('revoked-bans-kept', {}, { '8.2': 'Nothing here.', '8.3': 'revoked' }), 'gap', 'only the ban sentence counts')
})

test('license-delete-cascades: every table named is needed, and a table that points at the wrong parent does not count', () => {
  const lines = {
    Player: 'model Player {\n  id              String @id\n  licenseId       String\n  license         License @relation(fields: [licenseId], references: [id], onDelete: Cascade)\n',
    PlayerSession: 'model PlayerSession {\n  id              String   @id\n  licenseId       String\n  license         License  @relation(fields: [licenseId], references: [id], onDelete: Cascade)\n',
    ServerLog: 'model ServerLog {\n  id         String  @id\n  licenseId  String\n  license    License @relation(fields: [licenseId], references: [id], onDelete: Cascade)\n',
    Ban: 'model Ban {\n  id            String   @id\n  licenseId     String\n  license       License  @relation(fields: [licenseId], references: [id], onDelete: Cascade)\n',
    DevLogBatch: 'model DevLogBatch {\n  id        String  @id\n  licenseId String\n  license   License @relation(fields: [licenseId], references: [id], onDelete: Cascade)\n',
  }
  for (const [name, head] of Object.entries(lines)) {
    const r = answer('license-delete-cascades', withSchema(head, head.replace('onDelete: Cascade', 'onDelete: SetNull')))
    assert.equal(r.verdict, 'gap', name)
    assert.equal(r.facts[0], `${name} does not cascade from License`, name)
  }
  const wrongParent = withSchema('model BanIdentifier {\n  id    String @id\n  banId String\n  ban   Ban    @relation(fields: [banId], references: [id], onDelete: Cascade)', 'model BanIdentifier {\n  id    String @id\n  banId String\n  player Player @relation(fields: [banId], references: [id], onDelete: Cascade)')
  assert.equal(answer('license-delete-cascades', wrongParent).facts[0], 'BanIdentifier does not cascade from Ban')
  const other = withSchema('model ServerInfo {', 'model Note {\n  id String @id\n  licenseId String\n  player Player @relation(fields: [licenseId], references: [id], onDelete: Cascade)\n}\nmodel ServerInfo {')
  const r = answer('license-delete-cascades', other)
  assert.equal(r.verdict, 'gap')
  assert.match(r.facts.join(' '), /tables with a licenseId and no relation: Note/)
})

test('account-delete-leftovers: every personal column is noticed on a table whose account link is cut, and only for the User relation', () => {
  const quiet = { '8.4': 'Account data is kept until the account is deleted.' }
  const model = (column, target = 'User', action = 'SetNull') => withSchema('model Member {\n  id          String       @id', `model Member {\n  id          String       @id\n  ${column} String\n  ownerId     String?\n  owner       ${target}? @relation(fields: [ownerId], references: [id], onDelete: ${action})`)
  for (const column of ['displayName', 'discordId', 'playerName', 'email', 'username']) {
    const r = answer('account-delete-leftovers', model(column), quiet)
    assert.equal(r.verdict, 'gap', column)
    assert.match(r.facts[0], new RegExp(`Member: ${column} remains when the account goes \\(owner is set to null\\)`), column)
  }
  assert.equal(verdict('account-delete-leftovers', model('displayName', 'License'), quiet), 'holds', 'a SetNull towards a license is not an account')
  assert.equal(verdict('account-delete-leftovers', model('notes'), quiet), 'holds', 'a column that is not personal')
  for (const word of ['member', 'redemption', 'transcript', 'Discord ID', 'MEMBER']) assert.equal(verdict('account-delete-leftovers', model('displayName'), { '8.4': `Some ${word} data remains.` }), 'holds', word)
  assert.equal(verdict('account-delete-leftovers', model('displayName'), { '8.4': 'Nothing here.', '8.3': 'member' }), 'gap', 'only sentence 8.4 counts')
  assert.deepEqual(answer('account-delete-leftovers', {}, quiet).facts, ['everything linked to an account goes with it'])
})

test('legacy-support-tables: use in the web app, of ticket messages, and any one of the closing words, is read', () => {
  const quiet = { '8.1': 'x', '8.2': 'x', '8.3': 'x', '8.4': 'x', '8.5': 'x' }
  assert.equal(verdict('legacy-support-tables', { ...TICKETS, 'Panel/apps/web/app/x.ts': 'await db.ticket.findMany()' }, quiet), 'holds')
  assert.equal(verdict('legacy-support-tables', { ...TICKETS, 'Panel/apps/server/src/x.ts': 'await db.ticketMessage.findMany()' }, quiet), 'holds')
  assert.equal(verdict('legacy-support-tables', { ...TICKETS, 'Panel/apps/ingress-api/src/x.ts': 'await db.chatMessage.deleteMany()' }, quiet), 'holds')
  assert.equal(verdict('legacy-support-tables', { ...TICKETS, 'Panel/apps/web/lib/x.ts': 'await db.ticketTranscript.deleteMany()' }, quiet), 'holds')
  assert.equal(verdict('legacy-support-tables', { ...TICKETS, 'Panel/apps/server/src/x.ts': 'await db.ticketing.findMany()' }, quiet), 'gap')
  for (const text of ['Tickets are kept.', 'TICKET data stays.', 'Chat is kept.', 'CHAT too.']) assert.equal(verdict('legacy-support-tables', TICKETS, { ...quiet, '8.2': text }), 'holds', text)
  for (const section of ['8.1', '8.2', '8.3', '8.4', '8.5']) assert.equal(verdict('legacy-support-tables', TICKETS, { ...quiet, [section]: 'Old tickets stay.' }), 'holds', section)
  assert.equal(verdict('legacy-support-tables', TICKETS, { ...quiet, '7.1': 'tickets' }), 'gap', 'only section 8 counts')
})

test('no-third-party-scripts-fonts: whitespace around the font sources does not matter', () => {
  const C = PATHS.csp
  assert.equal(verdict('no-third-party-scripts-fonts', edit(C, "\"font-src 'self' data:\"", "\"font-src 'self' data: \"")), 'holds')
})

test('browser and server host checks: only hosts of their own kind count, and the sentence must be in the right sections', () => {
  const C = PATHS.csp
  const noSteam = { '7.4': 'ipinfo.app.' }
  assert.equal(verdict('browser-third-party-contacts', edit(C, 'https://cdn.discordapp.com', 'https://cdn.discordapp.com https://api.steampowered.com'), noSteam), 'holds', 'a server host in the browser policy is not a browser contact')
  assert.equal(verdict('server-third-party-contacts', { 'Panel/apps/server/src/x.ts': 'const u = "https://docs.fivem.net/x.png"' }, { '2.3': 'Discord', '7.1': 'Discord', '7.2': 'Google', '7.3': 'NVIDIA', '7.4': 'ipinfo' }), 'holds', 'a browser host in server code is not a server contact')
  const steam = { 'Panel/apps/ingress-api/src/steam.ts': 'const u = "https://api.steampowered.com/x";\n' }
  assert.equal(verdict('server-third-party-contacts', steam, { '7.4': 'ipinfo.app.', '2.1': 'Steam' }), 'gap', 'a mention in section 2 does not name a recipient')
  assert.equal(verdict('server-third-party-contacts', steam, { '7.4': 'ipinfo.app and Steam.' }), 'holds')
  assert.equal(verdict('server-third-party-contacts', steam, { '7.4': 'ipinfo.app.', '7.1': 'Discord and Valve.' }), 'holds', 'any sentence of section 7')
})

test('a constant is found by its whole name, not by the end of a longer one', () => {
  const M = PATHS.maintenance
  const r = answer('retention-jobs', { [M]: baseFiles()[M].replace('const RETENTION_MS = 90 * 86_400_000;\n', '') })
  assert.equal(r.verdict, 'unreadable')
  assert.match(r.facts[0], /RETENTION_MS not found/)
  assert.deepEqual(answer('retention-jobs').evidence.map((e) => e.line), [1, 2])
})
