# Wails Panel

Monorepo for the Wails anti-cheat dashboard and backend.

```
apps/
├── web/            – Next.js customer and admin dashboard
├── server/         – Express + better-auth REST API for the dashboard
└── ingress-api/    – API used by the FiveM client in Wails/
packages/
├── database/       – Prisma schema and client
├── types/          – shared TypeScript types
└── crypto/         – HMAC signing and secret hashing for ingress authentication
```

## Setup

```bash
docker compose up -d       # Postgres + Redis
npm install
npm run db:migrate
npm run db:seed
npm run dev                 # starts web, server, and ingress-api in parallel through Turborepo
```

See the root `CLAUDE.md` file for architecture details.

## Ban evidence (video and screenshot)

The FiveM client maintains a local 30-second ring buffer at 360p and 15 FPS. Only when the server
issues a ban does the client upload the clip and a screenshot. Both become available through the
existing **Evidence** link in the ban details. In production, both services must use the same strong
secret. Evidence delivery intentionally refuses to start in production without it.

```bash
# apps/ingress-api/.env and apps/server/.env
EVIDENCE_INTERNAL_TOKEN=<same-long-random-secret-in-both-services>

# optional: file storage path on the ingress host
EVIDENCE_STORAGE_DIR=/var/lib/wails/evidence

# optional: publicly accessible panel API URL stored in ban records
PANEL_API_URL=https://panel.example.com
```

### Offloading clips to Google Drive

By default (`EVIDENCE_BACKEND=local`) clips stay on the ingress host for as long as their ban
exists. With `EVIDENCE_BACKEND=drive` they are handed to Google Drive in the background instead and
the local copy is deleted once the upload is acknowledged.

Nothing about the outside contract changes: `Ban.evidenceUrl` remains a Panel URL served through
the authenticated proxy, so no browser, Discord embed or log line ever sees a storage location.
Uploading happens strictly after the capture is durable on local disk, so a Drive outage delays
neither a ban nor a kick - captures simply queue up on disk (bounded by
`EVIDENCE_PENDING_MAX_BYTES`) until Drive accepts them again.

```bash
# apps/ingress-api/.env
EVIDENCE_BACKEND=drive
GOOGLE_DRIVE_CLIENT_ID=<oauth-client-id>
GOOGLE_DRIVE_CLIENT_SECRET=<oauth-client-secret>
GOOGLE_DRIVE_REFRESH_TOKEN=<from npm run drive:oauth>

# optional
GOOGLE_DRIVE_ROOT_FOLDER=WailsAC-Evidence   # folder created at the account root
EVIDENCE_PENDING_MAX_BYTES=2147483648       # local backlog cap during a Drive outage
```

The credentials belong to a **real** Google account, not a service account: service accounts have
had a 0 GB Drive quota since June 2023 and cannot own files outside a Workspace shared drive. The
requested scope is `drive.file`, which limits this process to files it created itself - the rest of
the account stays unreachable even from a compromised host.

```bash
npm run drive:oauth   --workspace=@wails/ingress-api -- <clientId> <clientSecret>
npm run drive:check   --workspace=@wails/ingress-api   # verifies put/get/list/delete
npm run drive:migrate --workspace=@wails/ingress-api   # moves pre-existing clips off the host
```
