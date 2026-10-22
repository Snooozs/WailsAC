import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DOWNSTREAM_DEFAULT, LIBRARY_ENV, PATHS, PLATFORM, SERVICES, checkContract, hasRealDefault, inventory, prismaEnvIn, readsIn } from './load.mjs'
import { COMPOSE, EXAMPLE, FILES, edit, scenario } from './fixtures.mjs'

const run = (changes = {}) => checkContract(scenario(changes))
const rule = (id, changes = {}) => run(changes).filter((f) => f.rule === id)
const SERVER = 'Panel/apps/server/src/index.ts'
const BOT = 'discord-bot/src/config.js'
const withRead = (line, path = SERVER) => ({ [path]: `${FILES[path]}${line}\n` })
const withExample = (extra) => ({ [PATHS.example]: `${EXAMPLE}${extra}\n` })

test('the fixture repository, in which everything agrees, has no finding', () => {
  assert.deepEqual(run(), [])
})

test('hasRealDefault: a value is a default, an empty value is a switch that stays off', () => {
  const read = (form, fallback) => ({ form, fallback })
  assert.equal(hasRealDefault([read('nullish-default', '"x"')]), true)
  assert.equal(hasRealDefault([read('falsy-default', '3000')]), true)
  for (const empty of ['""', "''", '``', 'null', 'undefined', 'false', '0']) assert.equal(hasRealDefault([read('nullish-default', empty)]), false, empty)
  assert.equal(hasRealDefault([read('bare', null)]), false)
  assert.equal(hasRealDefault([read('dynamic', null)]), false)
  assert.equal(hasRealDefault([read('nullish-default', null)]), false)
  assert.equal(hasRealDefault([]), false)
  assert.equal(hasRealDefault([read('nullish-default', '"x"'), read('bare', null)]), false)
  assert.equal(hasRealDefault([read('nullish-default', '"x"'), read('falsy-default', '1')]), true)
})

test('prismaEnvIn: names in env("…") once each, whatever the spacing', () => {
  const text = 'datasource db {\n  url = env("DATABASE_URL")\n  direct = env( "DIRECT_URL" )\n  again = env("DATABASE_URL")\n  not = env("lower")\n  other = environment("X")\n  glued = myenv("GLUED")\n}\n'
  assert.deepEqual(prismaEnvIn(text), ['DATABASE_URL', 'DIRECT_URL'])
  assert.deepEqual(prismaEnvIn(''), [])
})

// ---- E1 ----------------------------------------------------------------------------------------------------------------

test('E1: the four combinations of documented and default give error, warn, warn, info', () => {
  const cases = [
    ['undocumented, no default', withRead('const a = process.env.NEWVAR'), 'warn', /without it the feature the read belongs to is off or broken/],
    ['undocumented, default', withRead('const a = process.env.NEWVAR ?? "d"'), 'info', /only the default in the code is possible in production/],
    ['documented, no default', { ...withRead('const a = process.env.NEWVAR'), ...withExample('NEWVAR=') }, 'error', /tells the operator to set it, so a value there cannot take effect$/],
    ['documented, default', { ...withRead('const a = process.env.NEWVAR || "d"'), ...withExample('NEWVAR=') }, 'warn', /\(the code has a default, which is all production gets\)$/],
  ]
  for (const [label, changes, severity, message] of cases) {
    const found = rule('E1', changes).filter((f) => f.name === 'NEWVAR')
    assert.equal(found.length, 1, label)
    assert.equal(found[0].severity, severity, label)
    assert.equal(found[0].service, 'server', label)
    assert.match(found[0].message, message, label)
    assert.match(found[0].message, /^server reads NEWVAR \(Panel\/apps\/server\/src\/index\.ts:4\) and the compose file never passes it/, label)
  }
})

