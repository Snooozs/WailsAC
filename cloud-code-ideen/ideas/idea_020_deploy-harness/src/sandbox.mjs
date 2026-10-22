// Runs a copy of dist/Panel/deploy-remote.sh inside a throwaway directory with stand-ins for `docker` and `curl`.
// Two lines of the copy are changed (the host paths); everything else is the script as committed, executed by real bash with
// real tar, gzip, cp, ln, ls and readlink. Nothing here talks to Docker, a network or any host.
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const SCRIPT_PATH = new URL('../../../../dist/Panel/deploy-remote.sh', import.meta.url).pathname

/** The two host-specific lines, and what they become in the sandbox. The test pins that nothing else differs. */
export const PATCHES = [
  ['ROOT=/srv/wails-panel', 'ROOT="${SANDBOX_ROOT:?}"'],
  ['  /root/wails-deploy/*) ;;', '  "$SANDBOX_DEPLOY"/*) ;;'],
]

export function patchedScript(text, extra = []) {
  let out = text
  for (const [find, replace] of [...PATCHES, ...extra]) {
    const count = out.split(find).length - 1
    if (count !== 1) throw new Error(`patch "${find}" occurs ${count} times`)
    out = out.replace(find, () => replace)
  }
  return out
}

const DOCKER = `#!/usr/bin/env bash
# Stand-in for docker: records the call with the state of the site at that moment and behaves as FAKE_* say.
state() {
  local status=absent
  [ -e "$SANDBOX_ROOT/maintenance/status.json" ] && status=present
  printf '%s\\t%s\\t%s\\n' "$(readlink "$SANDBOX_ROOT/current" 2>/dev/null | xargs -r basename)" "$status" "docker $*" >> "$SANDBOX_CALLS"
}
state "$@"
case "$1" in
  inspect) [ -n "\${FAKE_PREV_PANEL-x}" ] && printf '%s' "\${FAKE_PREV_PANEL-$SANDBOX_ROOT/releases/previous/Panel}"; exit 0 ;;
  exec) [ -n "\${FAKE_PGDUMP_FAIL:-}" ] && exit 1; [ -n "\${FAKE_PGDUMP_EMPTY:-}" ] && exit 0; printf -- '-- dump of %s\\n' "$*"; exit 0 ;;
esac
# docker compose [--env-file F] [-f F] <subcommand> ...
sub=""
prev=""
for arg in "$@"; do
  case "$prev" in
    --env-file|-f) if [ ! -f "$arg" ]; then echo "docker: open $arg: no such file or directory (cwd $PWD)" >&2; exit 1; fi ;;
  esac
  case "$arg" in build|run|up|ps|config|down|stop|restart) [ -z "$sub" ] && sub=$arg ;; esac
  prev=$arg
done
if [ -n "\${FAKE_FAIL_ON:-}" ]; then
  case " $* " in *" $FAKE_FAIL_ON "*) echo "fake docker: failing on $FAKE_FAIL_ON" >&2; exit 1 ;; esac
fi
if [ "$sub" = run ] && [ -n "\${FAKE_RUN_READS_STDIN:-}" ]; then cat > /dev/null; fi
if [ -n "\${FAKE_HOLD_ON:-}" ]; then case " $* " in *" $FAKE_HOLD_ON "*) : > "$SANDBOX_HELD"; /bin/sleep "\${FAKE_HOLD_SECS:-30}" ;; esac; fi
exit 0
`

const CURL = `#!/usr/bin/env bash
url=""
for arg in "$@"; do case "$arg" in http*) url=$arg ;; esac; done
printf '%s\\t%s\\t%s\\n' "$(readlink "$SANDBOX_ROOT/current" 2>/dev/null | xargs -r basename)" "$([ -e "$SANDBOX_ROOT/maintenance/status.json" ] && echo present || echo absent)" "curl $url" >> "$SANDBOX_CALLS"
case " \${FAKE_HOLD_URL:-} " in *" $url "*) : > "$SANDBOX_HELD"; /bin/sleep "\${FAKE_HOLD_SECS:-30}" ;; esac
case " \${FAKE_CURL_FAIL:-} " in *" $url "*) exit 22 ;; esac
# a server that answers 500: only a curl asked to fail on HTTP errors (-f, also in -fsS) reports it
case " \${FAKE_HTTP_500:-} " in *" $url "*) for arg in "$@"; do case "$arg" in -*f*) exit 22 ;; esac; done ;; esac
exit 0
`

const SLEEP = `#!/usr/bin/env bash
# the script's waits are not what is under test; each one is recorded so that a missing wait can be seen
printf '%s\\t%s\\t%s\\n' "$(readlink "$SANDBOX_ROOT/current" 2>/dev/null | xargs -r basename)" "$([ -e "$SANDBOX_ROOT/maintenance/status.json" ] && echo present || echo absent)" "sleep $*" >> "$SANDBOX_CALLS"
exit 0
`

