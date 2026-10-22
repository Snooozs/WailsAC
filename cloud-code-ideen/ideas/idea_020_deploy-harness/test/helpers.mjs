import { createSandbox } from '../src/sandbox.mjs'

const PREFIX = 'docker compose --env-file .env.production -f docker-compose.prod.yml '

/** Runs a deploy in a fresh sandbox and hands the result, the sandbox and a few readers of its call log to `body`. */
export async function deploy(options, body) {
  const sb = createSandbox(options?.sandbox)
  try {
    options?.setup?.(sb)
    const result = await sb.run(options)
    const log = sb.log()
    const compose = log.filter((l) => l.call.startsWith(PREFIX)).map((l) => ({ ...l, sub: l.call.slice(PREFIX.length) }))
    const subs = compose.map((l) => l.sub)
    return await body({ sb, result, log, compose, subs, at: (sub) => compose.findIndex((l) => l.sub === sub), has: (sub) => subs.includes(sub), curls: log.filter((l) => l.call.startsWith('curl ')) })
  } finally { sb.cleanup() }
}

export const FULL = ['build migrate', 'run --rm --no-deps migrate', 'build ingress-api server web', 'run --rm --no-deps evidence-permissions', 'up -d --no-deps --force-recreate ingress-api server web', 'up -d --no-deps --force-recreate coturn']
export const APP_UP = 'up -d --no-deps --force-recreate ingress-api server web'
