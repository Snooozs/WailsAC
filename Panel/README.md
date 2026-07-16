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

## Ban-Evidence (Video + Screenshot)

Der FiveM-Client hält einen lokalen 30-Sekunden-Ringpuffer mit 360p/15 FPS. Erst bei einem
serverseitig ausgelösten Ban wird der Clip mitsamt Screenshot hochgeladen und über den vorhandenen
„Beweis“-Link im Ban-Detail angezeigt. Für Produktion müssen beide Dienste dasselbe starke Secret
haben; ohne dieses Secret startet die Evidence-Auslieferung im Produktionsmodus absichtlich nicht.

```bash
# apps/ingress-api/.env und apps/server/.env
EVIDENCE_INTERNAL_TOKEN=<gleiches-langes-zufallssecret-in-beiden-diensten>

# optional: Pfad für die Dateien auf dem Ingress-Host
EVIDENCE_STORAGE_DIR=/var/lib/wails/evidence

# optional: öffentlich erreichbare URL der Panel-API, die in Ban-Einträgen gespeichert wird
PANEL_API_URL=https://panel.example.com
```
