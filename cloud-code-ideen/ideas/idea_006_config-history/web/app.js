import { buildHistory, bansAround, compareWithCurrent, differencesForViewer, forViewer } from './dist/history.js'

const state = { viewer: 'owner', actor: '', scope: '', search: '', restoresOnly: false, showRejected: true, story: null, replay: null }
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

const humanize = (value) => value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
const time = (iso) => iso.slice(11, 16)
const dayOf = (iso) => iso.slice(0, 10)
const ROUTE_LABEL = { policy: 'Saved configuration', configuration: 'Saved detections', settings: 'Saved settings', 'allowed-countries': 'Saved allowed countries' }
const SCOPE_LABEL = { detection: 'Detection', setting: 'Setting', policy: 'Option' }

function badge(text, tone) {
  return el('span', { class: 'badge', 'data-tone': tone ?? '' }, text)
}

function renderChange(change, entry) {
  const row = el('li', { class: 'change', 'data-key': change.key, 'data-kind': change.kind })
  row.append(el('span', { class: 'key' }, humanize(change.key)), badge(SCOPE_LABEL[change.scope]))
  if (change.kind === 'on') row.append(badge('switched on', 'ok'))
  else if (change.kind === 'off') row.append(badge('switched off', 'warn'))
  else if (change.kind === 'value') row.append(el('span', { class: 'detail' }, `${change.from} → ${change.to}`))
  else if (change.kind === 'list') {
    const parts = []
    if (change.added?.length) parts.push(`added ${change.added.join(', ')}`)
    if (change.removed?.length) parts.push(`removed ${change.removed.join(', ')}`)
    row.append(el('span', { class: 'detail' }, parts.join('; ')))
  } else if (change.kind === 'groups') {
    for (const group of change.groups) {
      row.append(el('p', { class: 'sub' }, `${group.kind === 'added' ? 'New' : group.kind === 'removed' ? 'Removed' : 'Changed'} group “${group.name}”${group.details.length ? `: ${group.details.join(', ')}` : ''}`))
    }
  }
  if (change.restores) {
    row.append(badge('puts back an earlier value', 'info'),
      el('p', { class: 'sub' }, `This restores the value from before ${change.restores.actor ?? 'someone'}'s change at ${dayOf(change.restores.at)} ${time(change.restores.at)}. It may be deliberate; a page that was open from before that change would do the same.`))
  }
  if (change.scope === 'detection') {
    const around = bansAround(state.story.bans, change.key, entry.at, 24)
    if (around.before + around.after > 0) {
      row.append(el('p', { class: 'sub', 'data-bans': `${around.before}/${around.after}` }, `Bans for this detection: ${around.before} in the 24 h before, ${around.after} in the 24 h after. Context only, not a verdict.`))
    }
  }
  return row
}

function matches(entry) {
  if (!state.showRejected && entry.status === 'rejected') return false
  if (state.actor && entry.actor !== state.actor) return false
  const needle = state.search.trim().toLowerCase()
  const scoped = entry.changes.filter((c) => (!state.scope || c.scope === state.scope)
    && (!needle || c.key.toLowerCase().includes(needle) || humanize(c.key).toLowerCase().includes(needle))
    && (!state.restoresOnly || c.restores))
  if (state.scope || needle || state.restoresOnly) return scoped.length > 0
  return true
}

const maskOf = (viewer) => ({ canSeeOwnerOnly: viewer === 'owner', canSeeStaffOnly: viewer === 'staff' })

function emptyNote(entry) {
  // The ledger keeps what was submitted, not what the server stored. Say what is known and what is not.
  if (entry.hidden > 0) return `${entry.hidden} change${entry.hidden === 1 ? '' : 's'} in this save ${entry.hidden === 1 ? 'is' : 'are'} not shown to your role.`
  if (state.viewer === 'member') return 'No change visible to your role.'
  return 'No change recorded for this save. Webhook addresses and list entries beyond the 100th are not kept in the history, so this save may still have changed one of them.'
}

function renderEntry(entry) {
  const needle = state.search.trim().toLowerCase()
  const filtering = Boolean(state.scope || needle || state.restoresOnly)
  const shown = entry.changes.filter((c) => (!state.scope || c.scope === state.scope)
    && (!needle || c.key.toLowerCase().includes(needle) || humanize(c.key).toLowerCase().includes(needle))
    && (!state.restoresOnly || c.restores))
  const item = el('li', { class: 'entry', 'data-status': entry.status, 'data-id': entry.id, 'data-actor': entry.actor ?? '' })
  item.append(el('div', { class: 'head' }, el('time', { dateTime: entry.at }, time(entry.at)), el('span', { class: 'who' }, entry.actor ?? 'unknown'), el('span', { class: 'muted' }, ROUTE_LABEL[entry.route]),
    entry.status === 'baseline' ? badge('first recorded save, history starts here', 'info') : null,
    entry.status === 'rejected' ? badge(`rejected, HTTP ${entry.statusCode ?? '?'}`, 'bad') : null))
  if (entry.status === 'rejected') item.append(el('p', { class: 'note', 'data-note': 'rejected' }, 'The server did not accept this save, so nothing changed.'))
  if (entry.status === 'applied' && entry.changes.length === 0 && !filtering) item.append(el('p', { class: 'muted', 'data-note': 'empty' }, emptyNote(entry)))
  if (entry.status === 'applied' && entry.changes.length > 0 && entry.hidden > 0 && !filtering) item.append(el('p', { class: 'muted', 'data-note': 'hidden' }, `${entry.hidden} more change${entry.hidden === 1 ? '' : 's'} not shown to your role.`))
  if (shown.length) item.append(el('ul', { class: 'changes' }, ...shown.map((c) => renderChange(c, entry))))
  const byLevel = { owner: entry.ignored.filter((i) => i.restrictedTo === 'owner'), staff: entry.ignored.filter((i) => i.restrictedTo === 'staff') }
  if (byLevel.owner.length) item.append(el('p', { class: 'note', 'data-note': 'ignored' }, `The server kept the stored value for: ${byLevel.owner.map((i) => humanize(i.key)).join(', ')}. Only the owner can change these.`))
  if (byLevel.staff.length) item.append(el('p', { class: 'note', 'data-note': 'ignored-staff' }, `The server kept the stored value for: ${byLevel.staff.map((i) => humanize(i.key)).join(', ')}. Only Wails staff can change these.`))
  return item
}

