// A throwaway redis-server: no TCP listener (a unix socket in a private directory under /dev/shm), nothing persisted,
// removed when the process ends. It never connects to any other Redis and holds no real data.
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Resp } from './resp.mjs'

export const redisAvailable = () => spawnSync('redis-server', ['--version'], { encoding: 'utf8' }).status === 0

export async function startTempRedis({ extraArgs = [], dir: givenDir, keepDir = false, password, inheritDefaults = false } = {}) {
  if (!redisAvailable()) throw new Error('no local redis-server found')
  const dir = givenDir ?? mkdtempSync('/dev/shm/wails-redis-')
  const socketPath = join(dir, 'redis.sock')
  rmSync(socketPath, { force: true })
  const child = spawn('redis-server', [
    '--port', '0', '--unixsocket', socketPath, '--unixsocketperm', '700',
    ...(inheritDefaults ? [] : ['--save', '', '--appendonly', 'no']),
    '--dir', dir, '--daemonize', 'no', '--loglevel', 'warning', ...extraArgs,
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  let exited = null
  child.stderr.on('data', (c) => { stderr += c })
  child.on('exit', (code, signal) => { exited = `exit ${code ?? signal}` })
  for (let i = 0; i < 100 && !existsSync(socketPath) && !exited; i += 1) await new Promise((r) => setTimeout(r, 50))
  if (!existsSync(socketPath) || exited) { child.kill('SIGKILL'); throw new Error(`redis-server did not start (${exited ?? 'no socket'}): ${stderr}`) }
  const clients = []
  const open = async () => {
    // The socket file appears at bind(), a moment before listen(); under load a connect in between is refused.
    let c
    for (let attempt = 0; ; attempt += 1) {
      try { c = await new Resp(socketPath).open(); break } catch (error) {
        if (exited) throw new Error(`redis-server stopped (${exited}): ${stderr}`)
        if (attempt >= 100 || !['ECONNREFUSED', 'ENOENT'].includes(error.code)) throw error
        await new Promise((r) => setTimeout(r, 50))
      }
    }
    if (password) await c.call('AUTH', password)
    clients.push(c)
    return c
  }
  const version = (await (await open()).call('INFO', 'server')).match(/redis_version:(\S+)/)?.[1]
  const stop = () => {
    for (const c of clients) c.close()
    child.kill('SIGKILL')
    if (!keepDir) rmSync(dir, { recursive: true, force: true })
  }
  process.once('exit', stop)
  return { open, stop, socketPath, version }
}

// A cluster-enabled node also listens on a cluster-bus TCP port, which is the client port plus 10000 (here 10000 for `--port 0`): two
// such nodes started at once, as parallel test files do, collide and one of them dies. Give each its own free loopback port.
export async function startTempCluster() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const port = await new Promise((resolve, reject) => {
      const probe = createServer()
      probe.once('error', reject)
      probe.listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)) })
    })
    try {
      return await startTempRedis({ extraArgs: ['--cluster-enabled', 'yes', '--cluster-config-file', 'nodes.conf', '--cluster-port', String(port), '--bind', '127.0.0.1'] })
    } catch (error) { if (attempt === 4) throw error }
  }
}
