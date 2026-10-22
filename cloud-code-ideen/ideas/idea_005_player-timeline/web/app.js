import { buildTimeline } from './dist/timeline.js'

const state = { viewer: 'admin', kinds: new Set(['ban', 'log', 'identifier', 'audit']), severity: 'all', collapsed: new Set(), data: null, timeline: null }
const $ = (id) => document.getElementById(id)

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

const fmt = (iso) => `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')}Z`
const duration = (seconds) => (seconds === null ? '—' : seconds >= 3600 ? `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min` : `${Math.max(1, Math.round(seconds / 60))} min`)

const CAUTION = {
  'beta-detection': ['Beta detection, not yet confirmed on a live server', 'warn'],
  'no-evidence': ['No evidence stored', 'warn'],
  'reason-hidden': ['Reason hidden for your role', 'info'],
  manual: ['Manual ban', 'info'],
  expired: ['Expired', 'info'],
}

function severityAllowed(event) {
  if (event.kind !== 'log' || state.severity === 'all') return true
  if (state.severity === 'detection') return event.severity === 'detection' || event.severity === 'critical'
  return event.severity !== 'info'
}

function visible(event) {
  if (event.kind === 'unban' || event.kind === 'ban-expired') return state.kinds.has('ban')
  return state.kinds.has(event.kind) && severityAllowed(event)
}

function renderEvent(event) {
  const item = el('li', { class: 'event', 'data-kind': event.kind, 'data-id': event.id })
  if (event.severity) item.setAttribute('data-severity', event.severity)
  item.append(el('div', { class: 'line' }, el('time', { dateTime: event.at }, fmt(event.at)), el('span', { class: 'title' }, event.title)))
  if (event.detail) item.append(el('p', { class: 'detail' }, event.detail))
  const badges = el('div', { class: 'badges' })
  if (event.severity) badges.append(el('span', { class: 'badge', 'data-tone': event.severity === 'critical' || event.severity === 'detection' ? 'warn' : 'info' }, event.severity))
  if (event.attribution) badges.append(el('span', { class: 'badge', 'data-tone': event.attribution === 'by-name-ambiguous' ? 'warn' : '' }, event.attribution === 'by-name-ambiguous' ? 'matched by name, other players share it' : 'matched by name'))
  if (event.context) {
    for (const caution of event.context.cautions) badges.append(el('span', { class: 'badge', 'data-tone': CAUTION[caution][1] }, CAUTION[caution][0]))
    if (event.context.hasEvidence) badges.append(el('span', { class: 'badge', 'data-tone': 'info' }, 'evidence stored'))
    if (event.context.minutesIntoSession !== null) badges.append(el('span', { class: 'badge' }, `${event.context.minutesIntoSession} min into the session`))
  }
  if (badges.childNodes.length) item.append(badges)
  if (event.context?.precedingFindings.length) {
    item.append(el('div', { class: 'detail' }, 'Findings in the 10 minutes before:'), el('ul', { class: 'leading' }, ...event.context.precedingFindings.map((f) => el('li', {}, f))))
  }
  if (event.context?.newIdentifiersSinceBan.length) {
    item.append(el('div', { class: 'hint' }, `Identifier(s) first seen after this ban and not covered by it: ${event.context.newIdentifiersSinceBan.join(', ')}. A hint worth checking, not proof of evasion.`))
  }
  return item
}