test('E1: the evidence is the read, then the line of the example when it is documented', () => {
  const documented = rule('E1', { ...withRead('const a = process.env.NEWVAR'), ...withExample('NEWVAR=hello') })[0]
  assert.deepEqual(documented.evidence, [{ file: SERVER, line: 4, text: 'const a = process.env.NEWVAR' }, { file: PATHS.example, line: 5, text: 'NEWVAR=hello' }])
  const commented = rule('E1', { ...withRead('const a = process.env.NEWVAR'), ...withExample('# NEWVAR=hello') })[0]
  assert.equal(commented.evidence[1].text, '# NEWVAR=hello')
  assert.equal(commented.severity, 'error')
  assert.deepEqual(rule('E1', withRead('const a = process.env.NEWVAR'))[0].evidence, [{ file: SERVER, line: 4, text: 'const a = process.env.NEWVAR' }])
})

test('E1: the first read is the one named, the others only count towards the default', () => {
  const found = rule('E1', withRead('const a = process.env.NEWVAR ?? "d"\nconst b = process.env.NEWVAR'))[0]
  assert.match(found.message, /\(Panel\/apps\/server\/src\/index\.ts:4\)/)
  assert.equal(found.severity, 'warn', 'one read without a fallback means the default does not cover every read')
  const covered = rule('E1', withRead('const a = process.env.NEWVAR ?? "d"\nconst b = process.env.NEWVAR || "e"'))[0]
  assert.equal(covered.severity, 'info')
})

test('E1: empty fallbacks are not defaults', () => {
  for (const empty of ['""', 'null', 'false', '0']) {
    const found = rule('E1', withRead(`const a = process.env.NEWVAR ?? ${empty}`))[0]
    assert.equal(found.severity, 'warn', empty)
  }
})

test('E1: a bare read of a variable with a reviewed downstream default is as good as a default', () => {
  assert.deepEqual(Object.keys(DOWNSTREAM_DEFAULT), ['EVIDENCE_UPLOAD_BUDGET_BYTES_PER_HOUR'])
  const found = rule('E1', withRead('const a = process.env.EVIDENCE_UPLOAD_BUDGET_BYTES_PER_HOUR', 'Panel/apps/ingress-api/src/index.ts'))
  assert.equal(found.length, 1)
  assert.equal(found[0].severity, 'info')
  assert.match(found[0].message, /only the default in the code is possible in production/)
})

test('E1: what the compose file, the Dockerfile or a build argument provides is not missing', () => {
  assert.deepEqual(rule('E1', withRead('const a = process.env.PORT')), [])
  assert.deepEqual(rule('E1', { ...withRead('const a = process.env.FROM_IMAGE'), ...edit('Panel/apps/server/Dockerfile', 'ENV NODE_ENV=production', 'ENV FROM_IMAGE=1') }), [])
  assert.deepEqual(rule('E1', withRead('const a = process.env.NEXT_PUBLIC_API_URL', 'Panel/apps/web/app/page.tsx')), [])
  assert.equal(rule('E1', withRead('const a = process.env.REDIS_URL')).length, 1, 'REDIS_URL is passed to ingress-api only, not to server')
})

test('E1: an ARG that the compose file does not fill is not a provided value', () => {
  const found = rule('E1', { ...withRead('const a = process.env.ONLY_ARG', 'Panel/apps/web/app/page.tsx'), 'Panel/apps/web/Dockerfile': `${FILES['Panel/apps/web/Dockerfile']}ARG ONLY_ARG\n` })
  assert.deepEqual(found.map((f) => f.name), ['ONLY_ARG'])
})

test('E1: a build argument the Dockerfile does not declare never reaches the image', () => {
  const found = rule('E1', { [PATHS.compose]: COMPOSE.replace('NEXT_PUBLIC_API_URL: ${API_URL}', 'NEXT_PUBLIC_API_URL: ${API_URL}\n        UNDECLARED: x'), ...withRead('const a = process.env.UNDECLARED', 'Panel/apps/web/app/page.tsx') })
  assert.deepEqual(found.map((f) => f.name), ['UNDECLARED'])
  assert.deepEqual(rule('E1', { 'Panel/apps/web/Dockerfile': 'FROM node:22\nENV NODE_ENV=production\n' }).map((f) => f.name), ['NEXT_PUBLIC_API_URL'])
})

