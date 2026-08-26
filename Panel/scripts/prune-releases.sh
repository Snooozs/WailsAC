#!/usr/bin/env bash
#
# Keeps the production release directory bounded: the active release plus at most KEEP_OLD
# previous ones. Everything older is removed.
#
# Deploys drop a full ~324 MB copy of Panel/ into /srv/wails-panel/releases/<sha>-<slug>-<ts>/ and
# nothing ever cleaned them up - 49 of them had accumulated to 16 GB on an 79 GB disk by
# 2026-08-26. Installed at /usr/local/sbin/wails-prune-releases.sh on the server and run daily by
# wails-prune-releases.timer; this copy in the repo is the source of truth for it.
#
# Two directories are never touched, no matter how old:
#   - whatever /srv/wails-panel/current resolves to
#   - any release a running container was started from, because `docker compose` re-reads its
#     config from that path for every later up/restart/logs call
#
# Usage: wails-prune-releases.sh [--dry-run]

set -euo pipefail

RELEASES_DIR=${RELEASES_DIR:-/srv/wails-panel/releases}
CURRENT_LINK=${CURRENT_LINK:-/srv/wails-panel/current}
KEEP_OLD=${KEEP_OLD:-2}
DRY_RUN=false
[[ ${1:-} == "--dry-run" ]] && DRY_RUN=true

[[ -d $RELEASES_DIR ]] || { echo "no releases directory at $RELEASES_DIR" >&2; exit 1; }

protected=()
if current=$(readlink -f "$CURRENT_LINK" 2>/dev/null) && [[ -n $current ]]; then
  protected+=("$current")
fi
# Compose stores the directory it was invoked from on every container it creates.
while read -r workdir; do
  [[ -z $workdir ]] && continue
  resolved=$(readlink -f "${workdir%/Panel}" 2>/dev/null) || continue
  protected+=("$resolved")
done < <(docker ps -q 2>/dev/null | xargs -r docker inspect \
  --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' 2>/dev/null | sort -u)

is_protected() {
  local candidate=$1 entry
  for entry in ${protected[@]+"${protected[@]}"}; do
    [[ $candidate == "$entry" ]] && return 0
  done
  return 1
}

kept=0
removed=0
# Newest first, so the survivors are always the most recent ones.
while read -r dir; do
  dir=${dir%/}
  # Refuse to act on anything that is not a direct child of the releases directory.
  [[ $dir == "$RELEASES_DIR"/* && -d $dir ]] || continue
  if is_protected "$dir"; then
    echo "keep (active)  $(basename "$dir")"
    continue
  fi
  if (( kept < KEEP_OLD )); then
    kept=$((kept + 1))
    echo "keep (backup)  $(basename "$dir")"
    continue
  fi
  if $DRY_RUN; then
    echo "would remove   $(basename "$dir")"
  else
    rm -rf -- "$dir"
    echo "removed        $(basename "$dir")"
  fi
  removed=$((removed + 1))
done < <(ls -1dt "$RELEASES_DIR"/*/ 2>/dev/null)

echo "---"
$DRY_RUN && echo "dry run: $removed release(s) would be removed" || echo "$removed release(s) removed"
df -h "$RELEASES_DIR" | tail -1
