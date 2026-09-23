#!/usr/bin/env bash
# Server side of dist/Panel/deploy.bat. Piped in over ssh, never stored on the server.
#
# Follows Panel/PRODUCTION.md's update checklist in order. The two things that must not be
# reordered: the migrate image is rebuilt and the migrations applied BEFORE any application
# container is replaced, and `current` is only moved after the health checks pass.
set -euo pipefail

: "${RELEASE:?RELEASE not set}"
: "${TARBALL:?TARBALL not set}"

ROOT=/srv/wails-panel
SHARED="$ROOT/shared/.docker-data"
NEW="$ROOT/releases/$RELEASE"
COMPOSE_FILE=docker-compose.prod.yml
APP_SERVICES="ingress-api server web"

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31mFAILED: %s\033[0m\n' "$*" >&2; exit 1; }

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

# --------------------------------------------------------------------- backup
say "Backing up the database"
mkdir -p "$ROOT/backups"
BACKUP="$ROOT/backups/$RELEASE.sql.gz"
docker exec wails-panel-postgres-1 pg_dump -U wails wails_panel | gzip > "$BACKUP"
[ -s "$BACKUP" ] || fail "backup $BACKUP is empty"
echo "backup: $BACKUP ($(du -h "$BACKUP" | cut -f1))"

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
# --no-deps keeps postgres/redis/migrate untouched; without it the one-shot migrate container
# would run a second time. --force-recreate is what actually moves a service onto this release:
# Compose will not recreate a container whose image and config are unchanged, even when it is
# still running out of an older release directory.
# shellcheck disable=SC2086
$DC up -d --no-deps --force-recreate $APP_SERVICES

# coturn runs from current/Panel and holds the TURN relay. Recreating it drops any live
# multistream allocation, but leaving it behind would pin the old release forever.
say "Recreating coturn (drops live TURN allocations)"
$DC up -d --no-deps --force-recreate coturn

# --------------------------------------------------------------------- health
say "Waiting for health endpoints"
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
check "web"     "https://wailsac.eu/"                || HEALTHY=0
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

# --------------------------------------------------------------------- promote
say "Pointing current at the verified release"
ln -sfn "$NEW" "$ROOT/current"
echo "current -> $(readlink -f "$ROOT/current")"

say "Deployed"
$DC ps --format 'table {{.Service}}\t{{.Status}}' || $DC ps
echo
echo "Release: $NEW"
echo "Backup:  $BACKUP"
echo "Old releases are pruned daily by wails-prune-releases.timer (keeps the active one plus two)."
