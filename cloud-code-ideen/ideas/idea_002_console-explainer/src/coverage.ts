// How much of what the resource can print does the catalogue explain? Extracts the string literals
// passed to the console helpers in server.lua and runs them through the explainer. Informational:
// many messages are developer-only or composed at runtime, so 100 % is not the goal; the list of
// uncovered literals is what maintainers read when they add a customer-facing message.
import { explainLog } from './explain.ts'

export type CoverageReport = {
  total: number
  covered: number
  uncovered: string[]
}

const HELPERS = ['logWarn', 'logOk', 'log']

/** printf-style specifiers become sample values so the regexes in the catalogue can match. */
export function sampleFromFormat(literal: string): string {
  return literal.replace(/%(?:\.\d+)?[sdf]/g, (spec) => (spec.endsWith('s') ? '203.0.113.7' : spec.includes('.') ? '1.5' : '7'))
}

export function extractConsoleLiterals(luaSource: string): string[] {
  const found = new Set<string>()
  for (const helper of HELPERS) {
    // helper('text...') or helper(('text...'):format(...)); one-line literals only
    for (const quote of ["'", '"']) {
      const body = `(?:[^${quote}\\\\\\n]|\\\\.)*`
      const pattern = new RegExp(`\\b${helper}\\(\\(?${quote}(${body})${quote}`, 'g')
      for (const match of luaSource.matchAll(pattern)) {
        const literal = match[1].replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\n/g, ' ')
        if (literal.length >= 12) found.add(literal)
      }
    }
  }
  return [...found]
}

export function measureCoverage(luaSource: string): CoverageReport {
  const literals = extractConsoleLiterals(luaSource)
  const uncovered: string[] = []
  let covered = 0
  for (const literal of literals) {
    const report = explainLog(`[Wails] ${sampleFromFormat(literal)}`)
    if (report.groups.length > 0) covered++
    else uncovered.push(literal)
  }
  return { total: literals.length, covered, uncovered }
}
