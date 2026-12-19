# DSdashboard

**Version 4.3.3 · Self-hosted service dashboard · Docker-ready**

A customizable homepage for services, infrastructure and bookmarks, with live availability checks, TLS certificate expiry, flexible layouts and password-protected editing.

![DSdashboard overview](docs/images/dashboard-overview.png)

*Illustrative dashboard mockup with sample services and monitoring data.*

## Features

- **Flexible sections:** freely adjustable widths, responsive cards, aligned rows and drag-and-drop ordering — including moving a card into an empty section.
- **Three independent sliders:** layout scale **25–150%**, hostname font size **80–180%** and status/info font size **80–180%**, saved per browser.
- **Service monitoring:** HTTP(S), TCP and ICMP checks, response time, TLS certificate expiry, maintenance mode and recorded uptime for 24 hours, 7 days and 30 days.
- **Search and favorites:** filter dashboard services, save favorites and switch between eight web search engines from the search-field icon.
- **Icons and bookmarks:** emojis, searchable Dashboard Icons, secure on-demand favicon fetching and drag-and-drop import of browser bookmarks.
- **Alerts and integrations:** retry threshold against false alarms, status-change log, webhook/ntfy/Telegram notifications, Prometheus `/metrics`, optional public status page and an installable PWA.
- **Protected Edit Mode:** centered host/section editors, configuration import/export, automatic and manual backups, restore, mobile preview and dark/light themes.

Service cards can show `59ms · TLS 89d · 100.0%` and **Online**. `TLS 89d` means **89 days until certificate expiry**; uptime on the card shows only the percentage. **Hide status** hides the entire per-card status and metrics line without stopping checks or removing the dashboard-wide summary.

## Requirements

- Docker Engine and the Docker Compose plugin (`docker compose`).
- An available host TCP port, 8080 by default.
- Writable persistent `site/` and `data/` directories.

## Install

Clone the repository and prepare a private `.env`:

```bash
git clone https://github.com/dosenthegit/dsdashboard.git
cd dsdashboard
cp env.example .env
nano .env
chmod 600 .env
```

Set `DASHBOARD_ADMIN_PASSWORD` to a **unique password of at least 16 characters** before the first start. Choose one deployment method:

| Method | Compose file | Use |
|---|---|---|
| Build from source | `compose.yaml` | Build the checked-out GitHub source locally. |
| Docker Hub image | `compose.hub.yaml` | Run the published versioned `d0sn/dsdashboard:<version>` image (default in the compose file) without building source. |

Both files use the same container name, host port and data directories. Run only one method for a deployment.

```bash
# Build from source
docker compose up -d --build

# Or use the published Docker Hub image
docker compose -f compose.hub.yaml up -d
```

The dashboard listens on `127.0.0.1:8080` by default (reverse proxy on the same host). To reach it directly over the LAN set `DASHBOARD_BIND_IP=0.0.0.0` in `.env`. The container runs as uid/gid 1000, so run `chown -R 1000:1000 site data` once. Open `http://127.0.0.1:8080` or your configured HTTPS reverse-proxy URL. The example deployments persist configuration and application data in `./site` and `./data`.

## Use

| Area | What you can do |
| --- | --- |
| **Dashboard** | View service status, uptime and TLS expiry; filter, search and open service links. |
| **Appearance** | Adjust layout, hostname text and status/info text independently; resize sections and adapt to mobile or ultrawide screens. |
| **Web search** | Click the search logo to select Google, Bing, DuckDuckGo, Yahoo, Brave, Ecosia, Startpage or Qwant; Enter opens results directly. |
| **Edit Mode** | Add, move or remove hosts and sections; import browser bookmarks; change checks and icons. |
| **Configuration & Backups** | Import/export configuration, create or inspect backups, restore and adjust security settings. |

![DSdashboard Edit Mode and configuration tools](docs/images/dashboard-edit-mode.png)

*Edit Mode with configuration, backup, restore, mobile preview and security tools.*

## Security and data

Viewing is open by default; **editing requires administrator authentication**. Optional private viewing is available in **Edit Mode → Security**. Use an HTTPS reverse proxy and appropriate firewall/VLAN restrictions rather than exposing the container directly to untrusted networks.

Website favicon fetching is **enabled by default**, restricted to authenticated editing actions and public websites, and **does not periodically scan** saved services. Set `DASHBOARD_FAVICONS_ENABLED=false` to stop new downloads. No passwords or other runtime secrets should be committed to Git; back up both `./site` and `./data` for complete recovery.

For deployment options, environment variables, security details, backups and troubleshooting, use the guides below.

---

[Operations](docs/OPERATIONS.md) · [Configuration](docs/CONFIGURATION.md) · [Changelog](CHANGELOG.md) · [Docker Hub](https://hub.docker.com/r/d0sn/dsdashboard)

### Reverse proxy and image version

For reverse proxy deployments, set `TRUST_PROXY=1` and `TRUSTED_PROXY_CIDRS` to the proxy source IP or narrow CIDR range (for example `172.20.0.5/32`). Forwarded client addresses are ignored unless the direct connection comes from a trusted proxy. Do not trust all networks. `compose.hub.yaml` defaults to the versioned `d0sn/dsdashboard:4.3.3` image; the 4.3.3 tag only exists after publication - confirm it before deploying or override `DASHBOARD_IMAGE` with a known published tag or digest before deploying. The Dockerfile defaults to Node 24 Alpine for local builds. CI resolves official Alpine candidates to immutable digests.

## What is new in 4.3.3

Version 4.3.3 hardens concurrent authentication, bounds sessions, improves oversized request handling and serializes publication. It ranks Alpine images by vulnerability severity and creates GitHub Releases after successful tagged publication. It retains the reliability and security improvements introduced in 4.3.1: revision-checked configuration saves (no lost updates between browsers, tabs or restore), one monitor owner per data directory, bounded and persistent notifications, an uptime history that no longer counts maintenance/unknown as downtime, hardened icon proxy, session-aware live streams, asynchronous versioned password hashing, a redirect policy for checks, and consistent backup/restore scripts. See [CHANGELOG.md](CHANGELOG.md) and the upgrade notes in [docs/UPDATING.md](docs/UPDATING.md).

### Release verification

The CI release candidate is built once for amd64 and arm64. CI compares Node 24 and 26 candidates using the current official stable Alpine tags. Both platforms must pass smoke tests and scan identity checks. All vulnerability severities are reported, including fixable findings; CVE counts do not block publication. Eligible candidates are ranked lexicographically by counts of CRITICAL, HIGH, MEDIUM, LOW and UNKNOWN findings across both platforms, then newest Node major. CRITICAL and HIGH findings produce warnings. No eligible candidate means no publication. See [updating and rollback](docs/UPDATING.md).
