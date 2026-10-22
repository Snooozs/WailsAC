#!/usr/bin/env node
// A stand-in for curl that speaks just enough Google Drive v3, the OAuth token endpoint and a Discord webhook for drive-backup.sh.
// State lives in the JSON fixture (OPS_FIXTURE); every call is logged to OPS_CALLS as `curl METHOD URL`.
import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const fixturePath = process.env.OPS_FIXTURE
const state = JSON.parse(readFileSync(fixturePath, 'utf8'))
const save = () => writeFileSync(fixturePath, JSON.stringify(state))
const url = [...args].reverse().find((a) => /^https?:\/\//.test(a))
const take = (flag) => { const out = []; args.forEach((a, i) => { if (a === flag) out.push(args[i + 1]) }); return out }
const has = (flag) => args.includes(flag)
const explicit = take('-X')[0]
const method = explicit ?? (has('-T') ? 'PUT' : has('-G') ? 'GET' : (take('-d').length || take('--data-urlencode').length) ? 'POST' : 'GET')
appendFileSync(process.env.OPS_CALLS, `curl ${method} ${url}\n`)
const fail = (message, code = 22) => { process.stderr.write(`curl: ${message}\n`); process.exit(code) }
const queries = take('--data-urlencode')
const query = queries.find((q) => q.startsWith('q='))?.slice(2) ?? ''
const respond = (body) => process.stdout.write(typeof body === 'string' ? body : JSON.stringify(body))
state.log = state.log ?? []
const note = (kind, value) => { state.log.push({ kind, value }); save() }

if (url.startsWith('https://oauth2.googleapis.com/token')) {
  if (state.fail?.token) fail('(22) The requested URL returned error: 401')
  note('token-request', Object.fromEntries(queries.map((q) => [q.slice(0, q.indexOf('=')), q.slice(q.indexOf('=') + 1)])))
  respond(state.noAccessToken ? {} : { access_token: 'ACCESS-TOKEN-FAKE' })
} else if (url.startsWith('https://www.googleapis.com/drive/v3/files/') && method === 'PATCH') {
  if (state.fail?.trash) fail('(22) 500')
  const id = url.split('/files/')[1].split('?')[0]
  if (take('-d')[0] !== '{"trashed":true}') fail(`PATCH ${id} with an unexpected body ${take('-d')[0]}`, 2)
  note('trashed', id)
} else if (url.startsWith('https://www.googleapis.com/drive/v3/files') && method === 'GET') {
  if (state.fail?.list) fail('(22) 500')
  if (query.includes("mimeType = 'application/vnd.google-apps.folder'")) { note('folder-query', query); respond({ files: (state.folders ?? []).map((id) => ({ id })) }) }
  else { note('files-query', query); respond({ files: (state.files ?? []).map((id) => ({ id })) }) }
} else if (url.startsWith('https://www.googleapis.com/drive/v3/files') && method === 'POST') {
  const body = JSON.parse(readFileSync(0, 'utf8') || '{}'); note('folder-created', body.name); respond(state.noFolderId ? {} : { id: 'folder-new' })
} else if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files')) {
  if (!url.includes('uploadType=resumable')) fail(`upload without uploadType=resumable: ${url}`, 2)
  const body = JSON.parse(readFileSync(0, 'utf8') || '{}'); note('upload-session', body)
  if (state.noLocation) process.stdout.write('HTTP/2 200\r\ncontent-type: application/json\r\n\r\n')
  else process.stdout.write('HTTP/2 200\r\nLocation: https://upload.example/session-1\r\ncontent-type: application/json\r\n\r\n')
} else if (url === 'https://upload.example/session-1' && method === 'PUT') {
  if (state.fail?.put) fail('(22) 503')
  const file = take('-T')[0]
  const size = statSync(file).size
  note('uploaded', { bytes: size, content: readFileSync(file, 'utf8').slice(0, 40) })
  respond({ id: 'new-file', size: String(state.reportedSize ?? size) })
} else if (url === state.webhook) {
  if (state.fail?.webhook) fail('(22) The requested URL returned error: 429')
  note('webhook', JSON.parse(readFileSync(0, 'utf8')))
} else if (state.down?.includes(url)) {
  fail('(22) The requested URL returned error: 503')
} else if (state.http500?.includes(url)) {
  // answers 500: only a curl asked to fail on HTTP errors (-f, also in -fsS) reports it
  if (args.some((a) => /^-[a-zA-Z]*f/.test(a))) fail('(22) The requested URL returned error: 500')
} else if (/^https?:\/\/(ingress\.wailsac\.eu|api\.wailsac\.eu|wailsac\.eu|127\.0\.0\.1:3002)\//.test(url)) {
  // a health probe that answers
} else {
  fail(`unexpected request ${method} ${url}`, 2)
}
