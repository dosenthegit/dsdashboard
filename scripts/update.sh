#!/usr/bin/env bash
# DSdashboard update with a consistent, verified backup.
#
#   scripts/update.sh                  stop the container, back up .env + site + data, start the new image, wait for "healthy"
#   scripts/update.sh --online         back up while the container keeps running (see "Online snapshot" in docs/UPDATING.md)
#   scripts/update.sh --with-caches    also include data/icon-cache and data/favicon-cache (excluded by default, they are re-downloadable)
#
# Guarantees:
#   * umask 077: the archive (it contains .env and password hashes) is never readable by others.
#   * Nothing is stopped or replaced before the new image has been pulled successfully.
#   * The archive is verified (listing + SHA-256) BEFORE the new version is started. If the backup fails, the old container
#     is started again and the update is aborted.
#   * The previous image stays available under the tag dsdashboard-previous:<timestamp>.
#   * There is NO automatic rollback. If the new version is not healthy the script says so and prints the manual steps.
#   * The number of update archives is limited (UPDATE_BACKUP_KEEP, default 5); free disk space is checked first.
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/.."

online=0
caches=0
for arg in "$@"; do
  case "$arg" in
    --online) online=1 ;;
    --with-caches) caches=1 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

COMPOSE=(docker compose -f compose.hub.yaml)
KEEP="${UPDATE_BACKUP_KEEP:-5}"
[[ "$KEEP" =~ ^[0-9]+$ ]] && (( KEEP >= 1 )) || KEEP=5

command -v docker >/dev/null || { echo 'Docker is not installed' >&2; exit 1; }
command -v tar >/dev/null || { echo 'tar is not installed' >&2; exit 1; }
command -v sha256sum >/dev/null || { echo 'sha256sum is not installed' >&2; exit 1; }
test -f compose.hub.yaml || { echo 'Missing compose.hub.yaml' >&2; exit 1; }
test -f .env || { echo 'Missing .env' >&2; exit 1; }
mkdir -p site data backups
chmod 700 backups

stamp="$(date +%Y%m%d-%H%M%S)"
archive="backups/dsdashboard-before-update-$stamp.tar.gz"
tmp_archive="$archive.partial"
stopped=0

# 1. Fetch the new image FIRST. A failed pull changes nothing.
if ! "${COMPOSE[@]}" pull; then
  echo 'Image pull failed. Nothing was stopped or changed.' >&2
  exit 1
fi

# 2. Free space: the archive is at most as large as the data it contains.
need_kb=$(du -sk .env site data 2>/dev/null | awk '{s+=$1} END {print s+0}')
avail_kb=$(df -Pk backups | awk 'NR==2 {print $4}')
if [[ "$avail_kb" =~ ^[0-9]+$ ]] && (( avail_kb < need_kb + 10240 )); then
  echo "Not enough free space in backups/ (need about $((need_kb / 1024 + 10)) MiB). Nothing was changed." >&2
  exit 1
fi

# 3. Remember the running image so it can be restored manually.
cid="$("${COMPOSE[@]}" ps -q dsdashboard 2>/dev/null || true)"
previous_image=""
version_before="unknown"
if [[ -n "$cid" ]]; then
  previous_image="$(docker inspect -f '{{.Image}}' "$cid" 2>/dev/null || true)"
  if [[ -n "$previous_image" ]]; then
    docker image tag "$previous_image" "dsdashboard-previous:$stamp" 2>/dev/null || true
  fi
  version_before="$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$cid" 2>/dev/null || echo unknown)"
fi

restart_old() {
  if (( stopped )); then
    echo 'Backup failed: starting the previous container again.' >&2
    "${COMPOSE[@]}" start dsdashboard >/dev/null 2>&1 || "${COMPOSE[@]}" up -d --no-build >/dev/null 2>&1 || true
  fi
}
cleanup() { rm -f -- "$tmp_archive"; }
fail_backup() { echo "$1" >&2; cleanup; restart_old; exit 1; }
trap cleanup EXIT

# 4. Consistent snapshot: stop the only writer, copy, verify, then continue.
if [[ -n "$cid" ]] && (( ! online )); then
  "${COMPOSE[@]}" stop dsdashboard >/dev/null
  stopped=1
fi
excludes=()
if (( ! caches )); then excludes=(--exclude='./data/icon-cache' --exclude='./data/favicon-cache'); fi
if ! tar -czf "$tmp_archive" "${excludes[@]}" -- ./.env ./site ./data; then
  fail_backup 'Creating the backup archive failed.'
fi
if ! tar -tzf "$tmp_archive" >/dev/null 2>&1; then fail_backup 'The backup archive could not be read back (verification failed).'; fi
if ! tar -tzf "$tmp_archive" | grep -q -- 'site/'; then fail_backup 'The backup archive does not contain the site directory.'; fi
mv -- "$tmp_archive" "$archive"
chmod 600 "$archive"
( cd backups && sha256sum "$(basename "$archive")" > "$(basename "$archive").sha256" )
chmod 600 "$archive.sha256"
cat > "$archive.meta" <<META
created=$stamp
mode=$([[ $online -eq 1 ]] && echo online || echo offline-consistent)
caches=$([[ $caches -eq 1 ]] && echo included || echo excluded)
previous_version=$version_before
previous_image=${previous_image:-none}
previous_image_tag=dsdashboard-previous:$stamp
host=$(hostname 2>/dev/null || echo unknown)
META
chmod 600 "$archive.meta"
echo "Backup saved to $archive (SHA-256 in $archive.sha256, verified)"

# 5. Keep only the newest UPDATE_BACKUP_KEEP archives (with their checksum/metadata files).
mapfile -t old < <(ls -1t backups/dsdashboard-before-update-*.tar.gz 2>/dev/null | tail -n +$((KEEP + 1)))
for file in "${old[@]}"; do rm -f -- "$file" "$file.sha256" "$file.meta"; done

# 6. Start the new version and wait for the health check.
if ! "${COMPOSE[@]}" up -d --no-build; then
  echo "Starting the new version failed. Your data is untouched; backup: $archive" >&2
  echo "Manual rollback: docker tag dsdashboard-previous:$stamp <image used by compose.hub.yaml>, then docker compose -f compose.hub.yaml up -d --no-build" >&2
  exit 1
fi
stopped=0
cid="$("${COMPOSE[@]}" ps -q dsdashboard)"
if [[ -z "$cid" ]]; then echo "Service not running; backup: $archive" >&2; exit 1; fi
for _attempt in $(seq 1 "${UPDATE_HEALTH_ATTEMPTS:-45}"); do
  state="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid")"
  if [[ "$state" == healthy ]]; then echo 'DSDashboard update successful (healthy)'; exit 0; fi
  if [[ "$state" == unhealthy || "$state" == exited || "$state" == dead ]]; then
    echo "DSDashboard health status: $state. No automatic rollback was done." >&2
    echo "Backup: $archive   Previous image: dsdashboard-previous:$stamp   Logs: docker compose -f compose.hub.yaml logs dsdashboard" >&2
    echo "Restore into a NEW directory with: scripts/restore.sh $archive" >&2
    exit 1
  fi
  sleep "${UPDATE_HEALTH_INTERVAL:-2}"
done
echo "Health check timed out; backup: $archive (no automatic rollback)" >&2
exit 1
