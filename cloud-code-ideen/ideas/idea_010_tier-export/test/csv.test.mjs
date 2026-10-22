import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { csv } from './load.mjs'
import { rng } from './support.mjs'

const { cellText, csvHeader, csvRows, guardFormula, quoteCell, safeFileName, toCsv, toJsonLines } = csv

/** An independent reader: Python's csv module parses what we wrote. */
function pythonParse(text) {
  const dir = mkdtempSync(join(tmpdir(), 'csv-oracle-'))
  try {
    const file = join(dir, 'in.csv')
    writeFileSync(file, text, 'utf8')
    const run = spawnSync('python3', ['-I', '-c', 'import csv, json, sys\nwith open(sys.argv[1], newline="", encoding="utf-8-sig") as f:\n    print(json.dumps(list(csv.reader(f, strict=True)), ensure_ascii=False))', file], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    return JSON.parse(run.stdout)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('formula guard: every string a spreadsheet would run gets an apostrophe, nothing else changes', () => {
  for (const s of ['=1+1', '+1', '-1', '@SUM(A1)', '\t=1', '\r=1', ' =1', '\u00a0=1', '\n+1', '=HYPERLINK("x")', '-2+3', "=cmd|' /C calc'!A0"]) assert.equal(guardFormula(s), `'${s}`, JSON.stringify(s))
  for (const s of ['', 'ok', 'a=b', 'a+b', '1-2', 'x@y', "'=1", '漢字', '2026-10-22T10:00:00Z', 'It\'s']) assert.equal(guardFormula(s), s, JSON.stringify(s))
  assert.equal(cellText(-5), '-5', 'a number is a number, never guarded')
  assert.equal(cellText(true), 'true')
  assert.equal(cellText(null), '')
  assert.equal(cellText(undefined), '')
  assert.equal(cellText(Number.NaN), '')
  assert.equal(cellText('-5'), "'-5", 'the same digits as a string are guarded')
})

test('control characters are removed, tab, newline and carriage return are kept as data', () => {
  assert.equal(cellText('a\u0000b\u0007c\u001bd\u007fe'), 'abcde')
  assert.equal(cellText('a\tb\nc\rd'), 'a\tb\nc\rd')
})

test('quoting: comma, quote, line breaks and edge spaces are quoted, quotes doubled', () => {
  assert.equal(quoteCell('plain'), 'plain')
  assert.equal(quoteCell('a,b'), '"a,b"')
  assert.equal(quoteCell('say "hi"'), '"say ""hi"""')
  assert.equal(quoteCell('a\nb'), '"a\nb"')
  assert.equal(quoteCell('a\rb'), '"a\rb"')
  assert.equal(quoteCell(' lead'), '" lead"')
  assert.equal(quoteCell('trail '), '"trail "')
  assert.equal(quoteCell(''), '')
})

test('file shape: CRLF line ends, header first, optional byte order mark, header and rows can be written separately', () => {
  const text = toCsv(['a', 'b'], [{ a: 1, b: 'x' }, { a: null, b: 'y,z' }])
  assert.equal(text, 'a,b\r\n1,x\r\n,"y,z"\r\n')
  assert.equal(toCsv(['a'], [], { bom: true }), '\ufeffa\r\n')
  assert.equal(csvHeader(['a', 'b']) + csvRows(['a', 'b'], [{ a: 1, b: 2 }]), toCsv(['a', 'b'], [{ a: 1, b: 2 }]))
  assert.equal(toCsv(['a'], [{ a: 'x' }]).includes('\ufeff'), false, 'no BOM unless asked')
  assert.equal(csvRows(['a'], []), '')
  assert.equal(csvHeader(['=x', 'a,b', 'say "hi"']), "'=x,\"a,b\",\"say \"\"hi\"\"\"\r\n", 'a column name is a cell like any other')
})

test('JSON Lines: one object per line, columns in order, types kept, missing values are null', () => {
  const text = toJsonLines(['b', 'a'], [{ a: 1, b: 'x' }, { a: null }])
  assert.equal(text, '{"b":"x","a":1}\n{"b":null,"a":null}\n')
  assert.deepEqual(text.trim().split('\n').map((l) => Object.keys(JSON.parse(l))), [['b', 'a'], ['b', 'a']])
  assert.equal(toJsonLines(['a'], [{ a: '=1+1' }]), '{"a":"=1+1"}\n', 'JSON keeps the raw text; the guard is for spreadsheets')
  assert.equal(toJsonLines(['a'], []), '')
})

test('file names built from the server name carry no path, header or control characters', () => {
  assert.equal(safeFileName(['wails', 'bans', 'My Server', '2026-10-22'], 'csv'), 'wails_bans_My-Server_2026-10-22.csv')
  for (const hostile of ['../../etc/passwd', 'a\r\nSet-Cookie: x=1', 'x"; filename="evil.exe', '漢字', '', '...', 'a/b\\c', 'x'.repeat(500)]) {
    const name = safeFileName(['wails', hostile], 'csv')
    assert.match(name, /^[A-Za-z0-9._-]+\.csv$/, JSON.stringify(hostile))
    assert.ok(name.length < 100)
    assert.ok(!name.includes('..'), name)
  }
  assert.equal(safeFileName(['', '  '], 'jsonl'), 'export.jsonl')
  assert.equal(safeFileName(['a'], 'c/s*v'), 'a.csv', 'the extension is cleaned too')
})

test('oracle: Python reads back exactly what was written, and no cell can start a formula (4000 random cells, hostile alphabet)', () => {
  const r = rng(77)
  const alphabet = ['a', 'Z', '0', '=', '+', '-', '@', ',', '"', '\n', '\r', '\t', ' ', "'", '漢', 'ö', ';', '|', '\u0000', '\u00a0']
  const cell = () => Array.from({ length: Math.floor(r() * 8) }, () => alphabet[Math.floor(r() * alphabet.length)]).join('')
  const columns = ['c1', 'c2', 'c3', 'c4']
  const rows = Array.from({ length: 1000 }, () => Object.fromEntries(columns.map((c) => [c, cell()])))
  const parsed = pythonParse(toCsv(columns, rows, { bom: true }))
  assert.equal(parsed.length, rows.length + 1)
  assert.deepEqual(parsed[0], columns)
  const dangerous = /^[\t\r\n\u00a0 ]*[=+\-@]/
  let guarded = 0
  parsed.slice(1).forEach((got, i) => {
    columns.forEach((c, k) => {
      const original = rows[i][c].replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      const expected = dangerous.test(original) || original.startsWith('\t') || original.startsWith('\r') ? `'${original}` : original
      assert.equal(got[k], expected, `row ${i} ${c}: ${JSON.stringify(rows[i][c])}`)
      assert.ok(!dangerous.test(got[k]) && !got[k].startsWith('\t') && !got[k].startsWith('\r'), `a cell can still start a formula: ${JSON.stringify(got[k])}`)
      if (got[k] !== original) guarded++
    })
  })
  assert.ok(guarded > 100, `${guarded} guarded cells: the alphabet really produces formula starts`)
})
