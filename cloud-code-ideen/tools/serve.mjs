// Minimal static file server for the HTML prototypes (ES modules do not load from file://).
// Usage: node tools/serve.mjs [rootDir=cloud-code-ideen] [port=4173]
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, resolve, sep } from 'node:path'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.cfg': 'text/plain; charset=utf-8',
}

export function startServer(root, port = 0) {
  const base = resolve(root)
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      let path = normalize(decodeURIComponent(url.pathname))
      let file = join(base, path)
      if (file !== base && !file.startsWith(base + sep)) {
        res.writeHead(403).end('forbidden')
        return
      }
      if ((await stat(file).catch(() => null))?.isDirectory()) file = join(file, 'index.html')
      const body = await readFile(file)
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
      res.end(body)
    } catch {
      res.writeHead(404).end('not found')
    }
  })
  return new Promise((resolveServer) => {
    server.listen(port, '127.0.0.1', () => resolveServer({ server, port: server.address().port, close: () => new Promise((r) => server.close(r)) }))
  })
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
  const { port } = await startServer(root, Number(process.argv[3] ?? 4173))
  console.log(`serving ${resolve(root)} on http://127.0.0.1:${port}`)
}
