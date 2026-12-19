# DSdashboard — Configuration

Configuration reference for the current DSdashboard release. Start with the [README](../README.md), then copy [`env.example`](../env.example) to a private `.env` file.

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `DASHBOARD_ADMIN_PASSWORD` | Required at first start | Unique initial admin password, **16+ characters** |
| `DASHBOARD_BIND_IP` | `0.0.0.0` | Host-side bind interface |
| `DASHBOARD_PORT` | `8080` | Host-side HTTP port |
| `TZ` | `Europe/Stockholm` | Time zone used by example Compose files |
| `SESSION_TIMEOUT_MINUTES` | `30` | Initial login session timeout (minutes) |
| `COOKIE_SECURE` | `false` | Set `true` when the browser accesses the site exclusively over HTTPS |
| `DASHBOARD_PRIVATE_VIEW` | `false` | Initial setting for requiring login to view |
| `STATUS_INTERVAL` | `60` | Seconds between monitoring cycles |
| `STATUS_TIMEOUT` | `5` | Monitoring check timeout (seconds) |
| `STATUS_INSECURE_TLS` | `false` | Skip monitored HTTPS certificate verification if explicitly enabled; discouraged |
| `DASHBOARD_FAVICONS_ENABLED` | `true` | Set `false` to disable new public-website favicon downloads |
| `BACKUP_MAX_FILES` | `100` | Retained config backups (allowed range 5–1000) |

First-run security settings are persisted in `/data/security.json`. **Changing `DASHBOARD_ADMIN_PASSWORD`, `DASHBOARD_PRIVATE_VIEW` or the initial session setting in `.env` does not necessarily override existing saved security settings.** Use **Edit Mode → Security** for changes after initialization.

## Dashboard customization

- **Sections:** drag to change order; resize freely using a handle or set a decimal percentage in Edit Section. Smaller sections may sit side by side, automatically wrapping as viewport space changes.
- **Cards:** resize with layout scale (25–150%); service names have their own font slider (80–180%), as does status/info text (80–180%). These preferences are stored per browser and do not rewrite section widths in `config.json`.
- **Appearance:** dark/light theme, status visibility, status filtering and Favorites.
- **Web search:** select one of eight providers by clicking the top-field logo. The selected engine is stored per browser; Enter opens a results URL for the chosen engine.
- **Bookmark import:** in Edit Mode, drop an HTTP(S) bookmark/link on a section and review the new host before saving. Existing cards can be moved into empty sections.

## Per-host checks

| Type | Behavior |
| --- | --- |
| Auto | HTTP(S) for web URLs, otherwise ICMP |
| HTTP(S) | Request the configured URL or health path; HTTP 200–399 normally counts as reachable |
| TCP | Test connectivity to a configured port |
| ICMP | Ping the host |

Hosts can also specify a required HTTP status code, slow response threshold, TLS certificate expiry warning (default 30 days) or maintenance mode. The service card may show response time, days remaining on TLS certificate and the uptime **percentage** derived from recorded checks. A separate history view reports 24-hour, 7-day and 30-day availability.

## Icons and favicon safety

Select emojis or icons from the Dashboard Icons catalog. Public website favicons can be suggested during host creation or bookmark import and fetched manually by an authenticated editor. There is **no scheduled favicon scan**. Downloads are limited to public DNS-based HTTP(S) websites; local domains, private IP destinations and unsafe redirects are blocked. Only validated PNG, ICO and WebP files are cached under `/data/favicon-cache`.

Setting `DASHBOARD_FAVICONS_ENABLED=false` prevents **new** downloads but does not erase previously cached icons. More details: [Secure favicon handling](SECURE_FAVICONS.md).

## Storage and privacy

The supplied Compose files persist `./site` and `./data`. Their contents can reveal internal URLs, service names, security settings and operational history. Keep these paths and `.env` outside public Git, and use [`defaults/config.json`](../defaults/config.json) only as a **sample** configuration. A dashboard export or automatic config backup is not a full backup of these runtime directories.

The editing interface requires authentication; the default dashboard view does not. Use private viewing and a trusted HTTPS reverse proxy where appropriate.

## Monitoring options (v4.3)

