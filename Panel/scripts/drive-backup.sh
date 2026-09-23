#!/usr/bin/env bash
#
# Daily Postgres backup to Google Drive. Dumps wails_panel in custom format, checks the dump is
# readable, uploads it into the Drive folder "Wails-DB-Backups" and moves everything but the
# newest KEEP dumps to the Drive trash (Drive empties it after 30 days). Any failure is posted to
# the DISCORD_WEBHOOK_SERVER channel - a backup that fails silently is worse than none.
#
# Uses the same OAuth client and refresh token as the evidence store (GOOGLE_DRIVE_*, scope
# drive.file), so it only ever sees files it created itself.
#
# Installed at /usr/local/sbin/wails-drive-backup.sh, run daily by wails-drive-backup.timer; this
# copy in the repo is the source of truth for it.

set -euo pipefail

ENV_FILE=${ENV_FILE:-$(readlink -f /srv/wails-panel/current)/Panel/.env.production}
POSTGRES_CONTAINER=${POSTGRES_CONTAINER:-wails-panel-postgres-1}
FOLDER_NAME=${FOLDER_NAME:-Wails-DB-Backups}
KEEP=${KEEP:-14}
DRIVE=https://www.googleapis.com/drive/v3
UPLOAD=https://www.googleapis.com/upload/drive/v3

envval() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2- | sed 's/^"\(.*\)"$/\1/'; }
webhook=$(envval DISCORD_WEBHOOK_SERVER || true)

notify_failure() {
  [[ -n $webhook ]] || return 0
  jq -n --arg d "$1" '{
    content: "@everyone", username: "Wails Backup", allowed_mentions: {parse: ["everyone"]},
    embeds: [{title: "Drive backup FAILED", description: $d, color: 15548997, timestamp: (now | todate)}]
  }' | curl -fsS -m 10 -H 'Content-Type: application/json' -d @- "$webhook" -o /dev/null || true
}
trap 'notify_failure "Line $LINENO: \`${BASH_COMMAND:0:200}\` exited $?. Backup run aborted."' ERR

work=$(mktemp -d /var/tmp/wails-backup.XXXXXX)
trap 'rm -rf "$work"' EXIT
name="wails_panel-$(date -u +%Y%m%dT%H%M%SZ).dump"
dump="$work/$name"

docker exec "$POSTGRES_CONTAINER" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$dump"
docker exec -i "$POSTGRES_CONTAINER" pg_restore --list < "$dump" > /dev/null
size=$(stat -c %s "$dump")

token=$(curl -fsS -m 30 https://oauth2.googleapis.com/token \
  --data-urlencode "client_id=$(envval GOOGLE_DRIVE_CLIENT_ID)" \
  --data-urlencode "client_secret=$(envval GOOGLE_DRIVE_CLIENT_SECRET)" \
  --data-urlencode "refresh_token=$(envval GOOGLE_DRIVE_REFRESH_TOKEN)" \
  --data-urlencode grant_type=refresh_token | jq -er .access_token)
auth=(-H "Authorization: Bearer $token")

folder=$(curl -fsS -m 30 -G "${auth[@]}" "$DRIVE/files" \
  --data-urlencode "q=name = '$FOLDER_NAME' and 'root' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false" \
  --data-urlencode "orderBy=createdTime" --data-urlencode "fields=files(id)" | jq -r '.files[0].id // empty')
if [[ -z $folder ]]; then
  folder=$(jq -n --arg n "$FOLDER_NAME" '{name: $n, mimeType: "application/vnd.google-apps.folder"}' \
    | curl -fsS -m 30 "${auth[@]}" -H 'Content-Type: application/json' -d @- "$DRIVE/files?fields=id" | jq -er .id)
fi

session=$(jq -n --arg n "$name" --arg p "$folder" '{name: $n, parents: [$p]}' \
  | curl -fsS -m 30 -D - -o /dev/null "${auth[@]}" -H 'Content-Type: application/json; charset=UTF-8' \
      -H 'X-Upload-Content-Type: application/octet-stream' -H "X-Upload-Content-Length: $size" \
      -d @- "$UPLOAD/files?uploadType=resumable&fields=id,size" \
  | tr -d '\r' | awk 'tolower($1) == "location:" { print $2 }')
[[ -n $session ]]
uploaded=$(curl -fsS -m 1800 -T "$dump" "$session" | jq -er .size)
[[ $uploaded == "$size" ]]

curl -fsS -m 30 -G "${auth[@]}" "$DRIVE/files" \
  --data-urlencode "q='$folder' in parents and name contains 'wails_panel-' and trashed = false" \
  --data-urlencode "orderBy=createdTime desc" --data-urlencode "pageSize=1000" --data-urlencode "fields=files(id)" \
  | jq -r ".files[$KEEP:][].id" | while read -r id; do
      curl -fsS -m 30 -X PATCH "${auth[@]}" -H 'Content-Type: application/json' -d '{"trashed":true}' \
        "$DRIVE/files/$id?fields=id" -o /dev/null
    done

echo "uploaded $name ($size bytes) to Drive folder $FOLDER_NAME"
