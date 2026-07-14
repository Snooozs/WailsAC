# Wails Panel

Monorepo für das Wails-Anticheat-Dashboard und dessen Backend.

```
apps/
├── web/            – Next.js Kunden-/Admin-Dashboard
├── server/          – Express + better-auth REST-API fürs Dashboard
└── ingress-api/     – API, mit der der FiveM-Client (Wails/) spricht
packages/
├── database/         – Prisma-Schema + Client
├── types/             – geteilte TypeScript-Types
└── crypto/            – HMAC-Signierung, Secret-Hashing für die Ingress-Auth
```

## Setup

```bash
docker compose up -d       # Postgres + Redis
npm install
npm run db:migrate
npm run db:seed
npm run dev                 # startet web + server + ingress-api parallel (Turborepo)
```

Details zur Architektur stehen in der Root-`CLAUDE.md` des Repos.
