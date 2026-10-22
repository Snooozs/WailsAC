// A throwaway host for running one of Panel/scripts/*.sh: a directory, a `bin/` with stand-ins first in the PATH, a JSON fixture
// that tells the docker stand-in what is running, and a call log. Nothing in here reaches Docker, a network or another directory.
import { spawn } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export const SCRIPTS = new URL('../../../../Panel/scripts/', import.meta.url).pathname
export const scriptText = (name) => readFileSync(join(process.env.OPS_SCRIPT_DIR || SCRIPTS, name), 'utf8')

export function createHost(fixture = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ops-scripts-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  for (const tool of ['docker', 'curl']) {
    copyFileSync(new URL(`./${tool}-standin.mjs`, import.meta.url).pathname, join(bin, tool))
    chmodSync(join(bin, tool), 0o755)
  }
  const calls = join(dir, 'calls.log')
  const fixturePath = join(dir, 'fixture.json')
  writeFileSync(calls, '')
  writeFileSync(fixturePath, JSON.stringify(fixture))
  const host = {
    dir, bin, calls, fixturePath,
    fixture: () => JSON.parse(readFileSync(fixturePath, 'utf8')),
    setFixture: (value) => writeFileSync(fixturePath, JSON.stringify(value)),
    calls_: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    /** A directory `daysAgo` days old (by modification time), made under `parent`. */
    release(parent, name, daysAgo) {
      const path = join(parent, name)
      mkdirSync(join(path, 'Panel'), { recursive: true })
      writeFileSync(join(path, 'Panel', 'marker'), name)
      const when = new Date(Date.now() - daysAgo * 86400_000)
      utimesSync(path, when, when)
      return path
    },
    link: (target, path) => symlinkSync(target, path),
    exists: (path) => existsSync(path),
    stand(name, body) { writeFileSync(join(bin, name), body); chmodSync(join(bin, name), 0o755) },
    /** Runs a script text (written to a file in the host) with the stand-ins first in the PATH. */
    run(text, { args = [], env = {}, name = 'script.sh' } = {}) {
      const file = join(dir, name)
      writeFileSync(file, text)
      return new Promise((resolve) => {
        const child = spawn('bash', [file, ...args], { env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`, HOME: dir, LANG: 'C', OPS_FIXTURE: fixturePath, OPS_CALLS: calls, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (d) => { stdout += d })
        child.stderr.on('data', (d) => { stderr += d })
        child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
      })
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
  return host
}
