// A throwaway redis-server: no TCP listener (a unix socket in a private directory under /dev/shm), nothing persisted,
// removed when the process ends. It never connects to any other Redis and holds no real data.
import { spawn, spawnSync } from 'node:child_process'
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
  child.stderr.on('data', (c) => { stderr += c })
  for (let i = 0; i < 100 && !existsSync(socketPath); i += 1) await new Promise((r) => setTimeout(r, 50))
  if (!existsSync(socketPath)) { child.kill('SIGKILL'); throw new Error(`redis-server did not start: ${stderr}`) }
  const clients = []
  const open = async () => {
    const c = await new Resp(socketPath).open()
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