function render() {
  const t = state.timeline
  const { player } = state.data
  $('name').textContent = player.playerName
  $('subtitle').textContent = `${player.playerLicense} · first seen ${fmt(player.firstJoin)} · last seen ${fmt(player.lastJoin)}`
  const s = t.summary
  $('stats').replaceChildren(
    ...[
      [String(s.sessions), 'sessions'],
      [duration(s.totalPlaySeconds), 'recorded play time'],
      [`${s.bans.active} / ${s.bans.revoked}`, 'bans active / revoked'],
      [String((s.logsBySeverity.detection ?? 0) + (s.logsBySeverity.critical ?? 0)), 'detection log lines'],
      [String(s.identifiers), 'identifiers'],
    ].map(([value, label]) => el('div', { class: 'stat' }, el('b', {}, value), el('span', {}, label))),
  )
  const warnings = $('warnings')
  warnings.hidden = t.warnings.length === 0
  warnings.replaceChildren(...(t.warnings.length ? [el('b', {}, 'Data quality'), el('ul', {}, ...t.warnings.map((w) => el('li', {}, w)))] : []))

  const root = $('timeline')
  root.replaceChildren()
  const byId = new Map(t.events.map((e) => [e.id, e]))
  let shown = 0
  for (const session of t.sessions) {
    const events = session.eventIds.map((id) => byId.get(id)).filter((e) => e && visible(e))
    shown += events.length
    const collapsed = state.collapsed.has(session.id)
    const block = el('section', { class: 'session', 'data-collapsed': String(collapsed), 'data-id': session.id })
    const head = el('button', { type: 'button', class: 'head', 'aria-expanded': String(!collapsed), 'aria-controls': `ev-${session.id}` },
      el('span', { class: 'when' }, `${fmt(session.joinedAt)} → ${session.leftAt ? fmt(session.leftAt) : session.ongoing ? 'now' : 'no end recorded'}`),
      el('span', { class: 'muted' }, duration(session.durationSeconds)),
      session.dropReason ? el('span', { class: 'badge' }, session.dropReason) : null,
      session.ongoing ? el('span', { class: 'badge', 'data-tone': 'info' }, 'connected now') : null,
      session.unclosed ? el('span', { class: 'badge', 'data-tone': 'warn' }, 'never closed?') : null,
      el('span', { class: 'muted' }, `${events.length} event${events.length === 1 ? '' : 's'}`))
    head.addEventListener('click', () => {
      if (state.collapsed.has(session.id)) state.collapsed.delete(session.id)
      else state.collapsed.add(session.id)
      render()
    })
    block.append(head, el('ul', { class: 'events', id: `ev-${session.id}` }, ...events.map(renderEvent)))
    root.append(block)
  }
  const outside = t.events.filter((e) => e.sessionId === null && visible(e))
  shown += outside.length
  if (outside.length) root.append(el('section', { class: 'outside' }, el('h2', {}, 'Outside recorded sessions'), el('ul', { class: 'events', style: 'list-style:none;margin:0;padding:0;display:grid;gap:6px' }, ...outside.map(renderEvent))))
  if (shown === 0) root.append(el('div', { class: 'empty', id: 'empty' }, 'Nothing matches the current filters.'))
}

async function load(viewer) {
  state.viewer = viewer
  $('as-admin').setAttribute('aria-pressed', String(viewer === 'admin'))
  $('as-member').setAttribute('aria-pressed', String(viewer === 'member'))
  try {
    const response = await fetch(`../fixtures/player-${viewer}.json`)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const payload = await response.json()
    state.data = { player: payload.input.player }
    state.timeline = buildTimeline(payload.input)
    render()
  } catch (error) {
    $('timeline').replaceChildren(el('div', { class: 'error', id: 'load-error', role: 'alert' }, `The timeline could not be loaded: ${error.message}. Nothing is shown rather than a wrong picture.`))
  }
}

$('as-admin').addEventListener('click', () => load('admin'))
$('as-member').addEventListener('click', () => load('member'))
for (const button of document.querySelectorAll('[data-kind]')) {
  button.addEventListener('click', () => {
    const kind = button.dataset.kind
    if (state.kinds.has(kind)) state.kinds.delete(kind)
    else state.kinds.add(kind)
    button.setAttribute('aria-pressed', String(state.kinds.has(kind)))
    render()
  })
}
$('severity').addEventListener('change', (e) => {
  state.severity = e.target.value
  render()
})
load('admin')