test('E1: platform variables, the sign-in library and computed keys are never reported', () => {
  for (const name of PLATFORM) assert.deepEqual(rule('E1', withRead(`const a = process.env.${name}`)), [], name)
  for (const name of Object.keys(LIBRARY_ENV)) assert.deepEqual(rule('E1', withRead(`const a = process.env.${name}`)), [], name)
  assert.deepEqual(rule('E1', withRead('const a = process.env[someName]')), [])
  assert.deepEqual([...PLATFORM].sort(), ['CI', 'HOME', 'NEXT_RUNTIME', 'NODE_OPTIONS', 'NODE_TEST_CONTEXT', 'PATH', 'TZ', 'VITEST'])
  assert.deepEqual(Object.keys(LIBRARY_ENV), ['BETTER_AUTH_URL', 'BETTER_AUTH_SECRET'])
})

test('E1: only the folders of the service are read, and tests are not', () => {
  assert.deepEqual(rule('E1', { 'Panel/apps/other/src/x.ts': 'process.env.ELSEWHERE' }), [])
  assert.deepEqual(rule('E1', { 'Panel/apps/server/src/index.test.ts': 'process.env.IN_TEST' }), [])
  assert.deepEqual(rule('E1', { 'Panel/apps/server/src/readme.md': 'process.env.IN_DOCS' }), [])
  const shared = rule('E1', { 'Panel/packages/crypto/src/key.ts': 'export const k = process.env.PACKAGE_KEY' })
  assert.deepEqual(shared.map((f) => `${f.service}:${f.name}`), ['ingress-api:PACKAGE_KEY', 'server:PACKAGE_KEY'])
  assert.deepEqual(rule('E1', { 'Panel/packages/types/src/x.ts': 'process.env.TYPES_KEY' }).map((f) => f.service), ['ingress-api', 'server'])
  assert.deepEqual(rule('E1', { 'Panel/packages/database/src/x.ts': 'process.env.DB_KEY' }).map((f) => f.service), ['ingress-api', 'server'])
  assert.deepEqual(rule('E1', { 'Panel/apps/web/components/c.tsx': 'process.env.WEB_COMPONENT' }).map((f) => f.service), ['web'])
  assert.deepEqual(rule('E1', { 'Panel/apps/web/lib/l.ts': 'process.env.WEB_LIB' }).map((f) => f.service), ['web'])
  assert.deepEqual(rule('E1', { 'Panel/apps/web/app/a/page.tsx': 'process.env.WEB_APP' }).map((f) => f.service), ['web'])
  assert.deepEqual(rule('E1', { 'Panel/apps/ingress-api/src/x.mjs': 'process.env.MJS_READ' }).map((f) => f.service), ['ingress-api'])
  assert.deepEqual(rule('E1', { 'Panel/apps/ingress-api/src/x.js': 'process.env.JS_READ' }).map((f) => f.service), ['ingress-api'])
  assert.deepEqual(rule('E1', { 'Panel/apps/ingress-api/src/x.tsx': 'process.env.TSX_READ' }).map((f) => f.service), ['ingress-api'])
})

test('E1: a variable Prisma reads reaches the two Express services, not the web service', () => {
  const schema = { 'Panel/packages/database/prisma/schema.prisma': 'datasource db {\n  url = env("DATABASE_URL")\n  shadow = env("SHADOW_URL")\n}\n' }
  const found = rule('E1', schema)
  assert.deepEqual(found.map((f) => `${f.service}:${f.name}`), ['ingress-api:SHADOW_URL', 'server:SHADOW_URL'])
  assert.deepEqual(found[0].evidence, [{ file: PATHS.schema, line: 3, text: 'shadow = env("SHADOW_URL")' }])
  assert.match(found[0].message, /^ingress-api reads SHADOW_URL \(Panel\/packages\/database\/prisma\/schema\.prisma:3\)/)
  assert.deepEqual(rule('E1', { ...schema, ...withExample('SHADOW_URL=') }).map((f) => f.severity), ['error', 'error'])
})

