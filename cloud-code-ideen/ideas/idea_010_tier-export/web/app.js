import { COLUMNS, MAX_ROWS, banState, exportChunks, exportFileName, flattenBan, flattenLog, parseExportRequest, LOG_SEVERITIES } from './dist/export.js'
import { banWhere, logWhere, BAN_ORDER, LOG_ORDER } from './dist/where.js'
import { cellText, guardFormula } from './dist/csv.js'
import { findMany } from './mock-db.js'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
const state = { viewer: 'owner', dataset: 'bans', data: null }
const CAP = Number(params.get('cap')) || MAX_ROWS
const MESSAGES = {
  range_reversed: '"To" is before "From".',
  range_too_long: 'A range can cover at most 366 days.',
  invalid_date: 'That is not a date.',
  column_not_allowed: 'Your role cannot export that column.',
  network_identifiers_need_admin: 'IP addresses and hardware ids need the Manage admins permission.',
  invalid_columns: 'Choose at least one column.',
}

const viewer = () => ({ adminTier: state.viewer === 'owner' })
const rows = () => state.data[state.dataset][state.viewer === 'owner' ? 'admin' : 'member']
const now = () => new Date(state.data.now)

function readRequest() {
  const input = { dataset: state.dataset, format: $('format').value, columns: [...document.querySelectorAll('#columns input:checked')].map((i) => i.value), bom: $('bom').checked && $('format').value === 'csv' }
  if ($('from').value) input.from = $('from').value
  if ($('to').value) input.to = `${$('to').value}T23:59:59.999Z`
  if (state.dataset === 'bans') { input.state = $('state').value; if ($('network').checked) input.includeNetworkIdentifiers = true }
  else { const sev = [...document.querySelectorAll('input[name="sev"]:checked')].map((i) => i.value); if (sev.length) input.severities = sev }
  return input
}

// An in-memory stand-in for the database: it answers the same where objects the route would send to Prisma.
function makeReader(request) {
  const table = rows().map((r) => ({ ...r, licenseId: state.data.server.id }))
  const order = state.dataset === 'bans' ? BAN_ORDER : LOG_ORDER
  return async (cursor, take) => findMany(table, { where: state.dataset === 'bans' ? banWhere(state.data.server.id, request, now(), cursor) : logWhere(state.data.server.id, request, cursor), orderBy: order, take })
}
const matchCount = (request) => findMany(rows().map((r) => ({ ...r, licenseId: state.data.server.id })), { where: state.dataset === 'bans' ? banWhere(state.data.server.id, request, now()) : logWhere(state.data.server.id, request) }).length

function renderColumns() {
  const box = $('columns')
  const previous = new Set([...box.querySelectorAll('input:checked')].map((i) => i.value))
  const wasLocked = new Set([...box.querySelectorAll('input:disabled')].map((i) => i.value))
  const first = box.children.length === 0
  box.replaceChildren()
  let locked = 0
  for (const col of COLUMNS[state.dataset]) {
    const isLocked = Boolean(col.adminOnly) && !viewer().adminTier
    if (isLocked) locked++
    const label = document.createElement('label')
    label.className = 'check'
    label.dataset.locked = String(isLocked)
    const input = document.createElement('input')
    input.type = 'checkbox'; input.value = col.key; input.disabled = isLocked
    input.checked = !isLocked && (first || previous.has(col.key) || wasLocked.has(col.key))
    const text = document.createElement('span')
    text.textContent = col.label
    if (isLocked) { const lock = document.createElement('span'); lock.className = 'lock'; lock.textContent = 'Needs the Manage admins permission'; text.append(lock) }
    label.append(input, text)
    box.append(label)
  }
  $('column-hint').textContent = locked ? `${locked} column${locked === 1 ? '' : 's'} left out for your role. They are not in the file, not just empty.` : ''
  box.querySelectorAll('input').forEach((i) => i.addEventListener('change', refresh))
}

