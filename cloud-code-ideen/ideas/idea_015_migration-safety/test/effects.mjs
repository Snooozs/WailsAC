// Runs a migration on a throwaway PostgreSQL that holds one coherent synthetic row in every table and reports what the
// migration did: catalog before/after, rows before/after. It is the oracle the linter is compared with; it knows nothing
// about the linter's rules.

const q = (name) => `"${String(name).replace(/"/g, '""')}"`
const lit = (v) => `'${String(v).replace(/'/g, "''")}'`

const SNAPSHOT_SQL = `SELECT jsonb_build_object(
  'tables', (SELECT coalesce(jsonb_agg(c.relname ORDER BY c.relname), '[]') FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')),
  'columns', (SELECT coalesce(jsonb_object_agg(c.relname || '.' || a.attname, jsonb_build_object('type', format_type(a.atttypid, a.atttypmod), 'notNull', a.attnotnull, 'default', pg_get_expr(d.adbin, d.adrelid), 'generated', a.attgenerated, 'identity', a.attidentity)), '{}')
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r','p') AND c.relnamespace = 'public'::regnamespace),
  'indexes', (SELECT coalesce(jsonb_object_agg(ic.relname, jsonb_build_object('table', t.relname, 'def', pg_get_indexdef(i.indexrelid), 'unique', i.indisunique, 'primary', i.indisprimary)), '{}')
    FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_class t ON t.oid = i.indrelid WHERE t.relnamespace = 'public'::regnamespace),
  'constraints', (SELECT coalesce(jsonb_object_agg(con.conname || '@' || c.relname, jsonb_build_object('type', con.contype, 'def', pg_get_constraintdef(con.oid), 'table', c.relname, 'validated', con.convalidated)), '{}')
    FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid WHERE c.relnamespace = 'public'::regnamespace),
  'enums', (SELECT coalesce(jsonb_object_agg(t.typname, (SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid)), '{}') FROM pg_type t WHERE t.typtype = 'e' AND t.typnamespace = 'public'::regnamespace)
)`

export function snapshot(pg, db) { return JSON.parse(pg.run(SNAPSHOT_SQL, { db }).trim()) }

/** What a migration took away or tightened, from two catalog snapshots. */
export function diffCatalog(before, after) {
  const lost = []
  const narrowed = []
  const added = []
  const redefined = []
  for (const t of before.tables) if (!after.tables.includes(t)) lost.push(`table:${t}`)
  for (const [key, was] of Object.entries(before.columns)) {
    const table = key.split('.')[0]
    if (!after.tables.includes(table)) continue
    const now = after.columns[key]
    if (!now) { lost.push(`column:${key}`); continue }
    if (!was.notNull && now.notNull) narrowed.push(`not-null:${key}`)
    if (was.type !== now.type) narrowed.push(`type:${key}:${was.type}->${now.type}`)
    if (was.default !== null && now.default === null) narrowed.push(`default-dropped:${key}`)
  }
  for (const key of Object.keys(after.columns)) if (!before.columns[key] && before.tables.includes(key.split('.')[0])) added.push(`column:${key}`)
  for (const [name, was] of Object.entries(before.indexes)) {
    if (!after.tables.includes(was.table)) continue
    if (!after.indexes[name]) lost.push(`index:${name}`)
    else if (after.indexes[name].def !== was.def) redefined.push(`index:${name}`)
  }
  for (const [name, now] of Object.entries(after.indexes)) {
    if (before.indexes[name]) continue
    if (before.tables.includes(now.table)) { added.push(`index:${name}`); if (now.unique && !now.primary) narrowed.push(`unique-index:${name}`) }
  }
  for (const [key, was] of Object.entries(before.constraints)) {
    if (!after.tables.includes(was.table)) continue
    if (!after.constraints[key]) lost.push(`constraint:${key}`)
    else if (after.constraints[key].def !== was.def) redefined.push(`constraint:${key}`)
  }
  for (const [key, now] of Object.entries(after.constraints)) {
    if (before.constraints[key] || !before.tables.includes(now.table)) continue
    added.push(`constraint:${key}`)
    if ('pufcx'.includes(now.type)) narrowed.push(`constraint:${now.type}:${key}`)
  }
  for (const [type, labels] of Object.entries(before.enums)) {
    if (!after.enums[type]) { lost.push(`type:${type}`); continue }
    for (const label of labels) if (!after.enums[type].includes(label)) lost.push(`enum-value:${type}.${label}`)
  }
  for (const [type, labels] of Object.entries(after.enums)) if (!before.enums[type]) added.push(`type:${type}`); else for (const l of labels) if (!before.enums[type].includes(l)) added.push(`enum-value:${type}.${l}`)
  return { lost, narrowed, added, redefined }
}

