import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHost, scriptText } from '../src/host.mjs'

const WEBHOOK = 'https://discord.example/api/webhooks/1/made-up'
const SECRETS = { id: 'CLIENT-ID-MADE-UP', secret: 'CLIENT-SECRET-MADE-UP', refresh: 'REFRESH-TOKEN-MADE-UP==' }
const ENV = (extra = '') => `GOOGLE_DRIVE_CLIENT_ID=${SECRETS.id}\nGOOGLE_DRIVE_CLIENT_SECRET="${SECRETS.secret}"\nGOOGLE_DRIVE_REFRESH_TOKEN=${SECRETS.refresh}\nDISCORD_WEBHOOK_SERVER=${WEBHOOK}\n${extra}`

/** The committed script with its one host path (the temp directory under /var/tmp) pointed into the sandbox. */
export const PATCH = ['mktemp -d /var/tmp/wails-backup.XXXXXX', 'mktemp -d "$SANDBOX_TMP/wails-backup.XXXXXX"']
const script = () => { const text = scriptText('drive-backup.sh'); assert.equal(text.split(PATCH[0]).length, 2); return text.replace(PATCH[0], PATCH[1]) }

async function backup({ fixture = {}, env = '', envFileText, extraEnv = {} } = {}) {
  const h = createHost({ webhook: WEBHOOK, folders: ['folder-1'], files: [], ...fixture })
  try {
    const tmp = join(h.dir, 'tmp')
    mkdirSync(tmp)
    const envFile = join(h.dir, 'env.production')
    writeFileSync(envFile, envFileText ?? ENV(env))
    const result = await h.run(script(), { env: { ENV_FILE: envFile, SANDBOX_TMP: tmp, ...extraEnv } })
    const after = h.fixture()
    return { result, after, calls: h.calls_(), log: after.log ?? [], leftovers: readdirSync(tmp), of: (kind) => (after.log ?? []).filter((l) => l.kind === kind).map((l) => l.value) }
  } finally { h.cleanup() }
}

test('a good run dumps, checks the dump, uploads it, compares the size and leaves no temporary file', async () => {
  const r = await backup({ fixture: { dump: 'PGDMP-0123456789' } })
  assert.equal(r.result.code, 0, r.result.stderr)
  assert.match(r.result.stdout, /^uploaded wails_panel-\d{8}T\d{6}Z\.dump \(16 bytes\) to Drive folder Wails-DB-Backups\n$/)
  assert.deepEqual(r.of('uploaded'), [{ bytes: 16, content: 'PGDMP-0123456789' }])
  assert.deepEqual(r.leftovers, [], 'the working directory is removed')
  assert.equal(r.of('webhook').length, 0, 'no alarm on success')
  const at = (needle) => r.calls.findIndex((c) => c.includes(needle))
  assert.ok(at('pg_dump') >= 0 && at('pg_dump') < at('pg_restore --list'), 'the dump comes first, then the check')
  assert.ok(at('oauth2.googleapis.com') > at('pg_restore --list'), 'nothing is sent anywhere before the dump has been checked')
  assert.ok(at('upload.example') > at('uploadType=resumable'), 'the upload follows its session')
})

test('the dump is made with the container\'s own credentials and in custom format; the restore check reads the file', async () => {
  const r = await backup()
  const dump = r.calls.find((c) => c.startsWith('docker exec wails-panel-postgres-1'))
  assert.match(dump, /sh -c pg_dump -U "\$POSTGRES_USER" -d "\$POSTGRES_DB" -Fc/)
  assert.ok(r.calls.includes('docker exec -i wails-panel-postgres-1 pg_restore --list'))
})

test('the access token request carries the three values from the env file, unquoted, and the session names the folder it found', async () => {
  const r = await backup()
  assert.deepEqual(r.of('token-request'), [{ client_id: SECRETS.id, client_secret: SECRETS.secret, refresh_token: SECRETS.refresh, grant_type: 'refresh_token' }])
  const session = r.of('upload-session')[0]
  assert.deepEqual(session.parents, ['folder-1'])
  assert.match(session.name, /^wails_panel-\d{8}T\d{6}Z\.dump$/)
  assert.equal(r.of('folder-created').length, 0)
})

