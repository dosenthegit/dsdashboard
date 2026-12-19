#!/bin/sh
set -eu
# Health checks run inside the server process (see STATUS_INTERVAL). /app/check-services.sh can still be
# run manually only when the built-in monitor is disabled (DASHBOARD_MONITOR=false); while the built-in monitor owns the
# lock it exits 3 without checking. To trigger a cycle use POST /api/monitor/run (authenticated).
exec node /app/server.js
