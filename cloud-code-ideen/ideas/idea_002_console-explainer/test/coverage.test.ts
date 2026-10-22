import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractConsoleLiterals, measureCoverage, sampleFromFormat } from '../src/coverage.ts'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const lua = readFileSync(resolve(repo, 'Wails/stuff/server/server.lua'), 'utf8')

test('extractor handles plain, escaped and :format() literals', () => {
  const sample = `logWarn('plain message here')\nlogOk(('Update %s available'):format(v))\nlog('it\\'s fine, really ok')\nlogWarn(variable)\nlogWarn(("Detected public IP: %s. "):format(ip))`
  assert.deepEqual(extractConsoleLiterals(sample).sort(), ['Detected public IP: %s. ', 'Update %s available', "it's fine, really ok", 'plain message here'].sort())
  assert.equal(sampleFromFormat('retrying in %.1f seconds, %d files, %s'), 'retrying in 1.5 seconds, 7 files, 203.0.113.7')
})

test('coverage on the real server.lua (informational; asserts only that the scan is meaningful)', (t) => {
  const report = measureCoverage(lua)
  t.diagnostic(`console literals: ${report.total}, explained: ${report.covered}, unexplained: ${report.uncovered.length}`)
  assert.ok(report.total >= 60, `only ${report.total} literals found, the extractor is probably stale`)
  assert.ok(report.covered >= 40, `the catalogue explains only ${report.covered} real console lines`)
  assert.ok(report.covered <= report.total)
})