test('the first line of the env file wins when a key is there twice, and a value may contain equals signs', async () => {
  const r = await backup({ envFileText: `${ENV()}GOOGLE_DRIVE_CLIENT_ID=second\nGOOGLE_DRIVE_REFRESH_TOKEN=also-second\n` })
  assert.deepEqual(r.of('token-request'), [{ client_id: SECRETS.id, client_secret: SECRETS.secret, refresh_token: SECRETS.refresh, grant_type: 'refresh_token' }])
})

test('FOLDER_NAME and POSTGRES_CONTAINER are honoured', async () => {
  const r = await backup({ extraEnv: { FOLDER_NAME: 'Other-Backups', POSTGRES_CONTAINER: 'my-postgres' }, fixture: { folders: [] } })
  assert.deepEqual(r.of('folder-created'), ['Other-Backups'])
  assert.match(r.of('folder-query')[0], /name = 'Other-Backups'/)
  assert.ok(r.calls.some((c) => c.startsWith('docker exec my-postgres sh -c')))
  assert.ok(r.calls.includes('docker exec -i my-postgres pg_restore --list'))
  assert.match(r.result.stdout, /to Drive folder Other-Backups\n$/)
})

test('the restore check is given the dump itself', async () => {
  const r = await backup({ fixture: { dump: 'PGDMP-0123456789' } })
  assert.equal(r.after.restoreBytes, 16)
})

test('the name of the dump carries the time in UTC whatever the time zone of the host', async () => {
  const r = await backup({ extraEnv: { TZ: 'Pacific/Kiritimati' } })
  const stamp = /wails_panel-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(r.of('upload-session')[0].name)
  const made = Date.UTC(+stamp[1], +stamp[2] - 1, +stamp[3], +stamp[4], +stamp[5], +stamp[6])
  assert.ok(Math.abs(Date.now() - made) < 120_000, `${stamp[0]} is within two minutes of now in UTC`)
})

test('a folder that cannot be created is a failure and not a folder called "null"', async () => {
  await failing({ folders: [], noFolderId: true }, (r) => assert.equal(r.of('uploaded').length, 0))
})

test('without the Drive folder the script creates it', async () => {
  const r = await backup({ fixture: { folders: [] } })
  assert.equal(r.result.code, 0)
  assert.deepEqual(r.of('folder-created'), ['Wails-DB-Backups'])
  assert.deepEqual(r.of('upload-session')[0].parents, ['folder-new'])
})

test('only the newest KEEP dumps stay: the rest go to the Drive trash, in order, and nothing else is touched', async () => {
  const files = Array.from({ length: 20 }, (_, i) => `file-${String(i + 1).padStart(2, '0')}`)
  const r = await backup({ fixture: { files } })
  assert.deepEqual(r.of('trashed'), files.slice(14))
  const none = await backup({ fixture: { files: files.slice(0, 14) } })
  assert.deepEqual(none.of('trashed'), [])
  const few = await backup({ fixture: { files: files.slice(0, 3) } })
  assert.deepEqual(few.of('trashed'), [])
  const custom = await backup({ fixture: { files }, extraEnv: { KEEP: '5' } })
  assert.deepEqual(custom.of('trashed'), files.slice(5))
})

test('the file query asks for this folder, the backup name prefix and live files only, newest first', async () => {
  const r = await backup()
  const query = r.of('files-query')[0]
  assert.equal(query, "'folder-1' in parents and name contains 'wails_panel-' and trashed = false")
  const folder = r.of('folder-query')[0]
  assert.match(folder, /name = 'Wails-DB-Backups' and 'root' in parents and mimeType = 'application\/vnd\.google-apps\.folder' and trashed = false/)
})

// ---- failures: each one says so on the webhook, exits non-zero, uploads nothing it should not, and cleans up --------------

