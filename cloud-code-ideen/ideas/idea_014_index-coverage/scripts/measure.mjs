#!/usr/bin/env node
// Runs the questions behind F-021, F-022 and F-023 on a throwaway PostgreSQL 16 built from the REAL migrations, filled with
// synthetic rows. Prints plan summaries and timings and (with --write=file) renders PG-MEASUREMENTS.md.
// The numbers are from this machine and invented data: they show orders of magnitude and plan shapes, not production latency.
// Usage: node scripts/measure.mjs [--scale=1] [--write=PG-MEASUREMENTS.md]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { postgresAvailable, startTempPostgres } from '../../../tools/tmp-postgres.mjs'

if (!postgresAvailable()) { console.error('no local PostgreSQL server found'); process.exit(2) }
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const scale = Number(arg('scale') ?? 1)
const panel = resolve(new URL('../../../../Panel', import.meta.url).pathname)
const migrationsDir = join(panel, 'packages/database/prisma/migrations')
const names = readdirSync(migrationsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()

const N = { licenses: 300, players: 150_000 * scale, identifiersPerPlayer: 4, bans: 300_000 * scale, metricsDays: 90, devLogs: 100_000 * scale }
const pg = await startTempPostgres({ settings: { shared_buffers: '512MB', work_mem: '32MB', max_parallel_workers_per_gather: 0 } })
const lines = []
const out = (s = '') => { lines.push(s); console.log(s) }
try {
  pg.createDb('panel')
  const db = { db: 'panel' }
  for (const n of names) pg.run(readFileSync(join(migrationsDir, n, 'migration.sql'), 'utf8'), db)

  const t0 = Date.now()
  pg.run(`
    SET session_replication_role = replica;
    SELECT setseed(0.42);
    INSERT INTO licenses (id, "licenseKey", "ownerId", "updatedAt") SELECT 'lic' || g, 'key' || g, 'u0', now() FROM generate_series(0, ${N.licenses - 1}) g;
    INSERT INTO players (id, "licenseId", "playerName", "playerLicense")
      SELECT 'p' || g, 'lic' || (g % ${N.licenses}), 'name' || g, 'license:' || g FROM generate_series(0, ${N.players - 1}) g;
    INSERT INTO player_identifiers (id, "playerId", type, value)
      SELECT 'i' || g || '_' || t.type, 'p' || g, t.type::"IdentifierType", lower(t.type) || ':' || (g * 7919 % 1000003) || '_' || g
      FROM generate_series(0, ${N.players - 1}) g, (VALUES ('STEAM'), ('DISCORD'), ('LICENSE'), ('IP')) t(type);
    INSERT INTO bans (id, "licenseId", "playerId", reason, "detectionType", "bannedBy", "bannedAt", "revokedAt")
      SELECT 'b' || g, 'lic' || ((g % ${N.players}) % ${N.licenses}), 'p' || (g % ${N.players}), 'synthetic reason', 'NoClip', 'Wails Anticheat',
             now() - (random() * interval '400 days'), CASE WHEN random() < 0.3 THEN now() ELSE NULL END
      FROM generate_series(0, ${N.bans - 1}) g;
    INSERT INTO server_metrics (id, "licenseId", "timestamp", "playerCount", "banCount")
      SELECT 'm' || l || '_' || h, 'lic' || l, date_trunc('hour', now()) - h * interval '1 hour', 20, 5
      FROM generate_series(0, ${N.licenses - 1}) l, generate_series(0, ${N.metricsDays * 24 - 1}) h;
    INSERT INTO dev_log_batches (id, "licenseId", "encryptedKey", iv, ciphertext, "authTag", "severityCounts", "entryCount", "createdAt")
      SELECT 'd' || g, 'lic' || (g % ${N.licenses}), 'k', 'iv', repeat('x', 200), 'tag', '{}', 10, now() - (random() * interval '14 days')
      FROM generate_series(0, ${N.devLogs - 1}) g;
    RESET session_replication_role;
    ANALYZE;`, db)
  const counts = pg.run(`SELECT 'bans ' || (SELECT count(*) FROM bans) || ', players ' || (SELECT count(*) FROM players) || ', player_identifiers ' || (SELECT count(*) FROM player_identifiers) || ', server_metrics ' || (SELECT count(*) FROM server_metrics) || ', dev_log_batches ' || (SELECT count(*) FROM dev_log_batches)`, db).trim()

  const summarize = (json) => {
    const nodes = []
    const walk = (p) => { nodes.push(p); (p.Plans ?? []).forEach(walk) }
    const root = JSON.parse(json)[0]
    walk(root.Plan)
    const clip = (s) => (s.length > 70 ? `${s.slice(0, 67)}...` : s)
    const describe = (n) => `${n['Node Type']}${n['Index Name'] ? ` using ${n['Index Name']}${n['Index Cond'] ? ` [${clip(n['Index Cond'])}]` : ''}` : n['Relation Name'] ? ` on ${n['Relation Name']}` : ''}${n.Filter && n['Index Name'] ? ' + filter' : ''}`
    const triggers = (root.Triggers ?? []).filter((t) => t.Calls > 0).map((t) => `${t['Constraint Name'] ?? t['Trigger Name']} ${Math.round(t.Time)} ms (${t.Calls} calls)`)
    return { plan: nodes.map(describe).join(' > '), ms: root['Execution Time'], triggers }
  }
  const run = (sql, { runs = 5, transaction = false } = {}) => {
    const times = []
    let last
    for (let i = 0; i < runs; i++) {
      const statement = `EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`
      const json = transaction ? pg.run(`BEGIN;\n${statement};\nROLLBACK;`, db).replace(/^BEGIN\n/, '').replace(/\nROLLBACK\n?$/, '') : pg.run(`${statement}`, db)
      last = summarize(json)
      times.push(last.ms)
    }
    times.sort((a, b) => a - b)
    return { ...last, ms: times[Math.floor(times.length / 2)] }
  }
  const row = (label, r) => out(`| ${label} | ${r.plan} | ${r.ms < 1 ? r.ms.toFixed(2) : r.ms < 100 ? r.ms.toFixed(1) : Math.round(r.ms)} ms |${r.triggers.length ? ` ${r.triggers.join('; ')}` : ''}`)
  const header = (title, note) => { out(`\n## ${title}\n`); if (note) out(`${note}\n`); out('| case | plan | median of 5 |'); out('|---|---|---|') }

  out('# PostgreSQL measurements')
  out('')
  out(`Generated by \`ideas/idea_014_index-coverage/scripts/measure.mjs\` (scale ${scale}): a throwaway PostgreSQL ${pg.version().split(' ')[0]} built from the 44 real migrations, filled with synthetic rows, in ${((Date.now() - t0) / 1000).toFixed(0)} s.`)
  out(`Rows: ${counts}.`)
  out('Timings are medians of five runs on this sandbox with a warm cache and synthetic data; read them as orders of magnitude and plan shapes. Nothing here touched a real database.')

  header('F-021: counting bans of the last 24 hours (stats, admin ban-stats, /v1/stats, hourly job)')
  const countBans = `SELECT count(*) FROM bans WHERE "bannedAt" >= now() - interval '1 day'`
  row('today\'s indexes', run(countBans))
  pg.run('CREATE INDEX bans_bannedAt_idx ON bans ("bannedAt")', db); pg.run('ANALYZE bans', db)
  row('with an index on bannedAt', run(countBans))
  pg.run('DROP INDEX bans_bannedAt_idx', db)

  header('F-021: GET /v1/player/:identifier looks up an identifier by value alone')
  const byValue = `SELECT * FROM player_identifiers WHERE value = 'steam:${(12345 * 7919) % 1000003}_12345'`
  row('today\'s indexes (type, value)', run(byValue))
  const byValueTyped = `SELECT * FROM player_identifiers WHERE type = 'STEAM' AND value = 'steam:${(12345 * 7919) % 1000003}_12345'`
  row('the same lookup with the type given', run(byValueTyped))
  pg.run('CREATE INDEX player_identifiers_value_idx ON player_identifiers (value)', db); pg.run('ANALYZE player_identifiers', db)
  row('with an index on value', run(byValue))
  pg.run('DROP INDEX player_identifiers_value_idx', db)

  header('F-021: hourly retention deletes (nothing old enough to delete, so the whole cost is finding that out)')
  row('DELETE FROM server_metrics WHERE timestamp < now() - 90 days', run(`DELETE FROM server_metrics WHERE "timestamp" < now() - interval '90 days'`, { transaction: true }))
  row('DELETE FROM dev_log_batches WHERE createdAt < now() - 14 days', run(`DELETE FROM dev_log_batches WHERE "createdAt" < now() - interval '14 days'`, { transaction: true }))

  header('F-022: loading the bans of 500 players (what an include of Player.bans sends to PostgreSQL)', 'The query is `WHERE "playerId" = ANY(...)` with the bans filter of the players page (not revoked, not expired).')
  const ids = Array.from({ length: 500 }, (_, i) => `'p${i * 97}'`).join(',')
  const loadBans = `SELECT id FROM bans WHERE "playerId" IN (${ids}) AND "revokedAt" IS NULL AND ("expiresAt" IS NULL OR "expiresAt" > now())`
  row('today\'s indexes', run(loadBans))
  pg.run('CREATE INDEX bans_playerId_idx ON bans ("playerId")', db); pg.run('ANALYZE bans', db)
  row('with an index on playerId', run(loadBans))
  pg.run('DROP INDEX bans_playerId_idx', db)

  header('F-022: deleting the 500 players of one license (the cascade to bans runs once per player)', 'Rolled back after each run. Not reachable from the Panel today (nothing deletes players; the license delete refuses licenses with history).')
  row('today\'s indexes', run(`DELETE FROM players WHERE "licenseId" = 'lic7'`, { transaction: true, runs: 3 }))
  pg.run('CREATE INDEX bans_playerId_idx ON bans ("playerId")', db); pg.run('ANALYZE bans', db)
  row('with an index on bans.playerId', run(`DELETE FROM players WHERE "licenseId" = 'lic7'`, { transaction: true, runs: 3 }))
  pg.run('DROP INDEX bans_playerId_idx', db)

  header('IDEA-010: one page of a ban export, newest first with the id as tie-break (a license with 1000 bans, and one with 100 000)')
  pg.run(`SET session_replication_role = replica;
    INSERT INTO bans (id, "licenseId", "playerId", reason, "detectionType", "bannedBy", "bannedAt")
      SELECT 'big' || g, 'licBig', 'p' || (g % ${N.players}), 'x', 'NoClip', 'Wails Anticheat', now() - (random() * interval '400 days') FROM generate_series(1, ${100_000 * scale}) g;
    RESET session_replication_role; ANALYZE bans;`, db)
  const page = (lic) => `SELECT * FROM bans WHERE "licenseId" = '${lic}' ORDER BY "bannedAt" DESC, id DESC LIMIT 500`
  const nextPage = (lic) => `SELECT * FROM bans WHERE "licenseId" = '${lic}' AND ("bannedAt" < now() - interval '200 days' OR ("bannedAt" = now() - interval '200 days' AND id < 'x')) ORDER BY "bannedAt" DESC, id DESC LIMIT 500`
  row('1 000 bans, first page, today\'s indexes', run(page('lic5')))
  row('100 000 bans, first page, today\'s indexes', run(page('licBig')))
  row('100 000 bans, a later page, today\'s indexes', run(nextPage('licBig')))
  pg.run('CREATE INDEX bans_export_idx ON bans ("licenseId", "bannedAt", id)', db); pg.run('ANALYZE bans', db)
  row('1 000 bans, first page, with (licenseId, bannedAt, id)', run(page('lic5')))
  row('100 000 bans, first page, with (licenseId, bannedAt, id)', run(page('licBig')))
  row('100 000 bans, a later page, with (licenseId, bannedAt, id)', run(nextPage('licBig')))
  // the same page written as a row-value comparison, which PostgreSQL can use as one index range (Prisma cannot express it without raw SQL)
  const nextPageRow = (lic) => `SELECT * FROM bans WHERE "licenseId" = '${lic}' AND ("bannedAt", id) < (now() - interval '200 days', 'x') ORDER BY "bannedAt" DESC, id DESC LIMIT 500`
  row('100 000 bans, a later page as a row-value comparison, with (licenseId, bannedAt, id)', run(nextPageRow('licBig')))
  pg.run('DROP INDEX bans_export_idx', db)

  header('F-023: what a redundant index costs on insert', 'Bulk-inserting 50 000 rows into player_identifiers inside a rolled-back transaction, with and without an index that duplicates the unique constraint (a @unique next to an @@index of the same column; the same shape as `redemption_keys.code`).')
  const insertRows = (table, cols, select) => `INSERT INTO ${table} (${cols}) ${select}`
  pg.run('CREATE TABLE rk (id text PRIMARY KEY, code text NOT NULL UNIQUE)', db)
  const fill = insertRows('rk', 'id, code', `SELECT 'r' || g, md5(g::text) FROM generate_series(1, ${50_000 * scale}) g`)
  row('unique constraint only', run(fill, { transaction: true }))
  pg.run('CREATE INDEX rk_code_idx ON rk (code)', db)
  row('unique constraint plus the duplicate index', run(fill, { transaction: true }))
  out('')
  if (arg('write')) writeFileSync(resolve(arg('write')), `${lines.join('\n')}\n`)
} finally { pg.stop() }
