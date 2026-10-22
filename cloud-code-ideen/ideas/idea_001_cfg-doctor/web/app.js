import { diagnose, adviseIp } from './dist/index.js'

const EXAMPLES = {
  good: `set onesync on\nadd_ace resource.Wails command allow\nadd_unsafe_child_process_permission "Wails"\nadd_unsafe_worker_permission "Wails"\n\nensure chat\nensure Wails\n`,
  order: `set onesync on\nensure chat\nensure Wails\n\nadd_ace resource.Wails command allow\nadd_unsafe_child_process_permission "Wails"\nadd_unsafe_worker_permission "Wails"\n`,
  worker: `set onesync on\nadd_ace resource.Wails command allow\nadd_unsafe_child_process_permission "Wails"\nensure Wails\n`,
}

const textarea = document.getElementById('cfg')
const result = document.getElementById('result')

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

function render(report) {
  result.replaceChildren()
  const state = report.likelyReady ? 'ready' : 'blocked'
  const headline = report.likelyReady
    ? report.summary.warnings + report.summary.infos === 0
      ? 'Looks ready. Restart the whole FXServer to apply it.'
      : 'No blocking problem found. Read the notes below.'
    : `${report.summary.errors} problem${report.summary.errors === 1 ? '' : 's'} would keep protection closed.`
  result.append(el('div', { class: 'verdict', 'data-state': state, id: 'verdict' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), headline))
  const list = el('ul', { class: 'findings' })
  for (const finding of report.findings) {
    const item = el('li', { class: 'finding', 'data-severity': finding.severity, 'data-id': finding.id })
    item.append(el('span', { class: 'tag' }, `${finding.severity} · ${finding.id}`), el('h3', {}, finding.title), el('p', {}, finding.detail))
    if (finding.fix) item.append(el('div', { class: 'fixlabel' }, 'Fix'), el('code', { class: 'fix' }, finding.fix))
    if (finding.where) item.append(el('div', { class: 'where' }, finding.where))
    list.append(item)
  }
  result.append(list)
  if (report.suggestedBlock) {
    const copy = el('button', { type: 'button', id: 'copy-block' }, 'Copy block')
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(report.suggestedBlock)
        copy.textContent = 'Copied'
      } catch {
        copy.textContent = 'Select and copy manually'
      }
    })
    result.append(
      el('div', { class: 'block', id: 'suggested' },
        el('div', { class: 'tag' }, 'Corrected block'),
        el('p', { class: 'note' }, 'Put these lines above the first line that starts Wails (above any "ensure Wails"), remove the old copies, then restart the whole FXServer.'),
        el('pre', {}, report.suggestedBlock),
        copy),
    )
  }
  result.append(el('p', { class: 'note' }, 'This is a static check. The message Wails prints at startup remains the authority.'))
}

function run() {
  render(diagnose(textarea.value, { panel: { disableNpcPopulation: document.getElementById('npc').checked } }))
}

document.getElementById('check').addEventListener('click', run)
document.getElementById('npc').addEventListener('change', run)
for (const button of document.querySelectorAll('[data-example]')) {
  button.addEventListener('click', () => {
    textarea.value = EXAMPLES[button.dataset.example]
    run()
  })
}

const ipInput = document.getElementById('ip')
const ipResult = document.getElementById('ip-result')
const LEVEL_LABEL = { good: 'plausible', warn: 'probably wrong', error: 'cannot be used' }
function renderIp() {
  ipResult.replaceChildren()
  const value = ipInput.value
  if (value.trim() === '') {
    ipResult.removeAttribute('data-level')
    return
  }
  const advice = adviseIp(value)
  ipResult.setAttribute('data-level', advice.level)
  const head = el('div', {}, el('span', { class: 'badge' }, LEVEL_LABEL[advice.level]))
  ipResult.append(head)
  if (advice.canonical) ipResult.append(el('p', { id: 'ip-canonical' }, `Stored as: ${advice.canonical} (${advice.klass})`))
  for (const note of advice.notes) ipResult.append(el('p', {}, note))
}
ipInput.addEventListener('input', renderIp)