test('E1: a Prisma variable nobody documents is a warning, not an error', () => {
  const found = rule('E1', { 'Panel/packages/database/prisma/schema.prisma': 'url = env("DATABASE_URL")\nx = env("PRISMA_THING")\n' })
  assert.deepEqual(found.map((f) => `${f.severity}:${f.service}:${f.name}`), ['warn:ingress-api:PRISMA_THING', 'warn:server:PRISMA_THING'])
})

test('E1: without a service in the compose file nothing is passed to it', () => {
  const noWeb = COMPOSE.replace(/ {2}web:[\s\S]*$/, '')
  const found = rule('E1', { [PATHS.compose]: noWeb })
  assert.deepEqual(found.map((f) => `${f.service}:${f.name}`), ['web:NEXT_PUBLIC_API_URL'])
})

test('E1: the bot has no compose file, its example is the only place a name can be provided', () => {
  const found = rule('E1', { [BOT]: FILES[BOT].replace('limit:', 'extra: env.NEW_BOT_VAR, limit:') })
  assert.equal(found.length, 1)
  assert.equal(found[0].service, 'discord-bot')
  assert.equal(found[0].severity, 'warn')
  assert.equal(found[0].name, 'NEW_BOT_VAR')
  assert.match(found[0].message, /^read in discord-bot\/src\/config\.js:2 and not in discord-bot\/\.env\.example: nobody setting up the bot is told about it$/)
  assert.deepEqual(found[0].evidence, [{ file: BOT, line: 2, text: found[0].evidence[0].text }])
  const commented = rule('E1', { [BOT]: FILES[BOT].replace('limit:', 'extra: env.TICKET_LIMIT, limit:') })
  assert.deepEqual(commented, [], 'a commented-out entry still documents the name')
  const direct = rule('E1', { 'discord-bot/src/other.js': 'const t = process.env.BOT_DIRECT' })
  assert.deepEqual(direct.map((f) => f.name), ['BOT_DIRECT'])
  assert.deepEqual(rule('E1', { 'discord-bot/src/other.js': 'const t = env.NOT_A_PARAM_FILE' }), [])
  assert.deepEqual(rule('E1', { 'discord-bot/src/other.js': 'const t = process.env.TZ' }), [])
})

test('the compose file and the example evidence are cut at 160 characters', () => {
  const found = rule('E1', { ...withRead('const a = process.env.NEWVAR'), ...withExample(`NEWVAR=${'v'.repeat(300)}`) })[0]
  assert.equal(found.evidence[1].text.length, 160)
  assert.ok(found.evidence[1].text.startsWith('NEWVAR=vvv'))
})

test('a compose service that happens to carry the bot\'s name is not judged: the bot gets its variables from its own example', () => {
  const compose = `${COMPOSE}  discord-bot:\n    environment:\n      TICKET_LIMIT: \${BOT_LIMIT}\n      NEVER_USED: x\n`
  assert.deepEqual(rule('E4', { [PATHS.compose]: compose }), [])
  assert.deepEqual(rule('E5', { [PATHS.compose]: compose }), [])
  assert.deepEqual(rule('E1', { [PATHS.compose]: compose }), [])
})

// ---- E2 ----------------------------------------------------------------------------------------------------------------

test('E2: a substitution the example does not list; a default makes it info, anything else warn', () => {
  const plain = rule('E2', edit(PATHS.compose, 'redis://redis:6379', '${REDIS_HOST}'))
  assert.equal(plain.length, 1)
  assert.deepEqual([plain[0].severity, plain[0].service, plain[0].name], ['warn', 'ingress-api', 'REDIS_HOST'])
  assert.equal(plain[0].message, `${PATHS.compose}:19 substitutes \${REDIS_HOST} and ${PATHS.example} does not list it`)
  assert.deepEqual(plain[0].evidence, [{ file: PATHS.compose, line: 19, text: '${REDIS_HOST}' }])
  const withDefault = rule('E2', edit(PATHS.compose, 'redis://redis:6379', '${REDIS_HOST:-redis}'))
  assert.deepEqual([withDefault[0].severity, withDefault[0].message], ['info', `${PATHS.compose}:19 substitutes \${REDIS_HOST} (with a default) and ${PATHS.example} does not list it`])
  assert.equal(rule('E2', edit(PATHS.compose, 'redis://redis:6379', '${REDIS_HOST:?set it}'))[0].severity, 'warn')
  assert.equal(rule('E2', edit(PATHS.compose, 'redis://redis:6379', '${REDIS_HOST-redis}'))[0].severity, 'info')
})

