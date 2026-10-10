# Build context is Panel/ (the npm workspace root) — see apps/server/Dockerfile for the shared
# pattern rationale.
#
# No `output: "standalone"` in next.config.ts (see that file) — the runtime image therefore needs
# the full node_modules, not just a traced subset. Combined with apps/web/public/map-tiles/
# (~318MB, intentionally vendored map assets, see CLAUDE.md) this is a genuinely large image;
# that's accepted as-is rather than restructuring the build for this first deploy.
FROM node:24-alpine AS deps
WORKDIR /app
# playwright is only used for local test tooling, never at runtime here (`next start` doesn't
# touch it) — skip its postinstall browser download to save minutes and ~1GB in the image.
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
# NEXT_PUBLIC_* is baked into the client bundle at build time — must be set here, setting it only
# on the running container does nothing (see docker-compose.prod.yml build.args for the value).
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
COPY . .
RUN npm run generate --workspace=@wails/database
RUN npm run build --workspace=@wails/database
RUN npm run build --workspace=@wails/web

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
# The proxy builds the CSP connect-src from this value at request time, so the running container
# needs it too. Without it the policy falls back to localhost and blocks the live API and socket.
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/apps/web/package.json ./apps/web/package.json
# .next is written at runtime (image and fetch caches), so the node user must own it.
COPY --from=build --chown=node:node /app/apps/web/.next ./apps/web/.next
COPY --from=build /app/apps/web/public ./apps/web/public
COPY --from=build /app/apps/web/next.config.ts ./apps/web/next.config.ts
COPY --from=build /app/packages ./packages

WORKDIR /app/apps/web
EXPOSE 3000
USER node
CMD ["npx", "next", "start"]