const rowsSql = (table) => `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]') FROM ${q(table)} t`

export function readRows(pg, db, tables) {
  const out = {}
  if (!tables.length) return out
  const results = pg.batch(tables.map(rowsSql), { db })
  tables.forEach((t, i) => { out[t] = JSON.parse(results[i]) })
  return out
}

/** Rows that changed between two reads, comparing only the columns both reads have. */
export function diffRows(before, after) {
  const changed = []
  const lost = []
  const added = []
  const columns = {}
  for (const [table, was] of Object.entries(before)) {
    const now = after[table]
    if (!now) continue
    if (now.length < was.length) { lost.push(table); continue }
    if (now.length > was.length) added.push(table)
    const keys = was[0] ? Object.keys(was[0]).filter((k) => now[0] && k in now[0]) : []
    const project = (rows) => JSON.stringify(rows.map((r) => Object.fromEntries(keys.map((k) => [k, r[k]]))))
    if (was.length && project(was) !== project(now.slice(0, was.length))) {
      changed.push(table)
      columns[table] = keys.filter((k) => JSON.stringify(was.map((r) => r[k])) !== JSON.stringify(now.slice(0, was.length).map((r) => r[k])))
    }
  }
  return { changed, lost, added, columns }
}

function typeValue(type, enums) {
  const base = type.replace(/\(.*\)/, '')
  if (type.endsWith('[]')) return `'{}'`
  if (/^(text|character varying|character|citext|varchar)/.test(base)) return lit('seed')
  if (/^(integer|smallint|bigint|numeric|double precision|real|int)/.test(base)) return '1'
  if (base === 'boolean') return 'false'
  if (/^timestamp/.test(base)) return 'now()'
  if (base === 'date') return 'current_date'
  if (/^jsonb?$/.test(base)) return `'{}'`
  if (base === 'bytea') return `'\\x00'`
  if (base === 'uuid') return 'gen_random_uuid()'
  const label = enums[base.replace(/"/g, '')]?.[0]
  if (label) return lit(label)
  return null
}

/** One coherent row in every empty table, parents first, foreign keys pointing at the parents' rows. */
export function seed(pg, db) {
  const snap = snapshot(pg, db)
  const counts = pg.batch(snap.tables.map((t) => `SELECT count(*) FROM ${q(t)}`), { db })
  const empty = snap.tables.filter((_, i) => counts[i] === '0')
  if (!empty.length) return { seeded: [] }
  const fks = JSON.parse(pg.run(`SELECT coalesce(jsonb_agg(jsonb_build_object('table', c.relname, 'parent', p.relname,
      'columns', (SELECT jsonb_agg(a.attname ORDER BY k.ord) FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum),
      'refColumns', (SELECT jsonb_agg(a.attname ORDER BY k.ord) FROM unnest(con.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum))), '[]')
    FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_class p ON p.oid = con.confrelid WHERE con.contype = 'f' AND c.relnamespace = 'public'::regnamespace`, { db }).trim())
  const order = []
  const visiting = new Set()
  const visit = (t) => {
    if (order.includes(t) || visiting.has(t)) return
    visiting.add(t)
    for (const fk of fks.filter((f) => f.table === t && f.parent !== t)) visit(fk.parent)
    visiting.delete(t)
    order.push(t)
  }
  empty.forEach(visit)
  const seeded = []
  const failed = []
  for (const table of order.filter((t) => empty.includes(t))) {
    const cols = Object.entries(snap.columns).filter(([k]) => k.startsWith(`${table}.`)).map(([k, v]) => [k.slice(table.length + 1), v])
    const names = []
    const values = []
    let ok = true
    for (const [name, info] of cols) {
      if (info.generated || info.identity) continue
      const fk = fks.find((f) => f.table === table && f.parent !== table && f.columns.includes(name))
      if (fk) {
        const refColumn = fk.refColumns[fk.columns.indexOf(name)]
        const parentValue = pg.run(`SELECT ${q(refColumn)}::text FROM ${q(fk.parent)} LIMIT 1`, { db }).trim()
        if (parentValue) { names.push(q(name)); values.push(`${lit(parentValue)}::${info.type}`); continue }
      }
      if (!info.notNull || info.default !== null) continue
      const v = typeValue(info.type, snap.enums)
      if (v === null) { ok = false; break }
      names.push(q(name)); values.push(v)
    }
    if (!ok) { failed.push(table); continue }
    const result = pg.tryRun(names.length ? `INSERT INTO ${q(table)} (${names.join(', ')}) VALUES (${values.join(', ')})` : `INSERT INTO ${q(table)} DEFAULT VALUES`, { db })
    if (result.ok) seeded.push(table); else failed.push(`${table}: ${result.stderr.split('\n')[0]}`)
  }
  return { seeded, failed }
}

/**
 * Applies one migration file inside one transaction (as a single simple query would be). Returns what happened with
 * seeded rows; if it fails with rows it is retried on emptied tables, so the chain can go on and the failure is kept.
 */
export function applyMigration(pg, db, sql) {
  const before = snapshot(pg, db)
  const rowsBefore = readRows(pg, db, before.tables)
  const single = !/\bCONCURRENTLY\b/i.test(sql)
  const first = pg.tryRun(sql, { db, single })
  let failedWithRows = null
  if (!first.ok) {
    failedWithRows = first.stderr.split('\n').find((l) => /ERROR/.test(l)) ?? first.stderr
    if (before.tables.length) pg.run(`TRUNCATE ${before.tables.map(q).join(', ')} CASCADE`, { db, quiet: true })
    const second = pg.tryRun(sql, { db, single })
    if (!second.ok) return { ok: false, error: second.stderr, failedWithRows }
  }
  const after = snapshot(pg, db)
  const rowsAfter = readRows(pg, db, after.tables)
  const catalog = diffCatalog(before, after)
  const rows = failedWithRows ? { changed: [], lost: [], added: [], columns: {} } : diffRows(rowsBefore, rowsAfter)
  return { ok: true, failedWithRows, before, after, catalog, rows, rowCounts: Object.fromEntries(Object.entries(rowsBefore).map(([t, r]) => [t, r.length])) }
}

/**
 * Whatever the migration took away, tightened or wrote must be reported by some rule. Returns a list of problems.
 * `rules` is the set of rule ids the linter reported for the file (any severity).
 */
export function completenessProblems(effect, rules) {
  const problems = []
  if (effect.catalog.lost.length && !rules.has('M1') && !rules.has('M2')) problems.push(`lost ${effect.catalog.lost} but only ${[...rules]} reported`)
  if (effect.catalog.redefined.length && !['M1', 'M2', 'M3'].some((r) => rules.has(r))) problems.push(`redefined ${effect.catalog.redefined} but only ${[...rules]} reported`)
  if (effect.catalog.narrowed.length && !rules.has('M3')) problems.push(`narrowed ${effect.catalog.narrowed} but only ${[...rules]} reported`)
  if ((effect.rows.changed.length || effect.rows.lost.length || effect.rows.added.length) && !rules.has('M5') && !rules.has('M1') && !rules.has('M2')) problems.push(`rows changed ${effect.rows.changed} lost ${effect.rows.lost} added ${effect.rows.added} but only ${[...rules]} reported`)
  return problems
}
