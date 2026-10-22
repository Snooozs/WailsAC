// A throwaway PostgreSQL cluster for tests: initdb in a private directory, no TCP listener, a unix socket inside that
// directory, trust auth, removed when the process ends. It never connects to any other database and holds no real data.
// Uses the postgresql-16 server package of this machine (the major version production runs). PostgreSQL refuses to run
// as root, so the cluster belongs to the OS user `postgres`; its directory therefore lives under /dev/shm (a world-
// traversable tmpfs) instead of the session scratchpad, which only root can enter.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const BIN_DIR = (() => {
  try { const v = readdirSync('/usr/lib/postgresql').sort().pop(); return v ? `/usr/lib/postgresql/${v}/bin` : null } catch { return null }
})()

export function postgresAvailable() {
  return Boolean(BIN_DIR && existsSync(join(BIN_DIR, 'initdb')) && existsSync(join(BIN_DIR, 'postgres')) && existsSync('/usr/sbin/runuser'))
}

const asPostgres = (bin, args, options = {}) => {
  const root = process.getuid?.() === 0
  const command = root ? '/usr/sbin/runuser' : join(BIN_DIR, bin)
  const full = root ? ['-u', 'postgres', '--', join(BIN_DIR, bin), ...args] : args
  return spawnSync(command, full, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options })
}

export async function startTempPostgres({ settings = {} } = {}) {
  if (!postgresAvailable()) throw new Error('no local PostgreSQL server found')
  const dir = mkdtempSync('/dev/shm/wails-pg-')
  execFileSync('chown', ['postgres:postgres', dir])
  chmodSync(dir, 0o700)
  const data = join(dir, 'data')
  const port = String(20000 + Math.floor(Math.random() * 20000))
  const init = asPostgres('initdb', ['-D', data, '-A', 'trust', '-U', 'postgres', '--no-sync', '-E', 'UTF8', '--locale=C.UTF-8'])
  if (init.status !== 0) { rmSync(dir, { recursive: true, force: true }); throw new Error(`initdb failed: ${init.stderr}`) }
  const options = ['-c', "listen_addresses=''", '-c', `unix_socket_directories=${dir}`, '-c', `port=${port}`, '-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off', '-c', 'max_connections=30', '-c', 'shared_buffers=256MB',
    ...Object.entries(settings).flatMap(([k, v]) => ['-c', `${k}=${v}`])]
  const start = asPostgres('pg_ctl', ['-D', data, '-l', join(dir, 'log'), '-w', '-o', options.join(' '), 'start'])
  if (start.status !== 0) { const log = existsSync(join(dir, 'log')) ? spawnSync('tail', ['-20', join(dir, 'log')], { encoding: 'utf8' }).stdout : ''; rmSync(dir, { recursive: true, force: true }); throw new Error(`pg_ctl start failed: ${start.stderr}\n${log}`) }
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    try { asPostgres('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']) } catch { /* already gone */ }
    rmSync(dir, { recursive: true, force: true })
  }
  process.on('exit', stop)

  const psqlArgs = (db) => ['-X', '-h', dir, '-p', port, '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1']
  const run = (sql, { db = 'postgres', tuples = true, quiet = false, single = false } = {}) => {
    const r = asPostgres('psql', [...psqlArgs(db), ...(quiet ? ['-q'] : []), ...(single ? ['-1'] : []), ...(tuples ? ['-At'] : []), '-f', '-'], { input: sql })
    if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr.trim()}\n--- sql ---\n${sql.slice(0, 600)}`)
    return r.stdout
  }
  const tryRun = (sql, { db = 'postgres', single = false } = {}) => {
    const r = asPostgres('psql', [...psqlArgs(db), ...(single ? ['-1'] : []), '-At', '-f', '-'], { input: sql })
    return { ok: r.status === 0, stdout: r.stdout, stderr: r.stderr.trim() }
  }
  /** Sends the whole string as ONE simple query (`psql -c`): the server splits it and runs it as an implicit transaction. */
  const simple = (sql, { db = 'postgres' } = {}) => {
    const r = asPostgres('psql', [...psqlArgs(db), '-At', '-c', sql])
    return { ok: r.status === 0, stdout: r.stdout, stderr: r.stderr.trim() }
  }
  /** Runs statements and returns the output of each `SELECT`/`EXPLAIN` separated by a marker line. */
  const batch = (statements, { db = 'postgres' } = {}) => {
    const marker = '--@@--'
    const out = run(statements.map((s) => `${s.replace(/;\s*$/, '')};\nSELECT '${marker}';`).join('\n'), { db })
    return out.split(`${marker}\n`).slice(0, statements.length).map((s) => s.replace(/\n$/, ''))
  }
  const createDb = (name) => { run(`CREATE DATABASE "${name}"`); return name }
  return { dir, port, run, tryRun, simple, batch, createDb, stop, version: () => run('SHOW server_version').trim() }
}
