// A stand-in for the database in the demo: answers the subset of Prisma `where` the export builds.
// The tests compare it with SQLite (test/support.mjs has the same logic, checked against SQL).
const iso = (v) => (v instanceof Date ? v.toISOString() : v)
function matchField(value, cond) {
  const v = iso(value)
  if (cond === null) return v === null || v === undefined
  if (typeof cond !== 'object') return v === cond
  for (const [op, arg] of Object.entries(cond)) {
    if (op === 'equals' && !(v === arg)) return false
    if (op === 'in' && !arg.includes(v)) return false
    if (op === 'not' && (arg === null ? v === null || v === undefined : v === arg)) return false
    if (['gt', 'gte', 'lt', 'lte'].includes(op)) {
      if (v === null || v === undefined) return false
      if (op === 'gt' && !(v > arg)) return false
      if (op === 'gte' && !(v >= arg)) return false
      if (op === 'lt' && !(v < arg)) return false
      if (op === 'lte' && !(v <= arg)) return false
    }
  }
  return true
}
export function matches(row, where) {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return cond.every((w) => matches(row, w))
    if (key === 'OR') return cond.some((w) => matches(row, w))
    return matchField(row[key], cond)
  })
}
export function findMany(rows, { where = {}, orderBy = [], take } = {}) {
  const out = rows.filter((r) => matches(r, where))
  out.sort((a, b) => {
    for (const o of orderBy) {
      const [key, dir] = Object.entries(o)[0]
      const x = iso(a[key]); const y = iso(b[key])
      if (x === y) continue
      return (x < y ? -1 : 1) * (dir === 'desc' ? -1 : 1)
    }
    return 0
  })
  return take === undefined ? out : out.slice(0, take)
}
