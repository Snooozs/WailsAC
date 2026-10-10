# Build context is Panel/ (the npm workspace root), not this directory — docker-compose.prod.yml
# sets `context: .` + `dockerfile: apps/server/Dockerfile` so this file can reach the sibling
# workspace packages it depends on.
#
# Node 24 is a hard requirement, not a style choice: apps/server's compiled dist/*.js does
# require("@wails/crypto") / require("@wails/database"), and those workspace packages have no
# build step of their own — package.json "main" points straight at "src/index.ts" (see
# packages/crypto/package.json). That only resolves at runtime because Node's native TypeScript
# support (unflagged type-stripping, including through require()) loads the .ts file directly.
# Verified locally against Node 24.18.0; an older Node base image throws "Unknown file extension
# .ts" the moment auth.ts requires @wails/crypto.
FROM node:24-alpine AS deps
WORKDIR /app
# apps/web's package.json lists playwright as a runtime dependency — `npm ci` installs it here
# too (single workspace lockfile) even though this image never touches web code. Skip its
# postinstall browser download, which otherwise adds minutes and ~1GB for nothing.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/ingress-api/package.json apps/ingress-api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/crypto/package.json packages/crypto/package.json
COPY packages/types/package.json packages/types/package.json
# --ignore-scripts: packages/database's own postinstall ("prisma generate") would otherwise run
# right here, before COPY . . has put schema.prisma in place, and fail the build. Client
# generation happens explicitly in the build stage below instead, after the real source is in.
RUN npm ci --ignore-scripts

FROM deps AS build
COPY . .
RUN npm run generate --workspace=@wails/database
RUN npm run build --workspace=@wails/database
RUN npm run build --workspace=@wails/server

# Runtime keeps the full node_modules (including devDependencies, e.g. the `prisma` CLI needed
# to run `prisma migrate deploy` from inside this same image) rather than pruning — this is a
# first production deploy with no customers yet, so a larger image that is guaranteed to work is
# the right tradeoff over a leaner one that risks missing a transitive dev-only import.
FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/apps/server/package.json ./apps/server/package.json
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/packages ./packages

EXPOSE 3001
USER node
CMD ["node", "apps/server/dist/index.js"]
