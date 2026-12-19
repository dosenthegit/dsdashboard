# DSdashboard — Operations

Operational reference for the current DSdashboard release. See the [README](../README.md) for a quick start and screenshots, or [Configuration](CONFIGURATION.md) for settings.

## Deployment

Use one Compose method at a time:

```bash
# Build from local source
docker compose up -d --build

# Alternatively, deploy the published image
docker compose -f compose.hub.yaml pull
docker compose -f compose.hub.yaml up -d
```

Both Compose examples publish container port 3000 through `DASHBOARD_PORT` (default host port `8080`) and use persistent `./site:/site` and `./data:/data` mounts. When publishing via Docker Hub, verify or pin the intended image tag; `latest` follows new publications.

## Everyday commands

```bash
# For source-built Compose deployments
docker compose ps
docker compose logs --tail=100 -f

# Trigger a monitoring cycle (authenticated, CSRF-protected; 202 = started/queued, 409 = monitor disabled or not owner)
# Use POST /api/monitor/run with a session. check-services.sh refuses (exit 3) while the built-in monitor owns the lock.

# Check current monitoring data
docker exec dsdashboard cat /site/status.json

# Check the HTTP health endpoint
curl -fsS http://127.0.0.1:8080/api/health
```

For image-based deployments add `-f compose.hub.yaml` to the relevant `docker compose` commands. Adjust the curl URL if the host port or interface differs. `/api/health` returns HTTP 503 when the built-in checker has not completed a cycle for three intervals (minimum 3 minutes).

## Updates

1. Back up `./site`, `./data` and your securely stored `.env` before changing the image or Compose configuration.
2. Verify the intended release and review the [Changelog](../CHANGELOG.md).
3. Rebuild or pull the updated image and recreate the container using your **existing** Compose project and persistent mounts.
4. Check `docker compose ps`, container logs, the health endpoint, editing login and several service checks.
5. Hard-refresh the browser if an older UI remains cached.

For the Docker Hub deployment the repository also supplies [`scripts/update.sh`](../scripts/update.sh) and the [update guide](UPDATING.md). Review their behavior before running automation; the update script is not an automatic rollback guarantee.

## Persistent data and recovery

| Location | Content |
| --- | --- |
| `./site/config.json` | Service and section configuration |
| `./site/status.json` | Latest monitoring results |
| `./data/security.json` | Administrator password hash and security preferences |
| `./data/backups/` | Automatic and manual configuration backups |
| `./data/status-history.json` | Monitoring history |
| `./data/icon-cache/` | Cached Dashboard Icons |
| `./data/favicon-cache/` | Cached public-site favicons |

**Edit Mode → Configuration & Backups** provides configuration export, backup inspection, manual backups, and restore. A configuration snapshot does **not** contain the cached images, security settings or the entire monitoring history: back up both persistent directories for disaster recovery.

The frontend is served from `/app/public` in the image. Runtime `/site` is for configuration/status files, not a way to override the current frontend.

## Troubleshooting

- **UI looks outdated:** recreate the container using the newly built/pulled image and hard-refresh your browser.
- **Health or monitoring fails:** inspect container logs and `/site/status.json`, check destination access from the Docker network and verify the configured check type and timeout.
- **Admin password does not change after editing `.env`:** after initialization, use **Edit Mode → Security**; the saved hash in `/data/security.json` takes precedence.
- **Private/internal website has no favicon:** automatic favicon downloads deliberately reject private IPs and internal-only DNS names; use an emoji or Dashboard Icon.
- **TLS warnings:** `TLS 89d` on a card means 89 days until certificate expiry, not a protocol version.

## Deployment security

Viewing is open by default, while modifying configuration requires a login. Enable private viewing if service names and URLs must not be visible to other users. Place DSdashboard behind an HTTPS reverse proxy and restrict its network access; if all browser connections use HTTPS set `COOKIE_SECURE=true`.

Do not expose `.env`, `/site` or `/data` in public repositories. Keep outbound network restrictions even when the favicon fetcher is enabled. Avoid `STATUS_INSECURE_TLS=true` unless consciously accepting unverified certificates for **monitoring checks**; favicon HTTPS verification remains enforced.

For more details see [Secure favicons](SECURE_FAVICONS.md) and [Configuration](CONFIGURATION.md).

## Monitoring, alerts and integrations (v4.3)

- Checks run inside the server process every `STATUS_INTERVAL` seconds. A manual cycle is requested with the authenticated `POST /api/monitor/run` (rate limited to one per 5 s per session); runs are serialized and at most one extra run is queued. `check-services.sh` is only for `DASHBOARD_MONITOR=false` and exits 3 while another process owns the monitor lock.
- Status changes are stored in `./data/events.json` (last 500) and shown under **Recent status changes**.
- Configure notifications with `NOTIFY_*` variables; failures to deliver are logged as `notify_failed` and never stop monitoring.
- `GET /metrics` (set `METRICS_TOKEN`) exposes `dsdashboard_service_up`, `..._response_ms`, `..._tls_days_remaining`, `..._uptime_ratio_24h` and `dsdashboard_last_check_timestamp_seconds`.
- Audit events (`login_ok`, `login_failed`, `login_throttled`, `config_saved`, `config_restored`, `password_changed`, ...) are JSON lines in `docker compose logs`.
- Read-only root filesystem: only `./site`, `./data` and `/tmp` are writable.
