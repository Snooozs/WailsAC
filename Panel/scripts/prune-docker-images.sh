#!/usr/bin/env bash
#
# Keeps old wails-panel-* image tags bounded: :latest plus at most KEEP_OLD previous rollback
# tags per repository. Everything older is removed. Companion to prune-releases.sh - deploys tag
# every build as before-<sha>/rollback-<sha>/deploy-<sha>/... for manual rollback and nothing ever
# removed them; by 2026-09-22 that had grown to tens of GB of images plus 27GB of orphaned
# buildkit cache on a 79GB disk.
#
# Also clears the buildkit/buildx cache (never backs a running container, so it's always safe to
# drop - worst case the next build recomputes layers instead of reusing them) and runs a plain
# `docker image prune -f` for genuinely dangling (untagged) layers.
#
# Only touches repositories matching IMAGE_PREFIX (default: wails-panel-) - postgres/redis/coturn/
# livekit/etc. are single upstream pulls with no rollback-tag accumulation, so they're left alone.
#
# Installed at /usr/local/sbin/wails-prune-docker-images.sh on the server and run daily by
# wails-prune-docker-images.timer; this copy in the repo is the source of truth for it.
#
# Usage: wails-prune-docker-images.sh [--dry-run]

set -euo pipefail

IMAGE_PREFIX=${IMAGE_PREFIX:-wails-panel-}
KEEP_OLD=${KEEP_OLD:-2}
DRY_RUN=false
[[ ${1:-} == "--dry-run" ]] && DRY_RUN=true

echo "=== buildkit/buildx cache ==="
if $DRY_RUN; then
  docker builder du 2>/dev/null || true
else
  docker builder prune -af
fi

echo "=== dangling images ==="
if $DRY_RUN; then
  docker images -f dangling=true -q | wc -l | xargs -I{} echo "{} dangling image(s)"
else
  docker image prune -f
fi

echo "=== old $IMAGE_PREFIX* tags (keeping :latest + $KEEP_OLD newest others per repo) ==="

# A repo:tag actually running a container is never removable anyway (docker rmi refuses), but
# resolving it up front lets a --dry-run report the real outcome instead of a false positive.
running_images=$(docker ps --format '{{.Image}}' 2>/dev/null | sort -u)
is_running() {
  local ref=$1
  [[ -n $running_images ]] && grep -qx "$ref" <<<"$running_images"
}

removed=0
for repo in $(docker images --format '{{.Repository}}' | grep "^${IMAGE_PREFIX}" | sort -u); do
  # Newest first; skip :latest and (defensively) any tag currently running.
  candidates=()
  while IFS=$'\t' read -r tag created; do
    [[ $tag == "latest" || $tag == "<none>" ]] && continue
    is_running "${repo}:${tag}" && { echo "keep (running) ${repo}:${tag}"; continue; }
    candidates+=("$tag")
  done < <(docker images "$repo" --format '{{.Tag}}\t{{.CreatedAt}}' | sort -t$'\t' -k2 -r)

  for i in "${!candidates[@]}"; do
    tag=${candidates[$i]}
    if (( i < KEEP_OLD )); then
      echo "keep (backup)  ${repo}:${tag}"
      continue
    fi
    if $DRY_RUN; then
      echo "would remove   ${repo}:${tag}"
    else
      docker rmi "${repo}:${tag}" >/dev/null && echo "removed        ${repo}:${tag}"
    fi
    removed=$((removed + 1))
  done
done

echo "---"
$DRY_RUN && echo "dry run: $removed image tag(s) would be removed" || echo "$removed image tag(s) removed"
df -h / | tail -1
