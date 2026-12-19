#!/bin/sh
set -eu
# External scheduler entry point (DASHBOARD_MONITOR=false). Exit codes: 0 ok, 1 failure, 3 another process (normally the
# built-in monitor of the server) currently owns the monitor lock - nothing was checked.
exec node /app/status-checker.js
