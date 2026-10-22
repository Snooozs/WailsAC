import { explainLog } from './dist/explain.js'
import { redact } from './dist/redact.js'

const EXAMPLE = [
  '[ 04:03:30 ] ^0[^1Wails^0] ^1Wails cannot start until these lines exist before "ensure Wails" in server.cfg:^7',
  '[ 04:03:30 ] ^0[^1Wails^0] ^1  add_unsafe_worker_permission "Wails"^7',
  '[ 04:03:30 ] ^0[^1Wails^0] ^1Restart FXServer after updating server.cfg. A resource restart alone is not sufficient.^7',
  '[ 04:03:41 ] ^0[^1Wails^0] ^1No license is assigned to this server IP. Set this IP on the license in the Wails panel.^7',
  '[ 04:03:41 ] ^0[^1Wails^0] ^1Detected public IP: 203.0.113.7. ^7',
  '[ 04:05:02 ] player: license:0123456789abcdef0123456789abcdef01234567 steam:110000112345678 from 198.51.100.23',
  'Player report: [WailsAC]',
  'Secure client transport failed.',
  'Please reconnect.',
].join('\n')

const log = document.getElementById('log')
const result = document.getElementById('result')
const redacted = document.getElementById('redacted')
const keepip = document.getElementById('keepip')
const summary = document.getElementById('redact-summary')
const copy = document.getElementById('copy')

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

function renderExplanation(report) {
  result.replaceChildren()
  if (report.groups.length === 0 && report.unrecognizedWails.length === 0) {
    result.append(el('p', { class: 'empty', id: 'nothing' }, 'No Wails message recognised in this text.'))
    return
  }
  const list = el('ul', { class: 'groups' })
  for (const { entry, count, captures, details, lines } of report.groups) {
    const item = el('li', { class: 'group', 'data-severity': entry.severity, 'data-id': entry.id })
    const times = count > 1 ? ` · seen ${count} times` : ''
    item.append(el('span', { class: 'tag' }, `${entry.severity} · ${entry.id}${times}`), el('h3', {}, entry.title), el('p', {}, entry.cause))
    const facts = [...Object.entries(captures).map(([k, v]) => `${k}: ${v}`), ...details.map((d) => `line: ${d}`)]
    if (facts.length) item.append(el('div', { class: 'facts' }, facts.join('\n')))
    if (entry.steps.length) item.append(el('ol', {}, ...entry.steps.map((step) => el('li', {}, step))))
    list.append(item)
  }
  result.append(list)
  if (report.unrecognizedWails.length) {
    const unknown = el('div', { class: 'unknown', id: 'unknown' }, el('div', { class: 'tag' }, `${report.unrecognizedWails.length} Wails line(s) not explained yet`))
    for (const line of report.unrecognizedWails) unknown.append(el('code', {}, line))
    result.append(unknown)
  }
  result.append(el('p', { class: 'note' }, `${report.stats.recognizedLines} of ${report.stats.lines} lines recognised.`))
}

function renderRedaction() {
  const out = redact(log.value, { keepServerIp: keepip.checked })
  redacted.textContent = out.text
  const replaced = Object.values(out.counts).reduce((a, b) => a + b, 0)
  summary.textContent = log.value.trim() === '' ? '' : `${replaced} value(s) replaced.`
}

function run() {
  renderExplanation(explainLog(log.value))
  renderRedaction()
}

document.getElementById('explain').addEventListener('click', run)
document.getElementById('example').addEventListener('click', () => {
  log.value = EXAMPLE
  run()
})
keepip.addEventListener('change', renderRedaction)
log.addEventListener('input', renderRedaction)
copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(redacted.textContent ?? '')
    copy.textContent = 'Copied'
  } catch {
    copy.textContent = 'Select and copy manually'
  }
})
