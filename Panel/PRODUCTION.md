# Production operations

The production stack runs from `/srv/wails-panel/current/Panel` and uses
`docker-compose.prod.yml` together with the protected `.env.production` file.
Apache terminates TLS and proxies the three public hosts to loopback-only ports.

Every release must contain `Panel/.docker-data` as a symlink to
`/srv/wails-panel/shared/.docker-data`. The production Compose file uses paths relative to the
release directory; allowing Compose to create a real `.docker-data` directory there would pin
Postgres or Redis to a disposable release and can silently split the two services across
different releases during a partial rollout. Before any Compose command in a staged release,
verify both that the path is a symlink and that `readlink -f Panel/.docker-data` resolves to the
shared directory.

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
2. Stage the new release in a new directory below `/srv/wails-panel/releases`, copy the protected
   `.env.production`, and create `Panel/.docker-data` as a symlink to
   `/srv/wails-panel/shared/.docker-data`. Stop if that shared directory is missing; never let
   Compose create a fresh per-release data directory.
3. Apply Prisma migrations before replacing application containers - and rebuild the `migrate`
   image first. It is a separate image, so a partial deploy leaves it on an older layer where
   `prisma migrate deploy` reports "No pending migrations" from a stale migrations directory and
   the new containers then crash on columns that were never created.
4. Build and start the new stack with the production Compose file.
5. Verify all three HTTPS health endpoints and an authenticated TURN allocation.
6. Point `/srv/wails-panel/current` at the verified release.
7. Keep the previous release and database backup until the new release has been stable.

## Release retention

A deploy leaves a full copy of `Panel/` (~324 MB) in `/srv/wails-panel/releases`, while persistent
Postgres and Redis data stays outside those releases under `/srv/wails-panel/shared/.docker-data`.
Nothing originally removed old release copies: 49 directories had grown to 16 GB of a 79 GB disk
by 2026-08-26.

`scripts/prune-releases.sh` keeps the active release plus the two most recent previous ones and
deletes the rest. It is installed at `/usr/local/sbin/wails-prune-releases.sh` and runs daily via
`wails-prune-releases.timer`; `--dry-run` prints the plan without deleting. The active release and
any directory a running container was started from are never removed, because Compose re-reads its
configuration from that path on every later command.

```bash
systemctl list-timers wails-prune-releases.timer
/usr/local/sbin/wails-prune-releases.sh --dry-run
```

Docker's build cache is the other half of the problem and is not covered by the timer - it reached
28 GB on the same host. Reclaim it manually after a few deploys; it only costs build time:

```bash
docker builder prune -f
```

Never commit or print `.env.production`; it contains production credentials and
signing material.