export const COMPOSE = `name: fixture
services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
  migrate:
    image: x
    environment:
      DATABASE_URL: \${DATABASE_URL}
  ingress-api:
    image: x
    environment:
      DATABASE_URL: \${DATABASE_URL}
      CONTROL: \${CONTROL_KEY:?set it}
      OPTIONAL: \${OPTIONAL_VALUE:-x}
  server:
    image: x
  web:
    image: x
  coturn:
    image: x
  evidence-permissions:
    image: x
`

export const ENV_PRODUCTION = 'POSTGRES_PASSWORD=made-up\nDATABASE_URL=made-up\nCONTROL_KEY=made-up\n'

/**
 * Builds the directory a deploy runs in: a previous release that is "current", a shared data directory, a few old backups, and a
 * tarball that holds the new release. Returns the paths and a `run` that executes the script the way deploy.bat does.
 */
export function createSandbox(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-harness-'))
  const root = join(dir, 'srv')
  const upload = join(dir, 'upload')
  const bin = join(dir, 'bin')
  const calls = join(dir, 'calls.log')
  const previous = join(root, 'releases', 'previous')
  for (const d of [join(root, 'shared', '.docker-data'), join(previous, 'Panel', 'apps', 'web', 'public', 'map-tiles', 'atlas'), upload, bin]) mkdirSync(d, { recursive: true })
  writeFileSync(join(previous, 'Panel', '.env.production'), options.previousEnv ?? ENV_PRODUCTION, { mode: 0o600 })
  writeFileSync(join(previous, 'Panel', 'apps', 'web', 'public', 'map-tiles', 'atlas', '0.png'), 'tile')
  writeFileSync(join(previous, 'Panel', 'docker-compose.prod.yml'), COMPOSE)
  if (options.currentLink !== false) symlinkSync(join(root, 'releases', 'previous'), join(root, 'current'))
  for (const [name, content] of [['docker', DOCKER], ['curl', CURL], ['sleep', SLEEP]]) { writeFileSync(join(bin, name), content); chmodSync(join(bin, name), 0o755) }
  writeFileSync(calls, '')

  const release = options.release ?? 'abc123-deploy-20261022-100000'
  const staging = join(dir, 'staging')
  mkdirSync(join(staging, 'Panel', 'maintenance'), { recursive: true })
  writeFileSync(join(staging, 'Panel', options.composeName ?? 'docker-compose.prod.yml'), options.compose ?? COMPOSE)
  if (options.maintenancePage !== false) writeFileSync(join(staging, 'Panel', 'maintenance', 'index.html'), '<html>maintenance</html>')
  options.stage?.(staging)
  const tarball = join(upload, `wails-panel-${release}.tar`)

  return {
    dir, root, upload, bin, calls, previous, release, tarball,
    /** Old per-deploy dumps (and any other file) with a modification time `daysAgo` days back. */
    backup(name, daysAgo, content = 'dump') {
      mkdirSync(join(root, 'backups'), { recursive: true })
      const file = join(root, 'backups', name)
      writeFileSync(file, content)
      const when = new Date(Date.now() - daysAgo * 86400_000)
      utimesSync(file, when, when)
      return file
    },
    log: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => { const [current, status, call] = l.split('\t'); return { current, status, call } }),
    /** Executes the script. `script` is the text to run (default: the committed script with the two path patches). */
    async run({ script, services, envSource, env = {}, signal, signalWhen, input } = {}) {
      const text = script ?? patchedScript(readFileSync(process.env.DEPLOY_SCRIPT || SCRIPT_PATH, 'utf8'))
      const scriptFile = join(dir, 'deploy-remote.sh')
      writeFileSync(scriptFile, text)
      await tar(tarball, staging)
      const environment = {
        PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`, HOME: dir, LANG: 'C',
        SANDBOX_ROOT: root, SANDBOX_DEPLOY: upload, SANDBOX_CALLS: calls, SANDBOX_HELD: join(dir, 'held'),
        RELEASE: release, TARBALL: tarball, ...(services !== undefined ? { SERVICES: services } : {}), ...(envSource ? { ENV_SOURCE: envSource } : {}),
        ...env,
      }
      return await new Promise((resolve) => {
        // the same shape as deploy.bat: the script arrives on stdin of `bash -s`, after `tr -d "\\r"`
        const child = spawn('bash', ['-c', 'tr -d "\\r" | bash -s'], { env: environment, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (d) => { stdout += d })
        child.stderr.on('data', (d) => { stderr += d })
        child.on('close', (code, sig) => resolve({ code, signal: sig, stdout, stderr }))
        child.stdin.on('error', () => undefined)
        child.stdin.end(input ?? text)
        if (signal) {
          const held = join(dir, 'held')
          const started = Date.now()
          const timer = setInterval(() => {
            if ((signalWhen === 'held' && existsSync(held)) || Date.now() - started > 8000) {
              clearInterval(timer)
              try { process.kill(-child.pid, signal) } catch { /* already gone */ }
            }
          }, 20)
        }
      })
    },
    cleanup() { rmSync(dir, { recursive: true, force: true }) },
  }
}


function tar(file, from) {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-cf', file, '-C', from, 'Panel'])
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar failed ${code}`))))
  })
}

