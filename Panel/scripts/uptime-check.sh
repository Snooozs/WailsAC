#!/usr/bin/env bash
#
# Posts to the DISCORD_WEBHOOK_SERVER channel when a public endpoint goes down and again when it
# comes back. The ingress matters most: after 2 minutes without it every customer server drops all
# players, so the alert fires on the second failed check in a row (~1-2 min).
#
# Installed at /usr/local/sbin/wails-uptime-check.sh, run every minute by wails-uptime-check.timer;
# this copy in the repo is the source of truth for it.
#
# ponytail: runs on the same host it watches - a dead host sends nothing. An external check
# (second box or hosted monitor) is the upgrade if that case matters.

set -uo pipefail

ENV_FILE=${ENV_FILE:-$(readlink -f /srv/wails-panel/current)/Panel/.env.production}
STATE_DIR=${STATE_DIR:-/var/lib/wails-uptime}
FAIL_THRESHOLD=${FAIL_THRESHOLD:-2}

# name | public url | local url (optional, tells Cloudflare/Apache apart from the container)
CHECKS=(
  "Ingress|https://ingress.wailsac.eu/readyz|http://127.0.0.1:3002/readyz"
  "API|https://api.wailsac.eu/healthz|"
  "Website|https://wailsac.eu/|"
)

webhook=$(grep -m1 '^DISCORD_WEBHOOK_SERVER=' "$ENV_FILE" | cut -d= -f2- | sed 's/^"\(.*\)"$/\1/')
[[ -n $webhook ]] || { echo "DISCORD_WEBHOOK_SERVER missing in $ENV_FILE" >&2; exit 1; }
mkdir -p "$STATE_DIR"

probe() { curl -fsS -o /dev/null -m 10 "$1" 2>&1; }

notify() { # title, description, color, mention
  local content=""
  [[ $4 == yes ]] && content="@everyone"
  jq -n --arg c "$content" --arg t "$1" --arg d "$2" --argjson col "$3" '{
    content: $c, username: "Wails Uptime", allowed_mentions: {parse: ["everyone"]},
    embeds: [{title: $t, description: $d, color: $col, timestamp: (now | todate)}]
  }' | curl -fsS -m 10 -H 'Content-Type: application/json' -d @- "$webhook" -o /dev/null
}

for check in "${CHECKS[@]}"; do
  IFS='|' read -r name url local_url <<<"$check"
  state="$STATE_DIR/$name"
  read -r fails down_since alerted 2>/dev/null < "$state" || { fails=0; down_since=0; alerted=0; }

  if error=$(probe "$url"); then
    if [[ $alerted == 1 ]]; then
      minutes=$(( ($(date +%s) - down_since + 59) / 60 ))
      notify "$name is back up" "$url is reachable again after ~${minutes} min." 3066993 no || continue
    fi
    echo "0 0 0" > "$state"
    continue
  fi

  fails=$((fails + 1))
  (( down_since == 0 )) && down_since=$(date +%s)
  if (( fails >= FAIL_THRESHOLD && alerted == 0 )); then
    detail="$url failed $fails checks in a row: ${error:0:300}"
    if [[ -n $local_url ]]; then
      if probe "$local_url" >/dev/null; then detail+=$'\nContainer answers locally, so the problem is Cloudflare or Apache.'
      else detail+=$'\nContainer does not answer locally either.'; fi
    fi
    [[ $name == Ingress ]] && detail+=$'\nCustomer servers drop all players after 2 minutes without the ingress.'
    notify "$name is DOWN" "$detail" 15548997 yes && alerted=1
  fi
  echo "$fails $down_since $alerted" > "$state"
done
