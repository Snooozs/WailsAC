import { detectionHealth, fleetHealth } from './dist/health.js'

const state = { data: null, windowDays: 30, attention: 'all', fleet: false, sort: { key: 'attention', dir: 'asc' } }
const $ = (id) => document.getElementById(id)
const RANK = { review: 0, watch: 1, ok: 2, 'insufficient-data': 3 }
const LABEL = { review: 'review', watch: 'watch', ok: 'ok', 'insufficient-data': 'too few bans' }
const TONE = { review: 'bad', watch: 'warn', ok: 'ok', 'insufficient-data': '' }

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value
    else if (key.startsWith('data-') || key.startsWith('aria-')) node.setAttribute(key, value)
    else node[key] = value
  }
  for (const child of children) if (child !== null && child !== undefined) node.append(child)
  return node
}

const pct = (r) => `${Math.round(r.value * 100)} %`
const hours = (h) => (h === null ? '—' : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} d`)

function spark(values) {
  const max = Math.max(1, ...values)
  const w = 84
  const h = 24
  const step = w / Math.max(1, values.length - 1)
  const points = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(' ')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'spark')
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', `Bans per week, oldest first: ${values.join(', ')}`)
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline')
  line.setAttribute('points', points)
  svg.append(line)
  return svg
}

const COLUMNS = {
  license: [
    ['detectionType', 'Detection'], ['total', 'Bans'], ['revoked', 'Revoked'], ['quickRevoked', '≤ 24 h'], ['medianHoursToRevoke', 'Median to revoke'], ['withoutEvidence', 'No evidence'], ['weekly', 'Weekly'], ['attention', 'Signal'],
  ],
  fleet: [['detectionType', 'Detection'], ['licenses', 'Servers'], ['licensesWithQuickRevoke', 'Servers with quick revoke'], ['total', 'Bans'], ['revoked', 'Revoked'], ['quickRevoked', '≤ 24 h'], ['attention', 'Signal']],
}

function sortValue(row, key) {
  if (key === 'attention') return RANK[row.attention]
  const value = row[key]
  return value === null ? Number.POSITIVE_INFINITY : value
}

function render() {
  const { data } = state
  const options = { now: data.now, windowDays: state.windowDays, unverified: data.unverified, configuration: data.configuration }
  let rows = state.fleet ? fleetHealth(data.fleet, options) : detectionHealth(data.rows, options)
  if (state.attention !== 'all') rows = rows.filter((r) => r.attention === state.attention)
  const { key, dir } = state.sort
  rows = [...rows].sort((a, b) => {
    const x = sortValue(a, key)
    const y = sortValue(b, key)
    const order = typeof x === 'string' ? x.localeCompare(y) : x - y
    return (dir === 'asc' ? order : -order) || a.detectionType.localeCompare(b.detectionType)
  })

  const cols = COLUMNS[state.fleet ? 'fleet' : 'license']
  const thead = $('table').tHead
  thead.replaceChildren(el('tr', {}, ...cols.map(([k, label]) => {
    const th = el('th', { scope: 'col' })
    if (k === 'weekly') th.textContent = label
    else {
      th.setAttribute('aria-sort', state.sort.key === k ? (state.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none')
      const button = el('button', { type: 'button', 'data-sort': k }, label)
      button.addEventListener('click', () => {
        state.sort = { key: k, dir: state.sort.key === k && state.sort.dir === 'asc' ? 'desc' : 'asc' }
        render()
      })
      th.append(button)
    }
    return th
  })))

  const body = $('table').tBodies[0]
  body.replaceChildren(...rows.map((row) => {
    const tr = el('tr', { 'data-type': row.detectionType, 'data-attention': row.attention })
    const name = el('td', {}, el('div', {}, el('span', { class: 'name' }, row.detectionType), row.beta ? el('span', { class: 'badge', 'data-tone': 'warn' }, 'Beta') : null, row.enabled === false ? el('span', { class: 'badge' }, 'off') : null))
    if (!state.fleet) name.append(el('div', { class: 'reason' }, row.reason))
    const cells = state.fleet
      ? [name, el('td', { class: 'num' }, String(row.licenses)), el('td', { class: 'num' }, String(row.licensesWithQuickRevoke)), el('td', { class: 'num' }, String(row.total)), el('td', { class: 'num' }, String(row.revoked)), el('td', { class: 'num' }, `${row.quickRevoked} (${pct(row.quickRatio)})`)]
      : [name, el('td', { class: 'num' }, String(row.total)), el('td', { class: 'num' }, `${row.revoked} (${pct(row.revokedRatio)})`), el('td', { class: 'num' }, `${row.quickRevoked} (${pct(row.quickRatio)})`), el('td', { class: 'num' }, hours(row.medianHoursToRevoke)), el('td', { class: 'num' }, String(row.withoutEvidence)), el('td', {}, spark(row.weekly))]
    tr.append(...cells, el('td', {}, el('span', { class: 'badge', 'data-tone': TONE[row.attention] }, LABEL[row.attention])))
    return tr
  }))

  $('caption').textContent = state.fleet ? `All servers, last ${state.windowDays} days (counts only, no player data)` : `This server, last ${state.windowDays} days`
  $('state').replaceChildren(rows.length === 0 ? el('div', { class: 'empty', id: 'empty' }, state.attention === 'all' ? 'No bans in this period.' : 'Nothing with this signal in this period.') : '')
  $('footnote').textContent = state.fleet ? 'A fleet signal needs at least two servers with a quick revoke of the same detection.' : 'Owner-made bans are not included. Detections that are switched off can still show older bans.'
  $('fleet').setAttribute('aria-pressed', String(state.fleet))
  for (const b of document.querySelectorAll('[data-attention]')) b.setAttribute('aria-pressed', String(b.dataset.attention === state.attention))
}

async function boot() {
  try {
    const response = await fetch('../fixtures/bans.json')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    state.data = await response.json()
    render()
  } catch (error) {
    $('state').replaceChildren(el('div', { class: 'error', id: 'load-error', role: 'alert' }, `Detection data could not be loaded: ${error.message}. No numbers are shown rather than wrong ones.`))
  }
}

$('window').addEventListener('change', (e) => { state.windowDays = Number(e.target.value); render() })
for (const b of document.querySelectorAll('[data-attention]')) b.addEventListener('click', () => { state.attention = b.dataset.attention; render() })
$('fleet').addEventListener('click', () => { state.fleet = !state.fleet; state.sort = { key: 'attention', dir: 'asc' }; render() })
boot()