test('E2: a name is reported once, for the first service that uses it, and a commented-out example line documents it', () => {
  const twice = rule('E2', { [PATHS.compose]: COMPOSE.replace('PORT: "3000"', 'PORT: ${SHARED_PORT}').replace('REDIS_URL: redis://redis:6379', 'REDIS_URL: ${SHARED_PORT}') })
  assert.deepEqual(twice.map((f) => `${f.service}:${f.name}`), ['server:SHARED_PORT'])
  assert.deepEqual(rule('E2', { ...edit(PATHS.compose, 'redis://redis:6379', '${REDIS_HOST}'), ...withExample('# REDIS_HOST=redis') }), [])
  assert.deepEqual(rule('E2', { ...edit(PATHS.compose, 'redis://redis:6379', '${REDIS_HOST}'), ...withExample('REDIS_HOST=redis') }), [])
})

test('E2: services that are not the four deployed ones count too', () => {
  const found = rule('E2', edit(PATHS.compose, 'POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}', 'POSTGRES_PASSWORD: ${DB_SECRET}'))
  assert.deepEqual(found.map((f) => `${f.service}:${f.name}`), ['postgres:DB_SECRET'])
})

// ---- E3 ----------------------------------------------------------------------------------------------------------------

test('E3: an active example entry that nothing uses is a warning, with its line', () => {
  const found = rule('E3', withExample('UNUSED_ONE=1'))
  assert.equal(found.length, 1)
  assert.deepEqual([found[0].severity, found[0].service, found[0].name], ['warn', '(example)', 'UNUSED_ONE'])
  assert.equal(found[0].message, `${PATHS.example}:5 lists UNUSED_ONE and nothing substitutes it: no \${UNUSED_ONE} in the compose file, no mention in the deploy script`)
  assert.deepEqual(found[0].evidence, [{ file: PATHS.example, line: 5, text: 'UNUSED_ONE=1' }])
})

test('E3: when the compose file sets the name itself to a fixed value, the message says so', () => {
  const both = rule('E3', { ...withExample('PORT=4000') })
  assert.equal(both.length, 1)
  assert.match(both[0].message, /; the compose file sets PORT for server to a fixed value$/)
  const arg = rule('E3', withExample('NEXT_PUBLIC_API_URL=x'))
  assert.match(arg[0].message, /; the compose file sets NEXT_PUBLIC_API_URL for web to a fixed value$/)
  const several = rule('E3', { ...withExample('DATABASE_URL_FIXED=1'), [PATHS.compose]: COMPOSE.replace('REDIS_URL: redis://redis:6379', 'DATABASE_URL_FIXED: x').replace('PORT: "3000"', 'DATABASE_URL_FIXED: y') })
  assert.match(several[0].message, /; the compose file sets DATABASE_URL_FIXED for server, ingress-api to a fixed value$/)
})

test('E3: a commented-out entry is documentation of an optional setting and is not judged', () => {
  assert.deepEqual(rule('E3', withExample('# UNUSED_ONE=1')), [])
})

