import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSchema, personalColumnCandidates } from './load.mjs'

const candidates = (text) => personalColumnCandidates(parseSchema(text)).map((c) => `${c.id}:${c.type}`)

test('text columns whose name suggests a person, and every Json column, are candidates; sorted by model and column', () => {
  assert.deepEqual(candidates(`model U {
    id            String   @id
    email         String
    createdAt     DateTime
    retryCount    Int
    nameLimit     String
    userId        String
    discordId     String?
    accountId     String
    actorId       String?
    data          Json
    tags          String[]
    ipAddress     String?
    sessionToken  String
    secretKeys    String[]
    emailVerified Boolean
    lastIp        String
    clipboard     String
    lastSeenAt    String
    nickname      Int
  }
  model A {
    z Json?
    phone String
  }`), [
    'A.phone:String', 'A.z:Json?',
    'U.accountId:String', 'U.actorId:String?', 'U.data:Json', 'U.discordId:String?', 'U.email:String', 'U.ipAddress:String?', 'U.lastIp:String', 'U.secretKeys:String[]', 'U.sessionToken:String',
  ])
})

test('names that only contain a pattern inside a longer word are not matched where the pattern is anchored', () => {
  assert.deepEqual(candidates('model M {\n  description String\n  skip String\n  ipx String\n  ip String\n  clientIp String\n  client_ip String\n  ip_v6 String\n  serverIpV6 String\n  tripod String\n}'), ['M.client_ip:String', 'M.clientIp:String', 'M.ip:String', 'M.ip_v6:String', 'M.serverIpV6:String'])
  assert.deepEqual(candidates('model M {\n  displayName String\n  hostname String\n  Name String\n}'), ['M.displayName:String', 'M.hostname:String', 'M.Name:String'])
  assert.deepEqual(candidates('model M {\n  createdBy String\n  by String\n  nearby String\n}'), ['M.by:String', 'M.createdBy:String', 'M.nearby:String'])
})

test('types other than String and Json are never candidates, whatever they are called', () => {
  assert.deepEqual(candidates('model M {\n  email Int\n  ipAddress Boolean\n  name DateTime\n  password Bytes\n  token BigInt\n  secret Float\n}'), [])
})

test('ids and counts are left out, except the three that name a person', () => {
  assert.deepEqual(candidates('model M {\n  userId String\n  licenseId String\n  tokenCount String\n  expiresAt String\n  rateLimit String\n  tokenIssuedAt String\n  keyLimit String\n  emailId String\n  tokenId String\n  reasonCount String\n  discordId String\n  actorId String\n  accountId String\n}'), ['M.accountId:String', 'M.actorId:String', 'M.discordId:String'])
})

test('a schema without models has no candidates', () => {
  assert.deepEqual(candidates(''), [])
  assert.deepEqual(candidates('enum E {\n  A\n}'), [])
})

test('every word the pattern looks for is found as a String column, and plain words are not', () => {
  const found = ['address', 'userAgent', 'email', 'displayName', 'image', 'avatar', 'discordTag', 'accessToken', 'secret', 'passwordSalt', 'passwordHash', 'bodyContent', 'message', 'someValue', 'identifier', 'reason', 'createdBy', 'title', 'bannerUrl', 'metadata', 'apiKey', 'promoCode', 'lat', 'lon', 'phone', 'birthday', 'city', 'country', 'location', 'position', 'coords', 'accountId', 'actorId', 'discordId']
  const plain = ['status', 'type', 'kind', 'version', 'severity', 'category', 'scope', 'permissions', 'provider', 'platform', 'language', 'notes']
  const text = `model M {\n${[...found, ...plain].map((n) => `  ${n} String`).join('\n')}\n}`
  assert.deepEqual(candidates(text).map((c) => c.split(':')[0].slice(2)).sort(), [...found].sort())
})
