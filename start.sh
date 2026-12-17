#!/bin/sh
set -eu
# Health checks run inside the server process (see STATUS_INTERVAL). /app/check-services.sh can still be
# run manually with `docker exec` to force a cycle.
exec node /app/server.js
