// A small repository in which the compose file, the example and the code agree. Tests change one thing and look at what the
// rules say; the unchanged fixture must produce no finding at all, so every finding in a test is caused by its change.
import { PATHS, memoryRepo, readInput } from './load.mjs'

export const COMPOSE = `name: fixture
services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
  server:
    build:
      context: .
    environment:
      DATABASE_URL: \${DATABASE_URL}
      SECRET_KEY: \${SECRET_KEY}
      PORT: "3000"
  ingress-api:
    build:
      context: .
    environment:
      DATABASE_URL: \${DATABASE_URL}
      REDIS_URL: redis://redis:6379
  web:
    build:
      context: .
      args:
        NEXT_PUBLIC_API_URL: \${API_URL}
`

export const EXAMPLE = `POSTGRES_PASSWORD=
DATABASE_URL=
SECRET_KEY=
API_URL=
`

export const BOT_EXAMPLE = `DISCORD_TOKEN=
# TICKET_LIMIT=2
`

export const FILES = {
  'Panel/apps/server/src/index.ts': 'const db = process.env.DATABASE_URL\nconst key = process.env.SECRET_KEY\nconst port = process.env.PORT ?? "3000"\n',
  'Panel/apps/ingress-api/src/index.ts': 'const db = process.env.DATABASE_URL\nconst redis = process.env.REDIS_URL\n',
  'Panel/apps/web/app/page.tsx': 'export const api = process.env.NEXT_PUBLIC_API_URL\n',
  'Panel/packages/database/src/index.ts': 'export const x = 1\n',
  'Panel/packages/database/prisma/schema.prisma': 'datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n',
  'discord-bot/src/config.js': 'function loadConfig(env = process.env) {\n  return { token: env.DISCORD_TOKEN, limit: env.TICKET_LIMIT ?? "2" }\n}\n',
  'dist/Panel/deploy-remote.sh': 'echo deploying\n',
  'Panel/apps/server/Dockerfile': 'FROM node:22\nENV NODE_ENV=production\n',
  'Panel/apps/ingress-api/Dockerfile': 'FROM node:22\nENV NODE_ENV=production\n',
  'Panel/apps/web/Dockerfile': 'FROM node:22\nARG NEXT_PUBLIC_API_URL\nENV NODE_ENV=production\n',
  [PATHS.compose]: COMPOSE,
  [PATHS.example]: EXAMPLE,
  'discord-bot/.env.example': BOT_EXAMPLE,
}

/** The repository with some files replaced (a value of null removes the file) and the contract input built from it. */
export function scenario(changes = {}) {
  const files = { ...FILES }
  for (const [path, text] of Object.entries(changes)) { if (text === null) delete files[path]; else files[path] = text }
  const repo = memoryRepo(files)
  return { ...readInput(repo).input, files }
}

/** Replace the one occurrence of `find` in a file of the base fixture. */
export function edit(path, find, replace) {
  const text = FILES[path]
  if (text.split(find).length !== 2) throw new Error(`fixture edit: "${find}" must occur once in ${path}`)
  return { [path]: text.replace(find, replace) }
}
