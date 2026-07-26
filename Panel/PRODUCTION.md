# Production operations

The production stack runs from `/srv/wails-panel/current/Panel` and uses
`docker-compose.prod.yml` together with the protected `.env.production` file.
Apache terminates TLS and proxies the three public hosts to loopback-only ports.

## Public endpoints

- Web: `https://wailsac.eu/`
- Dashboard API: `https://api.wailsac.eu/healthz`
- FiveM ingress: `https://ingress.wailsac.eu/healthz`
- TURN/STUN: UDP and TCP `3478`; UDP relay ports `49160-49200`

## Routine checks

Run these commands from `/srv/wails-panel/current/Panel`:

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml ps
docker compose --env-file .env.production -f docker-compose.prod.yml logs --since=15m
```

All application ports (`3000`, `3001`, and `3002`) must remain bound to
`127.0.0.1`. Postgres and Redis must not publish host ports.

## Restart

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml up -d
```

The services use `restart: unless-stopped`, so they return automatically after
a host or Docker restart.

## Discord log webhooks

Global destinations are configured only in `.env.production`; the complete variable list is in
`.env.production.example`. They are split into tickets, panel chat, player connections, bans,
unbans, public bans, anti-crack, server health/logs, and panel admin actions. Restart the `server`
service after changing a global destination.

Per-license destinations are managed from the server configuration page. They retain the existing
separate connection, ban, unban, entity, explosion, weapon, and community-log settings and add a
dedicated anti-crack webhook. `EnableDiscordLogs` remains the master switch for all per-license
delivery. Only full HTTPS Discord webhook URLs are accepted. Webhook tokens must never be copied to
logs, tickets, source control, or screenshots.

## Update checklist

1. Create a MariaDB/Postgres backup and preserve `.env.production` separately.
2. Stage the new release in a new directory below `/srv/wails-panel/releases`.
3. Apply Prisma migrations before replacing application containers.
4. Build and start the new stack with the production Compose file.
5. Verify all three HTTPS health endpoints and an authenticated TURN allocation.
6. Point `/srv/wails-panel/current` at the verified release.
7. Keep the previous release and database backup until the new release has been stable.

Never commit or print `.env.production`; it contains production credentials and
signing material.
