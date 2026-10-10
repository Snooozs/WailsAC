# Build context is Panel/ (the npm workspace root) — see apps/server/Dockerfile for why (same
# pattern, same Node-24-for-native-.ts-require requirement, same untrimmed runtime node_modules
# tradeoff).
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
RUN npm run build --workspace=@wails/ingress-api

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
# Evidence finalize derives the ban-detail screenshot from the clip's own first frame (see
# handlers.ts's extractFirstFrameScreenshot) instead of the client uploading a separate one -
# needs a real decoder/encoder, which Node has no built-in equivalent for.
RUN apk add --no-cache ffmpeg
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/apps/ingress-api/package.json ./apps/ingress-api/package.json
COPY --from=build /app/apps/ingress-api/dist ./apps/ingress-api/dist
COPY --from=build /app/packages ./packages

# Evidence captures are written here at runtime. A named volume takes its owner from the image
# only when it is first created, so the deploy also corrects the existing volume (see the
# evidence-permissions service in docker-compose.prod.yml).
RUN mkdir -p /var/lib/wails/evidence && chown node:node /var/lib/wails/evidence

EXPOSE 3002
USER node
CMD ["node", "apps/ingress-api/dist/index.js"]
