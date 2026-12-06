# DSdashboard

**A self-hosted dashboard for services, infrastructure and bookmarks.**  
Docker-ready | v4.2.12

Organize services in flexible sections, monitor availability and TLS certificate expiry, and manage everything through a password-protected editing interface.

![DSdashboard overview](docs/images/dashboard-overview.png)

*Dashboard mockup with example services and monitoring data.*

## Features

- **Flexible layout:** freely resizable sections, aligned service cards, drag-and-drop ordering, responsive mobile-to-ultrawide design and dark/light themes.
- **Three independent sliders:** Layout scale (25-150%), Hostname font size (80-180%) and Status/info font size (80-180%); preferences are saved per browser.
- **Service monitoring:** HTTP(S), TCP and ICMP checks, response times, TLS expiry warnings, maintenance mode and recorded uptime for 24 hours, 7 days and 30 days.
- **Search and favorites:** filter services, save favorites and switch between Google, Bing, DuckDuckGo, Yahoo, Brave Search, Ecosia, Startpage and Qwant directly from the top search field.
- **Icons and bookmarks:** emojis, searchable Dashboard Icons, secure website favicon discovery and drag-and-drop import of browser bookmarks.
- **Protected editing and recovery:** centered editing dialogs, optional private viewing, configuration import/export, automatic backups and restore.

### Service cards and appearance

The header shows total services, Online, Offline, 24-hour uptime and a summary line with warnings, maintenance and **Last check**. A card can display its name, description, status and metrics, for example:

```text
Proxmox Backup Server
Backup Server
66ms | TLS 89d | 100.0% /24h
Online
```

`TLS 89d` means **89 days until the certificate expires**, not the TLS protocol version. Uptime is calculated from recorded checks. Use **Hide status** to hide the status indicator, response time, TLS and uptime on cards without disabling monitoring or the dashboard-wide summary.

Choose the three layout/text scales independently; changing device or window size does not rewrite saved section widths. Search-engine selection and appearance preferences are stored locally in the browser. Press **Enter** in the top search field to open results from the selected engine in a new tab; click its logo to change providers.

## Edit Mode

Sign in to add or edit services and sections, resize or reorder them, and drag browser bookmarks directly into a section. Imported links are reviewed before saving; the favicon can be suggested for a public website, or fetched manually.

![DSdashboard Edit Mode and backup tools](docs/images/dashboard-edit-mode.png)

*Edit Mode: import/export, backups, restore, mobile preview and security settings.*

Automatic configuration backups are created before saves and restores (up to 100 retained by default). You can also create a backup, preview it, restore one or export `config.json`.

**Favicons** are enabled by default but fetched only during editing or when you click **Fetch site favicon**; there is **no periodic website scan**. Downloads are restricted to public websites and validated PNG/ICO/WebP images, then cached in `/data/favicon-cache/`. Set `DASHBOARD_FAVICONS_ENABLED=false` to disable new downloads. Existing cached icons can still display.

## Installation

**Requirements:** Docker Engine and Docker Compose.

```bash
git clone https://github.com/dosenthegit/dsdashboard.git
cd dsdashboard
cp env.example .env
nano .env            # Set DASHBOARD_ADMIN_PASSWORD (16+ characters)
chmod 600 .env
```

Choose **one** deployment method:

```bash
# Build the image from this repository
docker compose up -d --build

# OR use the image published on Docker Hub
# docker compose -f compose.hub.yaml up -d
```

Open `http://YOUR-SERVER-IP:8080` or your configured HTTPS reverse-proxy URL. The Docker Hub Compose uses `d0sn/dsdashboard:latest`; `latest` can change, so pin a known tag when reproducibility matters.

### Important settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `DASHBOARD_ADMIN_PASSWORD` | Required on first start | Initial password, at least 16 characters |
| `DASHBOARD_PORT` | `8080` | Published port |
| `DASHBOARD_BIND_IP` | `0.0.0.0` | Interface for the published port |
| `COOKIE_SECURE` | `false` | Set to `true` when the browser always connects via HTTPS |
| `DASHBOARD_PRIVATE_VIEW` | `false` | First-run default for requiring login to view |
| `DASHBOARD_FAVICONS_ENABLED` | `true` | Set to `false` to disable new favicon downloads |
| `STATUS_INTERVAL` | `60` | Seconds between monitoring cycles |
| `BACKUP_MAX_FILES` | `100` | Number of retained configuration backups |

See [`env.example`](env.example) for all settings, including monitoring timeouts, TLS verification and session lifetime. Once initialized, change the administrator password and private-view setting through **Edit Mode > Security**; changing `.env` alone does not replace saved security settings.

## Data, backup and security

- **`/site`** stores your dashboard configuration and current service status.
- **`/data`** stores security settings, monitoring history, backups and cached icons/favicons.
- The included Compose files persist both directories. Back up **both**, plus your securely stored `.env`, for full recovery; exporting `config.json` alone does not include cached images or security settings.
- Viewing is open by default; **editing always requires login**. Enable private viewing if service names and URLs must not be visible to other users.
- Use a trusted HTTPS reverse proxy and appropriate firewall/VLAN restrictions. Do not expose runtime data or `.env` through Git. More details: [Secure favicon handling](docs/SECURE_FAVICONS.md).

## Useful commands

```bash
docker compose ps
docker compose logs -f
docker exec dsdashboard /app/check-services.sh
npm run check && npm test
```

## License

See [LICENSE](LICENSE).