function renderCompleteness(differences, hidden) {
  const box = $('completeness')
  const unexplained = differences.filter((d) => d.reason === 'unexplained')
  const limited = differences.filter((d) => d.reason === 'limited')
  const webhooks = differences.filter((d) => d.reason === 'webhook')
  const card = el('section', { class: 'card', 'data-tone': unexplained.length ? 'warn' : '', id: 'completeness-card' }, el('h2', {}, 'How complete is this history?'))
  const list = el('ul', {})
  if (unexplained.length) list.append(el('li', { 'data-part': 'unexplained' }, `${unexplained.length} current value${unexplained.length === 1 ? ' is' : 's are'} not explained by any saved change: ${unexplained.map((d) => humanize(d.key)).join(', ')}. It was changed some other way, or before this history began.`))
  else list.append(el('li', { 'data-part': 'explained' }, 'Every value you can see matches the saved changes.'))
  if (webhooks.length) list.append(el('li', { 'data-part': 'webhooks' }, 'Webhook addresses are never recorded, so changes to them do not appear.'))
  if (limited.length) list.append(el('li', { 'data-part': 'limited' }, `${limited.length} long list${limited.length === 1 ? ' is' : 's are'} recorded cut at 100 entries (${limited.map((d) => humanize(d.key)).join(', ')}). Edits beyond the 100th entry do not appear.`))
  if (hidden > 0) list.append(el('li', { 'data-part': 'hidden' }, `${hidden} change${hidden === 1 ? '' : 's'} to settings your role cannot see ${hidden === 1 ? 'is' : 'are'} not shown.`))
  card.append(list)
  box.replaceChildren(card)
}

function render() {
  const story = state.story
  const mask = maskOf(state.viewer)
  const view = forViewer(state.replay.entries, mask)
  const differences = compareWithCurrent(state.replay.final, story.current, story.helpers)
  renderCompleteness(differencesForViewer(differences, mask, story.helpers), view.hiddenChanges)

  const actors = [...new Set(view.entries.map((e) => e.actor).filter(Boolean))].sort()
  const actorSelect = $('actor')
  if (actorSelect.options.length - 1 !== actors.length) actorSelect.replaceChildren(el('option', { value: '' }, 'Everyone'), ...actors.map((a) => el('option', { value: a }, a)))
  actorSelect.value = state.actor

  const entries = view.entries.filter(matches).reverse()
  const root = $('history')
  root.replaceChildren()
  if (entries.length === 0) { root.append(el('div', { class: 'empty', id: 'empty' }, 'Nothing matches the current filters.')); return }
  let day = null
  let list = null
  for (const entry of entries) {
    if (dayOf(entry.at) !== day) {
      day = dayOf(entry.at)
      root.append(el('h2', { class: 'day' }, day))
      list = el('ol', { class: 'entries' })
      root.append(list)
    }
    list.append(renderEntry(entry))
  }
}

function start(story) {
  const roles = story.roles
  const helpers = {
    withConfigurationDefaults: (c) => ({ ...story.defaults.configuration, ...c }),
    withSettingsDefaults: (s) => ({ ...story.defaults.settings, ...s }),
    ...story.keys,
  }
  story.helpers = helpers
  state.story = story
  state.replay = buildHistory(story.rows, { helpers, roleOf: (id) => roles[id] ?? 'member' })
  $('subtitle').textContent = `${state.replay.entries.length} saves recorded for this server. Demo data, built by the real audit code.`
  render()
}

async function load() {
  try {
    const response = await fetch('../fixtures/story.json')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    start(await response.json())
  } catch (error) {
    $('history').replaceChildren(el('div', { class: 'error', id: 'load-error', role: 'alert' }, `The history could not be loaded: ${error.message}. Nothing is shown rather than a wrong picture.`))
  }
}

for (const [id, viewer] of [['as-owner', 'owner'], ['as-member', 'member'], ['as-staff', 'staff']]) {
  $(id).addEventListener('click', () => {
    state.viewer = viewer
    for (const [other, name] of [['as-owner', 'owner'], ['as-member', 'member'], ['as-staff', 'staff']]) $(other).setAttribute('aria-pressed', String(viewer === name))
    if (state.story) render()
  })
}
$('actor').addEventListener('change', (e) => { state.actor = e.target.value; render() })
$('scope').addEventListener('change', (e) => { state.scope = e.target.value; render() })
$('search').addEventListener('input', (e) => { state.search = e.target.value; render() })
$('restores').addEventListener('change', (e) => { state.restoresOnly = e.target.checked; render() })
$('rejected').addEventListener('change', (e) => { state.showRejected = e.target.checked; render() })
load()
