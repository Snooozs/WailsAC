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