test('E3: the compose file or the deploy script uses it; the deploy script has to say the whole word', () => {
  assert.deepEqual(rule('E3', { ...withExample('SCRIPT_VAR='), 'dist/Panel/deploy-remote.sh': 'echo "$SCRIPT_VAR"\n' }), [])
  assert.deepEqual(rule('E3', { ...withExample('SCRIPT_VAR='), 'dist/Panel/deploy-remote.sh': 'echo SCRIPT_VAR_LONGER\n' }).map((f) => f.name), ['SCRIPT_VAR'])
  assert.deepEqual(rule('E3', { ...withExample('SCRIPT_VAR='), 'dist/Panel/deploy-remote.sh': 'echo MY_SCRIPT_VAR\n' }).map((f) => f.name), ['SCRIPT_VAR'])
  assert.deepEqual(rule('E3', { ...withExample('SCRIPT_VAR='), 'dist/Panel/deploy-remote.sh': 'SCRIPT_VAR=1\n' }), [])
  assert.deepEqual(rule('E3', { ...withExample('SCRIPT_VAR='), 'dist/Panel/deploy-remote.sh': null }).map((f) => f.name), ['SCRIPT_VAR'])
  assert.deepEqual(rule('E3', edit(PATHS.compose, 'redis://redis:6379', '${API_URL}')), [])
  assert.deepEqual(rule('E3', { [PATHS.compose]: COMPOSE.replace('${API_URL}', 'fixed') }).map((f) => f.name), ['API_URL'])
})

// ---- E4 ----------------------------------------------------------------------------------------------------------------

test('E4: passed to the container and named nowhere in its source is info', () => {
  const found = rule('E4', edit(PATHS.compose, 'PORT: "3000"', 'PORT: "3000"\n      NEVER_USED: "1"'))
  assert.equal(found.length, 1)
  assert.deepEqual([found[0].severity, found[0].service, found[0].name, found[0].evidence], ['info', 'server', 'NEVER_USED', []])
  assert.equal(found[0].message, 'the compose file passes NEVER_USED to server and nothing in its source names it')
})

test('E4: read, named as a word anywhere in the source or by Prisma, platform and library variables are not reported', () => {
  const add = (name) => edit(PATHS.compose, 'PORT: "3000"', `PORT: "3000"\n      ${name}: "1"`)
  assert.deepEqual(rule('E4', { ...add('NAMED_IN_TEXT'), ...withRead('const names = ["NAMED_IN_TEXT"]') }), [])
  assert.equal(rule('E4', { ...add('NAMED'), ...withRead('const names = ["NAMED_BUT_LONGER"]') }).length, 1)
  assert.equal(rule('E4', { ...add('NAMED'), ...withRead('const names = ["MORE_NAMED"]') }).length, 1)
  assert.deepEqual(rule('E4', { ...add('READ_IT'), ...withRead('const a = process.env.READ_IT') }), [])
  assert.deepEqual(rule('E4', { ...add('TZ') }), [])
  assert.deepEqual(rule('E4', { ...add('BETTER_AUTH_SECRET') }), [])
  assert.deepEqual(rule('E4', { ...add('PRISMA_ONLY'), 'Panel/packages/database/prisma/schema.prisma': 'url = env("PRISMA_ONLY")\n' }), [])
  assert.equal(rule('E4', { ...add('IN_TEST'), 'Panel/apps/server/src/x.test.ts': 'IN_TEST' }).length, 1)
  assert.deepEqual(rule('E4', { ...add('IN_PACKAGE'), 'Panel/packages/crypto/src/x.ts': 'const n = "IN_PACKAGE"' }), [])
  assert.equal(rule('E4', { ...add('IN_OTHER_APP'), 'Panel/apps/web/lib/x.ts': 'const n = "IN_OTHER_APP"' }).length, 1)
})

test('E4: only environment entries count; build args are checked by the web Dockerfile, not here', () => {
  assert.deepEqual(rule('E4', { [PATHS.compose]: COMPOSE.replace('NEXT_PUBLIC_API_URL: ${API_URL}', 'UNUSED_ARG: ${API_URL}') }), [])
})

// ---- E5 ----------------------------------------------------------------------------------------------------------------

const e5 = (composeValue, code) => rule('E5', { [PATHS.compose]: COMPOSE.replace('REDIS_URL: redis://redis:6379', `REDIS_URL: ${composeValue}`), 'Panel/apps/ingress-api/src/index.ts': `const db = process.env.DATABASE_URL\n${code}\n` })

