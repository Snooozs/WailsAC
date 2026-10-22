// The rules say "this control has no name / this label labels nothing / this row cannot be used by keyboard".
// Those are claims about what a browser does, so the same snippets are turned into static HTML and put in real Chromium.
// The conversion is deliberately small; what it shares with the scanner is only the structure of the snippet.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launchChromium } from '../../../tools/browser.mjs'
import { rules, ts } from './load.mjs'
import { A1_FLAGGED, A1_NAMED, A2_FINE, A2_FLAGGED, A3_FINE, A3_FLAGGED, ICONS } from './cases.mjs'

const ICON_NAMES = new Set(['Trash2', 'Loader2', 'Pencil'])
const TAGS = { Button: 'button', button: 'button', Label: 'label', label: 'label', Input: 'input', input: 'input', Checkbox: 'input', TableRow: 'div', TableCell: 'div', div: 'div', span: 'span' }

/** JSX snippet to static HTML. Components that are not known render as text, the same assumption the scanner makes. */
function toHtml(code) {
  const sf = ts.createSourceFile('x.tsx', `const x = (${code});`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const root = sf.statements[0].declarationList.declarations[0].initializer.expression
  const attrText = (a) => {
    if (!a.initializer) return ''
    if (ts.isStringLiteral(a.initializer)) return a.initializer.text
    return null
  }
  const attrsOf = (el) => el.attributes.properties.filter((a) => ts.isJsxAttribute(a))
  const htmlAttrs = (attrs) => attrs.map((a) => {
    const name = a.name.getText(sf)
    const v = attrText(a)
    switch (name) {
      case 'className': return v ? ` class="${v}"` : ''
      case 'htmlFor': case 'for': return ` for="${v}"`
      case 'tabIndex': return ` tabindex="0"`
      case 'onClick': return ` onclick="window.__clicked=(window.__clicked||0)+1"`
      case 'onKeyDown': return ` onkeydown="if(event.key==='Enter')this.click()"`
      case 'role': case 'title': case 'id': case 'aria-label': case 'aria-labelledby': return ` ${name}="${v}"`
      default: return ''
    }
  }).join('')
  const expr = (e) => {
    if (ts.isParenthesizedExpression(e)) return expr(e.expression)
    if (ts.isStringLiteralLike(e)) return e.text
    if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e) || ts.isJsxFragment(e)) return node(e)
    if (ts.isConditionalExpression(e)) return expr(e.whenTrue)
    if (ts.isBinaryExpression(e)) return expr(e.right)
    return 'x'
  }
  const node = (n) => {
    if (ts.isJsxText(n)) return n.text
    if (ts.isJsxExpression(n)) return n.expression ? expr(n.expression) : ''
    if (ts.isJsxFragment(n)) return n.children.map(node).join('')
    const opening = ts.isJsxElement(n) ? n.openingElement : n
    const tag = opening.tagName.getText(sf)
    let attrs = attrsOf(opening)
    let children = ts.isJsxElement(n) ? n.children : []
    let htmlTag = TAGS[tag]
    const render = attrs.find((a) => a.name.getText(sf) === 'render')
    if (render && render.initializer?.expression && (ts.isJsxSelfClosingElement(render.initializer.expression) || ts.isJsxElement(render.initializer.expression))) {
      const target = ts.isJsxElement(render.initializer.expression) ? render.initializer.expression.openingElement : render.initializer.expression
      htmlTag = TAGS[target.tagName.getText(sf)]
      attrs = [...attrs.filter((a) => a !== render), ...attrsOf(target)]
    }
    if (ICON_NAMES.has(tag)) return '<svg width="10" height="10" aria-hidden="true"></svg>'
    if (!htmlTag) return '<span>x</span>'
    if (htmlTag === 'input') return `<input${htmlAttrs(attrs)}>`
    return `<${htmlTag}${htmlAttrs(attrs)}>${children.map(node).join('')}</${htmlTag}>`
  }
  return node(root)
}

const SR_ONLY = '<style>.sr-only{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}</style>'

