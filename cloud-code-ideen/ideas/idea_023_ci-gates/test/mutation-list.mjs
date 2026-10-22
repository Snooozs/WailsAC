// [what is broken, the text to find (occurs exactly once in src/gates.mjs), what replaces it]
export const MUTATIONS = [
  ['the known pair must be exactly two violations: three are accepted', "violations.length === 2 &&", "violations.length >= 2 &&"],
  ['one of the two violations may be about something else', ".every((l) => l.includes('\"license_watermark\"'))", ".some((l) => l.includes('\"license_watermark\"'))"],
  ['blind rules are tolerated', "if (Number(summary[2]) > 0) return", "if (Number(summary[2]) > 5) return"],
  ['contract lint exit 0 is not a pass', "if (status === 0) return { verdict: 'pass', note: 'no violation", "if (status === 99) return { verdict: 'pass', note: 'no violation"],
  ['an exit status of 1 passes a baseline gate', "const byStatus = (passNote) => ({ status, out }) => (status === 0", "const byStatus = (passNote) => ({ status, out }) => (status <= 1"],
  ['an empty run is a pass', "|| results.length === 0 ? 1 : 0)", "? 1 : 0)"],
  ['a failing gate does not fail the run', "results.some((r) => r.verdict === 'fail')", "results.some((r) => r.verdict === 'failx')"],
  ['a missing tool does not skip the gate', "if (gate.needs && !available[gate.needs]())", "if (false && gate.needs)"],
  ['--only is ignored', "if (only && !only.includes(gate.id)) continue", ""],
  ['the scanner gate no longer compares with its baseline', "`--check=${join(idea('idea_008_panel-scanner'), 'scan-baseline.json')}`", "'--check'"],
  ['the route matrix gate no longer compares with its baseline', "`--check=${join(idea('idea_007_route-matrix'), 'route-matrix.json')}`", "'--format=json'"],
  ['a gate killed by a signal counts as a pass', "status: child.status ?? 2", "status: child.status ?? 0"],
  ['the contract lint is run on the wrong root', "REPO], verdict: contractLintVerdict", "WORKSPACE], verdict: contractLintVerdict"],
  ['the table does not count failures', "count('fail')} FAIL`", "count('known')} FAIL`"],
  ['the migration gate fails on warnings too', "'--fail-on', 'error']", "'--fail-on', 'warn']"],
  ['the schema drift gate does not need PostgreSQL', "needs: 'postgres', run", "run"],
]