test('E5: a bare substitution feeding a `??` fallback means the fallback is never used', () => {
  const found = e5('${REDIS_HOST}', 'const redis = process.env.REDIS_URL ?? "redis://fallback"')
  assert.equal(found.length, 1)
  assert.deepEqual([found[0].severity, found[0].service, found[0].name], ['warn', 'ingress-api', 'REDIS_URL'])
  assert.equal(found[0].message, 'REDIS_URL: ${REDIS_HOST} is passed without a default, and Panel/apps/ingress-api/src/index.ts:2 falls back with `??`: an unset REDIS_HOST arrives as an empty string and the fallback ("redis://fallback") is never used')
  assert.deepEqual(found[0].evidence, [{ file: 'Panel/apps/ingress-api/src/index.ts', line: 2, text: 'const redis = process.env.REDIS_URL ?? "redis://fallback"' }])
  assert.equal(e5('  ${REDIS_HOST}  ', 'const redis = process.env.REDIS_URL ?? "redis://fallback"').length, 1)
})

test('E5: not when compose has a default, adds text, the code uses `||`, the fallback is empty or the read is bare', () => {
  const code = 'const redis = process.env.REDIS_URL ?? "redis://fallback"'
  assert.deepEqual(e5('${REDIS_HOST:-redis}', code), [])
  assert.deepEqual(e5('${REDIS_HOST-redis}', code), [])
  assert.deepEqual(e5('${REDIS_HOST:?missing}', code), [])
  assert.deepEqual(e5('redis://${REDIS_HOST}', code), [])
  assert.deepEqual(e5('${REDIS_HOST}x', code), [])
  assert.deepEqual(e5('${REDIS_HOST}', 'const redis = process.env.REDIS_URL || "redis://fallback"'), [])
  assert.deepEqual(e5('${REDIS_HOST}', 'const redis = process.env.REDIS_URL ?? ""'), [])
  assert.deepEqual(e5('${REDIS_HOST}', 'const redis = process.env.REDIS_URL'), [])
  assert.deepEqual(e5('literal', code), [])
})

test('E5: one `??` read with a real default is enough, even next to a bare read', () => {
  assert.equal(e5('${REDIS_HOST}', 'const a = process.env.REDIS_URL\nconst b = process.env.REDIS_URL ?? "x"').length, 1)
  assert.equal(e5('${REDIS_HOST}', 'const a = process.env.REDIS_URL ?? ""\nconst b = process.env.REDIS_URL ?? "x"')[0].evidence[0].line, 3)
})

// ---- order, inventory --------------------------------------------------------------------------------------------------

test('findings come errors first, then by rule, service and name', () => {
  const changes = {
    ...withRead('const a = process.env.B_NEW\nconst b = process.env.A_NEW'),
    ...withExample('A_NEW=\nZ_UNUSED=\nY_UNUSED='),
    [PATHS.compose]: COMPOSE.replace('redis://redis:6379', '${W_HOST}').replace('PORT: "3000"', 'PORT: "3000"\n      Q_UNUSED: "1"'),
  }
  const found = run(changes)
  assert.deepEqual(found.map((f) => `${f.severity} ${f.rule} ${f.service} ${f.name}`), [
    'error E1 server A_NEW',
    'warn E1 server B_NEW',
    'warn E2 ingress-api W_HOST',
    'warn E3 (example) A_NEW',
    'warn E3 (example) Y_UNUSED',
    'warn E3 (example) Z_UNUSED',
    'info E4 server Q_UNUSED',
  ])
  const sevOrder = { error: 0, warn: 1, info: 2 }
  for (let i = 1; i < found.length; i++) assert.ok(sevOrder[found[i - 1].severity] <= sevOrder[found[i].severity])
})