async function failing(fixture, expected) {
  const r = await backup({ fixture })
  assert.notEqual(r.result.code, 0, JSON.stringify(fixture))
  assert.equal(r.of('webhook').length, 1, 'exactly one alarm')
  const body = r.of('webhook')[0]
  assert.equal(body.embeds[0].title, 'Drive backup FAILED')
  assert.match(body.embeds[0].description, /^Line \d+: `.*` exited \d+\. Backup run aborted\.$/s)
  assert.equal(body.content, '@everyone')
  assert.deepEqual(r.leftovers, [], 'the working directory is gone')
  const command = /`(.*)`/s.exec(body.embeds[0].description)[1]
  assert.ok(command.length <= 200, `the command in the alarm is cut at 200 characters (${command.length})`)
  const text = JSON.stringify(body) + r.result.stdout + r.result.stderr
  for (const secret of Object.values(SECRETS)) assert.ok(!text.includes(secret), `the secret ${secret} is not in the alarm or the output`)
  assert.ok(!text.includes('ACCESS-TOKEN-FAKE'), 'neither is the access token')
  expected?.(r)
  return r
}

test('pg_dump failing stops before the check and before any network use except the alarm', async () => {
  await failing({ fail: { dump: true } }, (r) => { assert.ok(!r.calls.some((c) => c.includes('pg_restore') || c.includes('oauth2'))); assert.equal(r.of('uploaded').length, 0) })
})

test('a dump that cannot be listed is never uploaded', async () => {
  await failing({ fail: { restore: true } }, (r) => { assert.ok(!r.calls.some((c) => c.includes('oauth2'))); assert.equal(r.of('uploaded').length, 0) })
})

test('a refused token stops before Drive is touched', async () => {
  await failing({ fail: { token: true } }, (r) => { assert.ok(!r.calls.some((c) => c.includes('googleapis.com/drive') || c.includes('upload'))) })
  await failing({ noAccessToken: true }, (r) => { assert.equal(r.of('uploaded').length, 0) })
})

test('no upload location, a failed upload and a size mismatch are all failures, and nothing is trashed afterwards', async () => {
  for (const fixture of [{ noLocation: true }, { fail: { put: true } }, { reportedSize: 3 }]) {
    await failing({ ...fixture, files: Array.from({ length: 20 }, (_, i) => `f${i}`) }, (r) => assert.deepEqual(r.of('trashed'), [], JSON.stringify(fixture)))
  }
})

test('a failing listing or trash call is a failure too (the old dumps stay, the alarm says so)', async () => {
  await failing({ fail: { list: true } })
  await failing({ fail: { trash: true }, files: Array.from({ length: 16 }, (_, i) => `f${i}`) })
})

test('the alarm names the command that failed, as written in the script, and not the values that were in it', async () => {
  const r = await failing({ fail: { token: true } })
  assert.match(r.of('webhook')[0].embeds[0].description, /client_secret=\$\(envval GOOGLE_DRIVE_CLIENT_SECRET\)|curl -fsS -m 30/)
})

// ---- known gaps ----------------------------------------------------------------------------------------------------------

test('KNOWN GAP (F-042): without a webhook in the env file a failure is silent apart from the exit code', async () => {
  const r = await backup({ fixture: { fail: { dump: true } }, envFileText: ENV().replace(/DISCORD_WEBHOOK_SERVER=.*\n/, '') })
  assert.notEqual(r.result.code, 0)
  assert.deepEqual(r.of('webhook'), [])
  assert.deepEqual(r.calls.filter((c) => c.startsWith('curl')), [], 'no request at all, not even a failed one')
})

test('KNOWN GAP (F-042): KEEP=0 trashes every dump, the one just uploaded included', async () => {
  const r = await backup({ fixture: { files: ['new-one', 'older'] }, extraEnv: { KEEP: '0' } })
  assert.equal(r.result.code, 0)
  assert.deepEqual(r.of('trashed'), ['new-one', 'older'])
})

test('KNOWN GAP (F-042): the order of "newest" is the order Drive returns the list in; the script does not sort', async () => {
  const r = await backup({ fixture: { files: ['oldest', 'middle', 'newest'] }, extraEnv: { KEEP: '1' } })
  assert.deepEqual(r.of('trashed'), ['middle', 'newest'], 'with an unsorted answer the newest dump is trashed')
})

test('the script text has exactly one host path, and the sandbox replaces only that', async () => {
  const original = scriptText('drive-backup.sh')
  assert.equal(original.split('/var/tmp/').length, 2)
  assert.equal(script().split('\n').filter((l, i) => l !== original.split('\n')[i]).length, 1)
  assert.ok(!existsSync('/var/tmp/wails-backup.XXXXXX'))
})
