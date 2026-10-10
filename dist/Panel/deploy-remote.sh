#!/usr/bin/env bash
# Server side of dist/Panel/deploy.bat. Piped in over ssh, never stored on the server.
#
# Follows Panel/PRODUCTION.md's update checklist in order. The two things that must not be
# reordered: the migrate image is rebuilt and the migrations applied BEFORE any application
# container is replaced, and `current` is only moved after the health checks pass.
set -euo pipefail
# Everything this script writes (the extracted release, status files, maintenance page) is private
# to root. Without this, a default umask leaves the database dump and the release readable to
# every local account on the host.
umask 077

: "${RELEASE:?RELEASE not set}"
: "${TARBALL:?TARBALL not set}"

ROOT=/srv/wails-panel
SHARED="$ROOT/shared/.docker-data"
NEW="$ROOT/releases/$RELEASE"
COMPOSE_FILE=docker-compose.prod.yml
ALL_SERVICES="ingress-api server web"
# SERVICES limits a deploy to the listed application containers (e.g. "server web" keeps the
# ingress and every connected FiveM server untouched). Unset means the full deploy.
APP_SERVICES="${SERVICES:-$ALL_SERVICES}"
FULL_DEPLOY=1
[ -n "${SERVICES:-}" ] && FULL_DEPLOY=0

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31mFAILED: %s\033[0m\n' "$*" >&2; exit 1; }
# Only the root-owned 0700 upload directory that deploy.bat creates is accepted. The old /tmp path
# was predictable and writable by every local account.
case "$TARBALL" in
  /root/wails-deploy/*) ;;
  *) fail "TARBALL must live in /root/wails-deploy, got $TARBALL" ;;
esac

for service in $APP_SERVICES; do
  case " $ALL_SERVICES " in *" $service "*) ;; *) fail "unknown service in SERVICES: $service" ;; esac
done

# --------------------------------------------------------------------- maintenance page
# Apache serves /srv/wails-panel/maintenance for wailsac.eu while status.json exists, and as the
# error page whenever the web container does not answer. The page polls status.json and returns
# visitors to where they were once it is gone. The ETA comes from the last deploy's measured step
# durations. The EXIT trap removes status.json on every exit path, so a failed deploy can never
# leave the site stuck behind the maintenance page.
MAINT_DIR="$ROOT/maintenance"
MAINT_STATE="$ROOT/maintenance-state"
MAINT_ACTIVE=0
MAINT_STEPS=""
MAINT_JSON_STEPS=""
MAINT_SERVICES_JSON=$(printf '"%s",' $APP_SERVICES); MAINT_SERVICES_JSON="[${MAINT_SERVICES_JSON%,}]"
declare -A MAINT_LABEL MAINT_EXPECTED MAINT_STARTED MAINT_FINISHED
maint_default() { case "$1" in backup) echo 25 ;; migrate) echo 40 ;; build) echo 180 ;; swap) echo 15 ;; health) echo 20 ;; *) echo 30 ;; esac; }
maint_add() {
  local saved
  MAINT_STEPS="$MAINT_STEPS $1"
  MAINT_LABEL[$1]="$2"
  saved=$(cat "$MAINT_STATE/$1.secs" 2>/dev/null || true)
  case "$saved" in ''|*[!0-9]*) saved=$(maint_default "$1") ;; esac
  MAINT_EXPECTED[$1]=$saved
}
maint_write() {
  [ "$MAINT_ACTIVE" -eq 1 ] || return 0
  local id json="" entry
  for id in $MAINT_STEPS; do
    entry="{\"id\":\"$id\",\"label\":\"${MAINT_LABEL[$id]}\",\"expected\":${MAINT_EXPECTED[$id]}"
    [ -n "${MAINT_STARTED[$id]:-}" ] && entry="$entry,\"startedAt\":${MAINT_STARTED[$id]}"
    [ -n "${MAINT_FINISHED[$id]:-}" ] && entry="$entry,\"finishedAt\":${MAINT_FINISHED[$id]}"
    json="$json$entry},"
  done
  printf '{"release":"%s","services":%s,"steps":[%s]}\n' "$RELEASE" "$MAINT_SERVICES_JSON" "${json%,}" \
    > "$MAINT_DIR/status.json.tmp" && mv -f "$MAINT_DIR/status.json.tmp" "$MAINT_DIR/status.json"
}
maint_step() {
  local id now
  now=$(date +%s)
  for id in $MAINT_STEPS; do
    if [ -n "${MAINT_STARTED[$id]:-}" ] && [ -z "${MAINT_FINISHED[$id]:-}" ]; then MAINT_FINISHED[$id]=$now; fi
  done
  [ -n "${1:-}" ] && MAINT_STARTED[$1]=$now
  maint_write
}
maint_begin() {
  case " $APP_SERVICES " in *" web "*|*" server "*) ;; *) return 0 ;; esac
  mkdir -p "$MAINT_DIR" "$MAINT_STATE"
  if [ -d "$NEW/Panel/maintenance" ]; then
    cp -f "$NEW/Panel/maintenance/"* "$MAINT_DIR/" 2>/dev/null || true
    rm -f "$MAINT_DIR/status.json"
  fi
  [ -f "$MAINT_DIR/index.html" ] || { echo "WARNING: no maintenance page shipped, deploying without it"; return 0; }
  MAINT_ACTIVE=1
  maint_write
  echo "maintenance page on"
}
maint_end() {
  [ "$MAINT_ACTIVE" -eq 1 ] || return 0
  maint_step ""
  local id
  if [ "${1:-}" = "success" ]; then
    for id in $MAINT_STEPS; do
      if [ -n "${MAINT_FINISHED[$id]:-}" ] && [ -n "${MAINT_STARTED[$id]:-}" ]; then
        echo $(( ${MAINT_FINISHED[$id]} - ${MAINT_STARTED[$id]} )) > "$MAINT_STATE/$id.secs"
      fi
    done
  fi
  rm -f "$MAINT_DIR/status.json" "$MAINT_DIR/status.json.tmp"
  MAINT_ACTIVE=0
  echo "maintenance page off"
}
trap 'maint_end' EXIT

# --------------------------------------------------------------------- preconditions
say "Checking preconditions"
[ -d "$ROOT/releases" ] || fail "$ROOT/releases does not exist - is this the right host?"
# Postgres and Redis live here and must never be pinned to a disposable release directory.
[ -d "$SHARED" ] || fail "shared data directory $SHARED is missing - refusing to let Compose create a fresh one"
[ -e "$NEW" ] && fail "release $RELEASE already exists"
command -v docker >/dev/null || fail "docker not found"

# The release the running server container was actually built from. Directory names have been
# known to lie, but a container's own working_dir label cannot: it is where Compose re-reads its
# configuration from, and it is where the protected .env.production we need is guaranteed to be.
PREV_PANEL=$(docker inspect wails-panel-server-1 \
  --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' 2>/dev/null || true)
if [ -z "$PREV_PANEL" ] || [ ! -d "$PREV_PANEL" ]; then
  PREV_PANEL="$(readlink -f "$ROOT/current")/Panel"
  echo "server container gave no usable working_dir, falling back to current -> $PREV_PANEL"
fi
[ -f "$PREV_PANEL/.env.production" ] || fail "no .env.production in $PREV_PANEL"
# Services can run out of different releases, and their env files can differ: on 2026-09-23 the
# server release lacked CONTROL_PLANE_SIGNING_PRIVATE_KEY that only the ingress release carried.
# ENV_SOURCE picks another release's Panel directory as the env source; the check after staging
# refuses any env that misses a variable the compose file requires.
ENV_PANEL="${ENV_SOURCE:-$PREV_PANEL}"
[ -f "$ENV_PANEL/.env.production" ] || fail "no .env.production in $ENV_PANEL"
echo "previous release: $PREV_PANEL"
echo "env source:       $ENV_PANEL"
echo "new release:      $NEW/Panel"

# --------------------------------------------------------------------- stage
say "Staging release"
mkdir -p "$NEW"
tar -xf "$TARBALL" -C "$NEW"
rm -f "$TARBALL"
[ -f "$NEW/Panel/$COMPOSE_FILE" ] || fail "archive did not contain Panel/$COMPOSE_FILE"

# Never in git and never printed: it holds production credentials and signing material.
cp -a "$ENV_PANEL/.env.production" "$NEW/Panel/.env.production"
# Every ${VAR} without a default in the compose file must be defined, otherwise Compose starts the
# container with an empty value and only warns. Names only, values are never printed.
MISSING=""
for var in $(grep -oE '\$\{[A-Za-z0-9_]+\}' "$NEW/Panel/$COMPOSE_FILE" | tr -d '${}' | sort -u); do
  grep -qE "^$var=" "$NEW/Panel/.env.production" || MISSING="$MISSING $var"
done
if [ -n "$MISSING" ]; then
  rm -rf "$NEW"
  fail ".env.production from $ENV_PANEL lacks:$MISSING (set ENV_SOURCE to a release that has them)"
fi

# 318 MB of static image tiles that never change. Hardlinked from the previous release rather than
# uploaded, which is the whole reason a deploy moves 12 MB instead of 340 MB.
TILES_SRC="$PREV_PANEL/apps/web/public/map-tiles"
TILES_DST="$NEW/Panel/apps/web/public/map-tiles"
if [ -d "$TILES_SRC" ]; then
  mkdir -p "$(dirname "$TILES_DST")"
  cp -al "$TILES_SRC" "$TILES_DST"
  echo "map tiles hardlinked from previous release"
else
  echo "WARNING: no map-tiles in the previous release; the dashboard map will be blank"
fi

ln -sfn "$SHARED" "$NEW/Panel/.docker-data"
[ -L "$NEW/Panel/.docker-data" ] || fail ".docker-data is not a symlink"
[ "$(readlink -f "$NEW/Panel/.docker-data")" = "$(readlink -f "$SHARED")" ] \
  || fail ".docker-data does not resolve to $SHARED"
echo ".docker-data -> $(readlink -f "$NEW/Panel/.docker-data")"

cd "$NEW/Panel"
DC="docker compose --env-file .env.production -f $COMPOSE_FILE"

# The maintenance page only covers the window in which the site is really down: from the container
# swap until the health checks pass. Backup, migrations and the build run while the old containers
# still serve the site.
maint_add swap "Swapping in the new version"
maint_add health "Health check"

# --------------------------------------------------------------------- backup
say "Backing up the database"
mkdir -p "$ROOT/backups"
BACKUP="$ROOT/backups/$RELEASE.sql.gz"
docker exec wails-panel-postgres-1 pg_dump -U wails wails_panel | gzip > "$BACKUP"
[ -s "$BACKUP" ] || fail "backup $BACKUP is empty"
echo "backup: $BACKUP ($(du -h "$BACKUP" | cut -f1))"
# Each deploy dump is ~300 MB and they were never removed: 98 of them filled 14 GB by 2026-10-03.
# Keep the newest KEEP_BACKUPS (this one included); the daily Drive backup is the long-term copy.
# Only per-deploy *.sql.gz are touched, hand-made dumps (e.g. migration-*.dump) are left alone.
KEEP_BACKUPS=10
ls -1t "$ROOT/backups"/*.sql.gz 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | while read -r old; do
  rm -f -- "$old" && echo "pruned old backup $(basename "$old")"
done

# --------------------------------------------------------------------- migrations
# The migrate image is separate. Deploying application containers against a stale one is how a
# migration silently reports "No pending migrations" and the new containers then crash on columns
# that were never created - so it is rebuilt and run before anything else is replaced.
say "Rebuilding migrate image and applying migrations"
$DC build migrate
# </dev/null is load-bearing: this whole script is piped into `bash -s` over ssh, so fd 0 is
# still the tail of the script being read. `docker compose run` attaches stdin by default, and
# without this it races the outer bash for the remaining bytes of THIS FILE - silently truncating
# everything after this line while still exiting 0. Reproduced live on 2026-09-01: deploy stopped
# right after "No pending migrations to apply." and returned success with nothing after it run.
$DC run --rm --no-deps migrate < /dev/null

# --------------------------------------------------------------------- application containers
say "Building application images"
# shellcheck disable=SC2086
$DC build $APP_SERVICES

say "Replacing application containers"
maint_begin
maint_step swap
# --no-deps keeps postgres/redis/migrate untouched; without it the one-shot migrate container
# would run a second time. --force-recreate is what actually moves a service onto this release:
# Compose will not recreate a container whose image and config are unchanged, even when it is
# still running out of an older release directory.
# The ingress runs as uid 1000 now and writes the evidence volume. Hand the existing, root-owned
# data over before it starts. The helper only touches files that are not owned by 1000 yet, so
# later deploys finish in a moment. A failure stops the deploy before the ingress is recreated.
case " $APP_SERVICES " in
  *" ingress-api "*) $DC run --rm --no-deps evidence-permissions < /dev/null ;;
esac

# shellcheck disable=SC2086
$DC up -d --no-deps --force-recreate $APP_SERVICES

# coturn runs from current/Panel and holds the TURN relay. Recreating it drops any live
# multistream allocation, but leaving it behind would pin the old release forever.
if [ "$FULL_DEPLOY" -eq 1 ]; then
  say "Recreating coturn (drops live TURN allocations)"
  $DC up -d --no-deps --force-recreate coturn
fi

# --------------------------------------------------------------------- health
say "Waiting for health endpoints"
maint_step health
check() {
  local name=$1 url=$2 attempt
  for attempt in $(seq 1 30); do
    if curl -fsS --max-time 5 -o /dev/null "$url"; then
      echo "  ok   $name ($url)"
      return 0
    fi
    sleep 2
  done
  echo "  FAIL $name ($url)"
  return 1
}
HEALTHY=1
# web is checked on its host port: while the maintenance page is on, https://wailsac.eu/ answers
# 503 by design. The public URL is checked once more after the page is switched off.
check "web"     "http://127.0.0.1:3001/"             || HEALTHY=0
check "server"  "https://api.wailsac.eu/healthz"     || HEALTHY=0
# PRODUCTION.md documents /healthz for ingress while the operational notes use /readyz. Accept
# either rather than failing a good deploy on a documentation disagreement.
if ! curl -fsS --max-time 5 -o /dev/null "https://ingress.wailsac.eu/healthz"; then
  check "ingress" "https://ingress.wailsac.eu/readyz" || HEALTHY=0
else
  echo "  ok   ingress (https://ingress.wailsac.eu/healthz)"
fi

if [ "$HEALTHY" -ne 1 ]; then
  echo
  echo "current still points at: $(readlink -f "$ROOT/current")"
  echo "The new containers are running but did not come up healthy. Inspect with:"
  echo "  cd $NEW/Panel && $DC ps && $DC logs --since=10m"
  echo "To go back, rebuild and recreate the services from the previous release:"
  echo "  cd $PREV_PANEL && $DC up -d --no-deps --force-recreate $APP_SERVICES coturn"
  echo "Database backup for this deploy: $BACKUP"
  fail "health checks did not pass - current was NOT moved"
fi

maint_end success
check "web (public)" "https://wailsac.eu/" || echo "WARNING: wailsac.eu does not answer through Apache yet"

# --------------------------------------------------------------------- promote
# A partial deploy leaves the other services on their old release, so current keeps pointing
# at the last full deploy.
if [ "$FULL_DEPLOY" -eq 1 ]; then
  say "Pointing current at the verified release"
  ln -sfn "$NEW" "$ROOT/current"
  echo "current -> $(readlink -f "$ROOT/current")"
else
  echo "partial deploy ($APP_SERVICES): current stays at $(readlink -f "$ROOT/current")"
fi

say "Deployed"
$DC ps --format 'table {{.Service}}\t{{.Status}}' || $DC ps
echo
echo "Release: $NEW"
echo "Backup:  $BACKUP"
echo "Old releases are pruned daily by wails-prune-releases.timer (keeps the active one plus two)."