test('inventory: one row per variable a service reads or is given, with who provides it', () => {
  const rows = inventory(scenario()).map((r) => [r.service, r.name, r.reads, r.forms.join('|'), r.providedBy, r.documented])
  assert.deepEqual(rows, [
    ['server', 'DATABASE_URL', 2, 'bare', 'compose environment', true],
    ['server', 'NODE_ENV', 0, '', 'Dockerfile ENV', false],
    ['server', 'PORT', 1, 'nullish-default', 'compose environment', false],
    ['server', 'SECRET_KEY', 1, 'bare', 'compose environment', true],
    ['ingress-api', 'DATABASE_URL', 2, 'bare', 'compose environment', true],
    ['ingress-api', 'NODE_ENV', 0, '', 'Dockerfile ENV', false],
    ['ingress-api', 'REDIS_URL', 1, 'bare', 'compose environment', false],
    ['web', 'NEXT_PUBLIC_API_URL', 1, 'bare', 'build arg', false],
    ['web', 'NODE_ENV', 0, '', 'Dockerfile ENV', false],
    ['discord-bot', 'DISCORD_TOKEN', 1, 'bare', 'discord-bot/.env.example', true],
    ['discord-bot', 'TICKET_LIMIT', 1, 'nullish-default', 'discord-bot/.env.example', true],
  ])
})

test('inventory: unprovided, platform and library variables, mixed forms, computed keys left out', () => {
  const changes = withRead('const a = process.env.LOOSE\nconst b = process.env.LOOSE ?? 1\nconst c = process.env.TZ\nconst d = process.env.BETTER_AUTH_URL\nconst e = process.env[x]')
  const rows = inventory(scenario(changes)).filter((r) => r.service === 'server')
  const by = Object.fromEntries(rows.map((r) => [r.name, r]))
  assert.deepEqual([by.LOOSE.reads, by.LOOSE.forms, by.LOOSE.providedBy, by.LOOSE.documented], [2, ['bare', 'nullish-default'], '—', false])
  assert.equal(by.TZ.providedBy, 'platform')
  assert.equal(by.BETTER_AUTH_URL.providedBy, 'library')
  assert.equal(by['<computed>'], undefined)
  assert.deepEqual(rows.map((r) => r.name), [...rows.map((r) => r.name)].sort())
  const ordered = inventory(scenario(withRead('const a = process.env.MIXED ?? 1\nconst b = process.env.MIXED\nconst c = process.env.MIXED'))).find((r) => r.service === 'server' && r.name === 'MIXED')
  assert.deepEqual(ordered.forms, ['bare', 'nullish-default'], 'sorted, once each')
  const documented = inventory(scenario({ ...changes, ...withExample('LOOSE=') })).find((r) => r.service === 'server' && r.name === 'LOOSE')
  assert.equal(documented.documented, true)
})

test('inventory: a build argument is reported as one, a variable only the Dockerfile sets as Dockerfile ENV, Prisma adds a read', () => {
  const rows = inventory(scenario({ 'Panel/packages/database/prisma/schema.prisma': 'url = env("DATABASE_URL")\nx = env("PRISMA_THING")\n' }))
  const find = (service, name) => rows.find((r) => r.service === service && r.name === name)
  assert.equal(find('server', 'PRISMA_THING').reads, 1)
  assert.equal(find('ingress-api', 'PRISMA_THING').reads, 1)
  assert.equal(find('web', 'PRISMA_THING'), undefined)
  assert.equal(find('web', 'NEXT_PUBLIC_API_URL').providedBy, 'build arg')
  assert.equal(find('web', 'NODE_ENV').providedBy, 'Dockerfile ENV')
  assert.equal(find('server', 'DATABASE_URL').reads, 2)
  const web = inventory(scenario(withRead('const a = process.env.DATABASE_URL', 'Panel/apps/web/lib/x.ts'))).find((r) => r.service === 'web' && r.name === 'DATABASE_URL')
  assert.equal(web.reads, 1, 'the web service does not run Prisma')
})

test('SERVICES names the four deployed services and where their code is', () => {
  assert.deepEqual(SERVICES.map((s) => [s.name, s.provider]), [['server', 'compose'], ['ingress-api', 'compose'], ['web', 'compose'], ['discord-bot', 'envfile']])
  assert.deepEqual(readsIn('x', ''), [])
})
