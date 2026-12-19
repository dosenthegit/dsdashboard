#!/usr/bin/env bash
# Container smoke test: builds the image, starts it with a throw-away data directory and verifies health, headers,
# the unauthenticated surface, non-root operation and a restart that keeps data.
# Usage: scripts/docker-smoke.sh [image-tag] [--platform linux/arm64]   (default: build locally for the host platform)
# Publishes nothing. Needs a running Docker daemon; without one it exits 2 and the result is "EJ VERIFIERAD".
set -euo pipefail
cd "$(dirname "$0")/.."
TAG="dsdashboard-smoke:local"; PLATFORM=""; BUILD=true
while [ $# -gt 0 ]; do case "$1" in --no-build) BUILD=false; shift;; --platform) PLATFORM="$2"; shift 2;; *) TAG="$1"; shift;; esac; done
docker info >/dev/null 2>&1 || { echo "No Docker daemon reachable - container smoke test NOT run (EJ VERIFIERAD)." >&2; exit 2; }
SUDO=(); if [ "$(id -u)" != 0 ]; then SUDO=(sudo); fi
NAME="dsdashboard-smoke-$$"; PORT="${SMOKE_PORT:-18080}"; DATA="$(mktemp -d)"; SITE="$(mktemp -d)"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; "${SUDO[@]}" rm -rf "$DATA" "$SITE"; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; docker logs "$NAME" 2>&1 | tail -30 >&2 || true; exit 1; }
ok() { echo "ok: $*"; }
if $BUILD; then docker build ${PLATFORM:+--platform "$PLATFORM"} -t "$TAG" . >/dev/null || fail "docker build"; fi
if [ -n "$PLATFORM" ]; then [ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$TAG")" = "$PLATFORM" ] || fail "wrong platform"; fi
ok "image built ($TAG${PLATFORM:+, $PLATFORM})"
chmod 755 "$DATA" "$SITE"
"${SUDO[@]}" chown 1000:1000 "$DATA" "$SITE"
run() { docker run -d --name "$NAME" ${PLATFORM:+--platform "$PLATFORM"} --read-only --cap-drop ALL --security-opt no-new-privileges:true --tmpfs /tmp --sysctl "net.ipv4.ping_group_range=0 2147483647" -p "127.0.0.1:$PORT:3000" -v "$DATA:/data" -v "$SITE:/site" \
  -e DASHBOARD_ADMIN_PASSWORD=smoke-test-password-123456 -e STATUS_INTERVAL=30 "$TAG" >/dev/null; }
wait_health() { for _ in $(seq 1 60); do code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" || true)"; [ "$code" = 200 ] && return 0; sleep 1; done; return 1; }
run; wait_health || fail "health did not become 200"
ok "GET /api/health = 200"
[ "$(curl -s -o /dev/null -w '%{http_code}' -I "http://127.0.0.1:$PORT/api/health")" = 200 ] || fail "HEAD /api/health"
ok "HEAD /api/health = 200"
uid="$(docker exec "$NAME" id -u)"; [ "$uid" = 1000 ] || fail "container runs as root"
ok "runs as non-root (uid $uid)"
docker exec "$NAME" sh -ec 'test "$(id -g)" = 1000; node --version; ! command -v npm; ! command -v npx; ! command -v corepack; test ! -e /usr/local/lib/node_modules; ping -c 1 127.0.0.1' || fail "runtime hardening"
curl -sI "http://127.0.0.1:$PORT/" | grep -qi '^x-content-type-options: nosniff' || fail "missing security headers"
ok "security headers present"
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' "http://127.0.0.1:$PORT/api/config")"
[ "$code" = 401 ] || [ "$code" = 403 ] || fail "unauthenticated POST /api/config returned $code"
ok "unauthenticated config write refused ($code)"
docker exec "$NAME" node -e "require('http').get('http://127.0.0.1:3000/api/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))" || fail "in-container health probe"
ok "in-container health probe"
docker exec "$NAME" wget --spider -q http://127.0.0.1:3000/api/health || fail "compose-style healthcheck (wget --spider = HEAD) failed"
ok "compose healthcheck probe (wget --spider) succeeds"
docker restart "$NAME" >/dev/null; wait_health || fail "no health after restart"
ok "restart keeps working with the same data volume"
[ -f "$SITE/config.json" ] || fail "config.json was not created in the site volume"
ok "config.json created in the site volume"
echo "Container smoke test passed for $TAG${PLATFORM:+ ($PLATFORM)}."
