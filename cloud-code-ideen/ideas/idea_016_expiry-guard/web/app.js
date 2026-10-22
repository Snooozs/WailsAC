import { bannerFor, endingAround, expiryState, formatEnd, formatInstant, describeSpan, plainServerName } from './dist/expiry.js'
import { planNotices, renderNotice } from './dist/notices.js'

const HOUR = 3_600_000
const data = await (await fetch('../fixtures/data.json')).json()
const BASE = Date.parse(data.now)
const TRIAL_END = Date.parse(data.trialCampaignEnd)
const licenses = data.licenses

const $ = (id) => document.getElementById(id)
const state = { nowMs: BASE, role: 'owner', zone: 'UTC', window: 14, sent: new Set() }

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value
    else if (key.startsWith('data-')) node.setAttribute(key, value)
    else node[key] = value
  }
  for (const child of children) node.append(child)
  return node
}

// ---- controls
const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const zones = [...new Set([browserZone, 'UTC', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'Australia/Sydney'])]
for (const zone of zones) $('zone').append(el('option', { value: zone }, zone === browserZone ? `${zone} (this browser)` : zone))
state.zone = browserZone
$('zone').value = state.zone

const JUMPS = [
  ['base', 'The invented "now" (Oct 22, 12:00 UTC)', BASE],
  ['trial-14', 'Trial end, 14 days before', TRIAL_END - 14 * 24 * HOUR],
  ['trial-1h', 'Trial end, 1 hour before', TRIAL_END - HOUR],
  ['trial-exact', 'Trial end, to the millisecond', TRIAL_END],
  ['trial-after', 'Trial end, 1 millisecond after', TRIAL_END + 1],
  ['trial-3d', 'Trial end, 3 days after', TRIAL_END + 3 * 24 * HOUR],
]
for (const [value, label] of JUMPS) $('jump').append(el('option', { value }, label))

const setSlider = () => { $('shift').value = String(Math.max(-72, Math.min(384, Math.round((state.nowMs - BASE) / HOUR)))) }

// ---- render
function renderClock() {
  const iso = new Date(state.nowMs).toISOString()
  const utc = formatInstant(iso, 'UTC')
  $('clock').textContent = state.zone === 'UTC' ? `Simulated time: ${utc}` : `Simulated time: ${utc} (${formatInstant(iso, state.zone)})`
}

function renderBanner(now) {
  const banner = $('banner')
  banner.replaceChildren()
  banner.removeAttribute('data-level')
  if (state.role !== 'owner') return
  const top = bannerFor(licenses, now)
  if (!top) return
  const s = expiryState(licenses.find((l) => l.id === top.licenseId).expiresAt, now)
  banner.setAttribute('data-level', top.level)
  banner.append(el('strong', {}, `${plainServerName(top.serverName)}: ${s.headline}`))
  if (s.detail) banner.append(el('span', {}, s.detail))
  if (top.others > 0) banner.append(el('span', { class: 'note' }, ` ${top.others === 1 ? '1 more license is' : `${top.others} more licenses are`} also due.`))
}

function renderCards(now) {
  const list = $('cards')
  list.replaceChildren()
  const rows = licenses.map((license) => ({ license, s: license.isBanned ? null : expiryState(license.expiresAt, now) }))
  rows.sort((a, b) => (a.s?.msLeft ?? Infinity) - (b.s?.msLeft ?? Infinity))
  for (const { license, s } of rows) {
    const level = s ? s.level : 'banned'
    const card = el('li', { class: 'server', 'data-id': license.id, 'data-level': level })
    card.append(el('span', { class: 'tag' }, `${license.licenseType} · ${s ? s.level : 'banned'}`), el('h3', {}, plainServerName(license.serverName)))
    if (!s) {
      card.append(el('p', {}, 'This license is banned. Its end date is not tracked here.'))
    } else {
      card.append(el('p', { class: 'headline' }, s.headline))
      if (s.detail) card.append(el('p', { class: 'detail' }, s.detail))
      if (license.expiresAt) card.append(el('p', { class: 'end' }, `Ends ${formatEnd(license.expiresAt, state.zone)}`))
    }
    list.append(card)
  }
}

function renderStaff(now) {
  const body = $('staff-table').querySelector('tbody')
  body.replaceChildren()
  const rows = endingAround(licenses, now, state.window)
  if (rows.length === 0) {
    body.append(el('tr', {}, el('td', { colSpan: 5, class: 'empty' }, 'No license ends or ended in this window.')))
    return
  }
  for (const row of rows) {
    const left = row.msLeft >= 0 ? describeSpan(row.msLeft) : `${describeSpan(row.msLeft)} ago`
    body.append(el('tr', { 'data-id': row.id }, el('td', {}, plainServerName(row.serverName)), el('td', {}, row.licenseType), el('td', {}, formatEnd(row.expiresAt, state.zone)), el('td', {}, left), el('td', {}, row.stage === 0 ? 'expired' : row.stage === null ? '-' : `${row.stage} d`)))
  }
}

function renderNotices(now) {
  const list = $('notices')
  list.replaceChildren()
  const planned = planNotices(licenses, now, state.sent)
  if (planned.length === 0) list.append(el('li', { class: 'empty', id: 'nothing-to-send' }, 'Nothing to send.'))
  for (const notice of planned) {
    const rendered = renderNotice(notice, { viewerZone: state.zone })
    const item = el('li', { class: 'notice', 'data-id': notice.licenseId, 'data-stage': String(notice.stage) })
    item.append(el('span', { class: 'tag' }, `stage ${notice.stage === 0 ? 'expired' : `${notice.stage} d`}`), el('h3', {}, rendered.title), el('p', {}, rendered.description))
    const details = el('details', {})
    details.append(el('summary', {}, 'Discord webhook body'), el('pre', {}, JSON.stringify(rendered.webhook, null, 2)))
    item.append(details)
    list.append(item)
  }
  $('mark').disabled = planned.length === 0
  $('sent-count').textContent = state.sent.size ? `${state.sent.size} stage${state.sent.size === 1 ? '' : 's'} recorded as sent in this session.` : ''
  $('mark').dataset.keys = JSON.stringify(planned.map((n) => n.key))
}

function render() {
  const now = new Date(state.nowMs)
  renderClock()
  renderBanner(now)
  $('owner-view').hidden = state.role !== 'owner'
  $('staff-view').hidden = state.role !== 'staff'
  if (state.role === 'owner') renderCards(now)
  else renderStaff(now)
  renderNotices(now)
}

document.querySelectorAll('input[name="role"]').forEach((input) => input.addEventListener('change', () => { state.role = input.value; render() }))
$('zone').addEventListener('change', () => { state.zone = $('zone').value; render() })
$('window').addEventListener('change', () => { state.window = Number($('window').value); render() })
$('shift').addEventListener('input', () => { state.nowMs = BASE + Number($('shift').value) * HOUR; $('jump').value = 'base'; render() })
$('jump').addEventListener('change', () => { state.nowMs = JUMPS.find(([v]) => v === $('jump').value)[2]; setSlider(); render() })
$('mark').addEventListener('click', () => { for (const key of JSON.parse($('mark').dataset.keys ?? '[]')) state.sent.add(key); render() })
$('forget').addEventListener('click', () => { state.sent.clear(); render() })

render()
document.documentElement.dataset.ready = '1'