| Variable | Default | Purpose |
| --- | --- | --- |
| `DASHBOARD_UID` / `DASHBOARD_GID` | `1000` | User the container runs as; `./site` and `./data` must be writable by it. |
| `TRUST_PROXY` | `0` | Maximum trusted reverse-proxy hops; only used if the immediate peer is listed in `TRUSTED_PROXY_CIDRS`. |
| `TRUSTED_PROXY_CIDRS` | empty | Comma-separated trusted proxy IPv4/IPv6 addresses or CIDRs (e.g. `127.0.0.1/32,172.20.0.0/16`). Never trust arbitrary client networks. |
| `DASHBOARD_IMAGE` | `d0sn/dsdashboard:4.3.2` | Image used by `compose.hub.yaml`; set to a published version tag or immutable digest. |
| `STATUS_FAILURE_THRESHOLD` | `2` | Consecutive failed checks before an up service is shown offline (per-host override in Edit Mode). |
| `HISTORY_FLUSH_SECONDS` | `300` | How often history is written to disk. |
| `DASHBOARD_MONITOR` | `true` | `false` disables the built-in checker (use `check-services.sh` from an external scheduler). |
| `NOTIFY_WEBHOOK_URL` | – | POSTs JSON (`title`, `text`, `id`, `name`, `from`, `to`, `message`, `time`) on confirmed up/down changes. |
| `NOTIFY_NTFY_URL`, `NOTIFY_NTFY_TOKEN` | – | ntfy topic URL (and optional bearer token). |
| `NOTIFY_TELEGRAM_BOT_TOKEN`, `NOTIFY_TELEGRAM_CHAT_ID` | – | Telegram bot notifications. |
| `METRICS_TOKEN` | – | Enables `/metrics` (Prometheus), protected by `Authorization: Bearer <token>`. |
| `PUBLIC_STATUS_PAGE` | `false` | Serves a read-only `/status` page with names and states only (hidden while private view is on). |
| `DASHBOARD_ICON_ORIGIN` | `raw.githubusercontent.com/homarr-labs/dashboard-icons` at a pinned commit (4.3.1) | Origin of the Dashboard Icons catalog (`tree.json` + files). Previously jsDelivr `@main`; the default is now an immutable commit. Change it only to another pinned tag/commit or a mirror you control. |

Per-host options added in v4.3: **expected text** (HTTP response must contain it), **HTTP path with query** (`/health?full=1`), **follow redirects**, **allow self-signed certificate** (this host only), **TCP: verify TLS certificate** and **failures before offline**. The first run after startup only establishes a baseline and sends no notifications.

### Custom runtime paths

The API and monitor share `SITE_DIR` (default `/site`) and `DATA_DIR` (default `/data`). `CONFIG_PATH`, `STATUS_PATH`, `HISTORY_PATH` and `EVENTS_PATH` override individual files. Events default to `DATA_DIR/events.json` even when `HISTORY_PATH` is overridden. Ensure custom directories and override parents are writable by the container user and mounted when using a read-only root filesystem.

## Options added in 4.3.1

| Variable | Default | Purpose |
| --- | --- | --- |
| `COOKIE_SECURE` | `auto` | `auto`: the session cookie is `Secure` only when the request really arrived over HTTPS (direct TLS, or a trusted proxy - see `TRUST_PROXY`/`TRUSTED_PROXY_CIDRS` - whose last `X-Forwarded-Proto` is `https`). `true`: always Secure (plain-HTTP LAN logins will then not work). `false`: never. HSTS is sent per request under the same rule. |
| `STATUS_DEADLINE` | 3 x `STATUS_TIMEOUT` | Absolute wall-clock limit (seconds, 1-120) for one check including redirects, DNS and body. |
| `SSE_MAX_PER_CLIENT` | `5` | Live-update streams per client address (429 above it); the global limit is 50. |
| `DASHBOARD_SCRYPT_LOG2_N` | `17` | scrypt cost for **new** password hashes (14-18). N=2^17 needs about 128 MiB per hash; measured about 0.37 s on the 2-core build sandbox (a NAS CPU can be several times slower - lower the value if logins feel slow); hashes are computed one at a time, at most 8 login requests wait (503 `auth_busy` beyond that). Old 4.3.0 hashes still verify and are upgraded after the next successful login. |
| `NOTIFY_MAX_ATTEMPTS`, `NOTIFY_QUEUE_PATH` | `8`, `DATA_DIR/notify-queue.json` | Notification delivery queue (see UPDATING.md for semantics). |
| `MONITOR_LOCK_PATH` | `DATA_DIR/monitor.lock` | Cross-process monitor ownership lock. Must be on the same volume as `DATA_DIR`. |
| `UPDATE_BACKUP_KEEP` | `5` | Archives kept by `scripts/update.sh`. |

Per-host options added in 4.3.1: **Section** (move a host to another section without drag and drop), **follow redirects to another host** (`redirectCrossHost`) and **allow https-to-http redirects** (`redirectDowngrade`). Both are off by default.
