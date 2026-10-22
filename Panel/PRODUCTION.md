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
- TURN/STUN: UDP and TCP `3478`; UDP relay ports `49160-49359` (each Multistream connection holds
  at least one relay port on each side; a firewall in front of the host must allow the whole range)

## Routine checks

TURN reachability, from the network you want to test (not from the server itself):

```bash
node scripts/probe-turn.mjs <TURN_HOST>
```

All four lines must say `PASS`. `FAIL` on the UDP lines with `PASS` on TCP means UDP does not reach the
server (provider firewall, host firewall or the Docker publish), and Multistream cannot connect.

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

Docker's build cache and old `wails-panel-*` image tags (`before-<sha>`, `rollback-<sha>`,
`deploy-<sha>`, ... - every build the deploy flow leaves around for manual rollback) were the other
half of the problem: 27 GB of orphaned build cache plus dozens of image tags going back six weeks
had pushed the same 79 GB disk to 85% by 2026-09-22, even after release-directory pruning was
already running daily. `scripts/prune-docker-images.sh` clears the build cache and dangling images
outright (never backs a running container, only costs a future build recomputing layers) and keeps
`:latest` plus the two newest other tags per `wails-panel-*` repository, same retention shape as
`prune-releases.sh`. Installed at `/usr/local/sbin/wails-prune-docker-images.sh`, runs daily via
`wails-prune-docker-images.timer` (offset to 03:30 so it doesn't land on the same second as the
release-prune's midnight run); `--dry-run` prints the plan without deleting.

```bash
systemctl list-timers wails-prune-docker-images.timer
/usr/local/sbin/wails-prune-docker-images.sh --dry-run
```

Note: this host's Docker uses the containerd image store, so image/build-cache data lives under
`/var/lib/containerd`, not the classic `/var/lib/docker/overlay2` - `du` on `/var/lib/docker` alone
will badly undercount it. Trust `docker system df` for the real picture.

## Uptime alerts and database backups

`scripts/uptime-check.sh` (installed at `/usr/local/sbin/wails-uptime-check.sh`, every minute via
`wails-uptime-check.timer`) probes ingress `/readyz`, api `/healthz` and the website through
Cloudflare. Two failures in a row post `@everyone` to the `DISCORD_WEBHOOK_SERVER` channel, recovery
posts once more with the downtime; for the ingress it also says whether the container still answers
on `127.0.0.1:3002`. State lives in `/var/lib/wails-uptime`. It runs on the host it watches, so a
dead host stays silent. A deploy that takes the ingress away for more than a minute alerts too.

`scripts/drive-backup.sh` (installed at `/usr/local/sbin/wails-drive-backup.sh`, daily at 04:15 via
`wails-drive-backup.timer`) dumps `wails_panel` in custom format, checks it with `pg_restore --list`,
uploads it to the Drive folder `Wails-DB-Backups` using the evidence store's `GOOGLE_DRIVE_*`
credentials and trashes all but the newest 14 dumps. Any failure posts to the same Discord channel.
Both scripts read their secrets from `current/Panel/.env.production`.

```bash
systemctl list-timers 'wails-*'
systemctl start wails-drive-backup.service && journalctl -u wails-drive-backup -n 5
```

Restore: download a dump from the Drive folder, then
`docker exec -i wails-panel-postgres-1 pg_restore -U wails -d <db> --no-owner --exit-on-error < dump`.
Probed on 2026-09-23 against a scratch database: 32 of 33 tables identical, the one difference being
rows `dev_log_batches` gained after the dump. `.env.production` (including the signing keys) is not
part of this backup; a copy of it lives in the KeePass file `wails-prod.kdbx` (Drive folder
`WailsAC-Backups`). Update that entry whenever the env changes.

Never commit or print `.env.production`; it contains production credentials and
signing material.