function refresh() {
  $('state-field').style.display = state.dataset === 'bans' ? '' : 'none'
  $('severity-field').style.display = state.dataset === 'logs' ? '' : 'none'
  $('net-field').style.display = state.dataset === 'bans' ? '' : 'none'
  $('bom-field').style.display = $('format').value === 'csv' ? '' : 'none'
  const canNetwork = viewer().adminTier
  $('network').disabled = !canNetwork
  if (!canNetwork) $('network').checked = false
  $('net-lock').textContent = canNetwork ? '' : 'Needs the Manage admins permission'
  const parsed = parseExportRequest(readRequest(), viewer())
  const msg = $('message'); msg.replaceChildren(); msg.className = ''
  const table = $('preview'); table.replaceChildren()
  $('download').disabled = true
  if (!parsed.ok) {
    $('count').textContent = '0'; $('count-note').textContent = ''
    msg.className = 'error'; msg.textContent = MESSAGES[parsed.error] ?? `Cannot export: ${parsed.error} (${parsed.field})`
    return
  }
  const request = parsed.request
  const total = matchCount(request)
  $('count').textContent = String(total)
  $('count-note').textContent = total === 1 ? 'row matches' : 'rows match'
  if (total > CAP) { msg.className = 'error'; msg.textContent = `${total} rows is more than one file can hold (${CAP}). Narrow the date range.`; return }
  if (total === 0) { msg.className = 'error'; msg.textContent = 'No rows match these filters.'; return }
  $('download').disabled = false
  const defs = COLUMNS[request.dataset]
  const head = table.createTHead().insertRow()
  for (const key of request.columns) { const th = document.createElement('th'); th.textContent = defs.find((c) => c.key === key).label; head.append(th) }
  const body = table.createTBody()
  const preview = findMany(rows().map((r) => ({ ...r, licenseId: state.data.server.id })), { where: state.dataset === 'bans' ? banWhere(state.data.server.id, request, now()) : logWhere(state.data.server.id, request), orderBy: state.dataset === 'bans' ? BAN_ORDER : LOG_ORDER, take: 5 })
  for (const row of preview) {
    const flat = request.dataset === 'bans' ? flattenBan(row, request, now()) : flattenLog(row)
    const tr = body.insertRow()
    for (const key of request.columns) {
      const td = tr.insertCell()
      const raw = flat[key]
      td.textContent = cellText(raw)
      if (typeof raw === 'string' && guardFormula(raw) !== raw) td.className = 'guarded'
    }
  }
}

async function download() {
  const parsed = parseExportRequest(readRequest(), viewer())
  if (!parsed.ok) return
  const request = parsed.request
  let text = ''
  for await (const chunk of exportChunks({ request, now: now(), read: makeReader(request) })) text += chunk
  const name = exportFileName(state.data.server.name, request, now())
  const blob = new Blob([text], { type: request.format === 'csv' ? 'text/csv;charset=utf-8' : 'application/x-ndjson;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob); a.download = name
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  const msg = $('message')
  msg.className = 'done'
  msg.textContent = `${name}: ${matchCount(request)} rows, ${(blob.size / 1024).toFixed(1)} KB.`
}

function setViewer(v) { state.viewer = v; $('as-owner').setAttribute('aria-pressed', String(v === 'owner')); $('as-member').setAttribute('aria-pressed', String(v === 'member')); renderColumns(); refresh() }
function setDataset(d) { state.dataset = d; $('tab-bans').setAttribute('aria-pressed', String(d === 'bans')); $('tab-logs').setAttribute('aria-pressed', String(d === 'logs')); $('columns').replaceChildren(); renderColumns(); refresh() }

async function init() {
  try {
    const response = await fetch(params.get('data') ?? '../fixtures/data.json')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    state.data = await response.json()
  } catch (error) {
    const msg = $('message'); msg.className = 'error'; msg.textContent = `The export could not be prepared: ${error.message}`
    $('download').disabled = true
    return
  }
  $('server').textContent = state.data.server.name
  $('as-owner').addEventListener('click', () => setViewer('owner'))
  $('as-member').addEventListener('click', () => setViewer('member'))
  $('tab-bans').addEventListener('click', () => setDataset('bans'))
  $('tab-logs').addEventListener('click', () => setDataset('logs'))
  for (const id of ['state', 'from', 'to', 'format', 'bom', 'network']) $(id).addEventListener('change', refresh)
  document.querySelectorAll('input[name="sev"]').forEach((i) => i.addEventListener('change', refresh))
  $('download').addEventListener('click', download)
  renderColumns(); refresh()
}
init()