test('A1 oracle: flagged snippets have an empty accessible name in Chromium, named snippets have one', async (t) => {
  const launched = await launchChromium()
  if (launched.skip) return t.skip(launched.skip)
  const { browser } = launched
  try {
    const page = await browser.newPage()
    const client = await page.context().newCDPSession(page)
    const nameOfOnlyButton = async (html) => {
      await page.setContent(`${SR_ONLY}${html}`)
      const { nodes } = await client.send('Accessibility.getFullAXTree')
      const buttons = nodes.filter((n) => n.role?.value === 'button')
      assert.equal(buttons.length, 1, `exactly one button in ${html}`)
      return buttons[0].name?.value ?? ''
    }
    for (const c of A1_FLAGGED) assert.equal(await nameOfOnlyButton(toHtml(c)), '', `browser says this button is unnamed: ${c}`)
    for (const c of A1_NAMED) assert.notEqual(await nameOfOnlyButton(toHtml(c)), '', `browser says this button is named: ${c}`)
    // ... and the scanner agrees with both lists (rules.test.mjs checks the same arrays)
    for (const c of A1_FLAGGED) assert.equal(rules(`${ICONS}export const A = () => (${c});`, 'A1').length, 1, c)
    for (const c of A1_NAMED) assert.equal(rules(`${ICONS}export const A = () => (${c});`, 'A1').length, 0, c)
  } finally {
    await browser.close()
  }
})

test('A2 oracle: flagged labels have no control in Chromium, the others do', async (t) => {
  const launched = await launchChromium()
  if (launched.skip) return t.skip(launched.skip)
  const { browser } = launched
  try {
    const page = await browser.newPage()
    const hasControl = async (html) => {
      await page.setContent(html)
      return page.evaluate(() => document.querySelector('label').control !== null)
    }
    for (const c of A2_FLAGGED) assert.equal(await hasControl(toHtml(c)), false, `label labels nothing: ${c}`)
    for (const c of A2_FINE) assert.equal(await hasControl(toHtml(c)), true, `label has a control: ${c}`)
    for (const c of A2_FLAGGED) assert.equal(rules(`export const A = () => (${c});`, 'A2').length, 1, c)
    for (const c of A2_FINE) assert.equal(rules(`export const A = () => (${c});`, 'A2').length, 0, c)
  } finally {
    await browser.close()
  }
})

test('A3 oracle: flagged elements cannot be reached and activated with Tab and Enter, the others can', async (t) => {
  const launched = await launchChromium()
  if (launched.skip) return t.skip(launched.skip)
  const { browser } = launched
  try {
    const page = await browser.newPage()
    const activatedByKeyboard = async (html) => {
      await page.setContent(`<body>${html}</body>`)
      await page.evaluate(() => { window.__clicked = 0 })
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      return (await page.evaluate(() => window.__clicked)) > 0
    }
    for (const c of A3_FLAGGED) assert.equal(await activatedByKeyboard(toHtml(c)), false, `keyboard cannot use: ${c}`)
    for (const c of A3_FINE) assert.equal(await activatedByKeyboard(toHtml(c)), true, `keyboard can use: ${c}`)
    for (const c of A3_FLAGGED) assert.equal(rules(`export const A = () => (${c});`, 'A3').length, 1, c)
    for (const c of A3_FINE) assert.equal(rules(`export const A = () => (${c});`, 'A3').length, 0, c)
  } finally {
    await browser.close()
  }
})

test('the oracle is not vacuous: it tells a labelled button from an unlabelled one', async (t) => {
  const launched = await launchChromium()
  if (launched.skip) return t.skip(launched.skip)
  const { browser } = launched
  try {
    const page = await browser.newPage()
    const client = await page.context().newCDPSession(page)
    await page.setContent(`${toHtml('<Button><Trash2 /></Button>')}${toHtml('<Button aria-label="Delete"><Trash2 /></Button>')}`)
    const { nodes } = await client.send('Accessibility.getFullAXTree')
    assert.deepEqual(nodes.filter((n) => n.role?.value === 'button').map((n) => n.name?.value ?? ''), ['', 'Delete'])
  } finally {
    await browser.close()
  }
})
