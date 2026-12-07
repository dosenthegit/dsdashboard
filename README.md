# DSdashboard

**Self-hosted service dashboard | Version 4.2.14 | Docker-ready**

DSdashboard brings your services, bookmarks and infrastructure into one customizable dashboard. Organize cards into freely resizable sections, see service availability and certificate expiry at a glance, and manage everything through a password-protected editing interface.

![DSdashboard overview with Security, Media, Infrastructure and Tools & Community sections](docs/images/dashboard-overview.png)

*Illustrative dashboard mockup with example services and sample monitoring data; the layout demonstrates three side-by-side sections and a full-width section below.*

## Features

- **Flexible dashboard:** arrange multiple sections on one row, resize them continuously by dragging, reorder sections and cards, and use colored section headings.
- **Consistent card layout:** sections on the same row share a common bottom edge, corresponding service-card rows align, and service cards expand to use available horizontal space.
- **Monitoring and history:** HTTP(S), TCP and ICMP checks; response-time warnings; TLS certificate expiration warnings; maintenance mode; and measured availability over 24 hours, 7 days and 30 days.
- **Find what you need:** selectable web search (Google, Bing, DuckDuckGo, Yahoo, Brave Search, Ecosia, Startpage, Qwant), dashboard search (`Ctrl+K` or `/`), status filters, browser-saved favorites, and three independent sliders: **Layout scale** (25–150%), **Hostname font size** (80–180%) and **Status/info font size** (80–180%).
- **Icons:** built-in emojis, searchable Dashboard Icons, and secure on-demand website favicon discovery with local caching.
- **Fast editing:** a centered Add Host / Edit Section / Add Section dialog, drag-and-drop reordering (including moving cards to empty sections), and direct import of browser bookmarks or web links into a section.
- **Recovery tools:** automatic configuration backups, manual backup creation, import/export, backup previews and restore.
- **Access controls:** authenticated editing, optional private viewing, CSRF protection, session management, login rate limiting and scrypt password hashes.
- **Responsive interface:** automatically adapts spacing, text, icons, cards and controls to phone, tablet, desktop and ultrawide viewports, including browser zoom and rotation; dark/light themes and a mobile preview in Edit Mode.

## Web search engine selector

Click the search engine logo at the left of the top search field to switch instantly between **Google, Bing, DuckDuckGo, Yahoo, Brave Search, Ecosia, Startpage and Qwant**. Type your query and press Enter to open that engine's search results in a new tab. DSdashboard constructs a complete, URL-encoded search address for the selected provider instead of opening its homepage; no search terms are sent to the DSdashboard server. A provider may independently require a consent or anti-bot check. The choice is saved **in your browser** and persists when you reopen the dashboard, independently of dashboard layout or host settings. In **Edit Mode**, a subtle hint appears to the left of the search field on desktop (above the field on phones), reminding editors that the logo is clickable. Keyboard users can move through the engine menu with arrow keys and close it with Escape.

The status-summary line below the four overview tiles includes **Warning**, **Unknown**, **Maintenance**, recorded-uptime context and **Last check** (the timestamp of the most recent monitoring cycle). No duplicate dashboard footer appears at the bottom of the page.

## Dashboard view

The header shows the **total number of services**, **Online**, **Offline** and **24-hour uptime**. Status filters, Favorites, three independent layout and typography sliders, and a service search field help you focus on the services you need.

Each service card can show its icon, title, description, link, current status, response time and available monitoring information. For example:

```text
Proxmox Backup Server
Backup Server
66ms · TLS 89d · 100.0%
● Online
```

- `66ms` is the last recorded response time.
- `TLS 89d` means **89 days remain until the HTTPS certificate expires**; it is not the TLS protocol version.
- `100.0%` is availability calculated from recorded checks over the past 24 hours, when history data is available. The card displays only the percentage; the dashboard-wide **Uptime (24h)** heading and history period labels remain unchanged.
- A card's history control opens more detail, including a 24-hour timeline and availability summaries.

The dashboard supports these service states: **Online**, **Warning**, **Offline**, **Unknown** and **Maintenance**. An unavailable or not-yet-checked service is not automatically treated as Online.

### Layout and sections

In **Edit Mode**, use the resize handle on the side of a section to set its width freely, or enter a percentage (including decimals) in **Edit Section**. Multiple smaller sections can sit side by side; a full-width section can span the row below. The layout wraps automatically as space runs out, and narrow/mobile screens display sections at full width. Viewport changes and browser zoom automatically recalculate section gaps without changing their saved percentages, so switching devices does not overwrite your desktop layout. Card typography, spacing and minimum widths grow on wide screens to maintain readability; on phones, controls reflow and service cards use one column.

Service cards use the full available width within their own section. Their rows and heights stay visually aligned across adjacent sections; a section containing fewer cards can retain empty space at the bottom instead of stretching its cards vertically.

The appearance controls work independently and update immediately:

| Control | Range | Effect |
| --- | --- | --- |
| **Layout scale** | 25–150% | Card width, height, icon size and spacing; its minimum creates extra-dense layouts without changing section widths. |
| **Hostname font size** | 80–180% (default 130%) | Only the service title/hostname on each card. |
| **Status/info font size** | 80–180% (default 130%) | Description, response time, TLS expiry, uptime and Online/Offline/Warning status text. |

Text controls do not resize icons, action buttons or section headings. All three preferences are saved **per browser** in `localStorage`, not in `config.json`; each device can have its own settings without overwriting the dashboard's configured section widths. When upgrading from a single Font size preference, its current value becomes the initial value for both text sliders so existing cards keep their appearance; thereafter the two font sizes can be changed and saved independently.

**Hide status** removes the Online/Offline/Warning label and dot, response time, TLS certificate expiry and 24-hour uptime from each service card. It keeps card links and the separate dashboard-wide summary available. The Hide status preference is also saved per browser.

## Edit Mode and configuration tools

Editing requires an administrator login. Open **Edit Mode** to create, change, remove and reorder services and sections. Add Host, Edit Section and Add Section open in a centered dialog without changing the dashboard's usable width.

![DSdashboard Edit Mode showing import, export, backups, restore, functions and security controls](docs/images/dashboard-edit-mode.png)

*Actual Edit Mode screenshot: configuration import/export, automatic backups, restore controls, feature overview, notifications, mobile preview and security settings.*

The management area includes:

| Tool | What it does |
| --- | --- |
| **Import Configuration** | Load a dashboard configuration file with validation. |
| **Export Configuration** | Download the current `config.json`. |
| **Backup (Auto)** | Review saved backups or create a manual backup. |
| **Restore Configuration** | Restore a saved backup or a local configuration file, with a preview and confirmation. |
| **Functions** | Quick overview of editing, backup, icons, preview and theme capabilities. |
| **Mobile Preview** | Preview the dashboard in a phone-sized layout. |
| **Security (Edit Mode)** | Change the admin password, private-view setting and session timeout. |

### Add a browser bookmark

1. Log in to **Edit Mode**.
2. Drag a bookmark, address-bar URL or web link into the intended section.
3. Review the **Add Bookmark** dialog: name, URL, destination, icon and optional health-check settings.
4. Confirm to save; duplicate URLs are flagged before you proceed.

Only `http://` and `https://` bookmarks are accepted. A dropped link is **not saved until you confirm**. Browser support for dragging directly from the bookmarks bar varies.

## Health checks and availability

Configure checks per service when adding or editing a host:

| Check type | Behavior |
| --- | --- |
| **Auto** | HTTP(S) check for web URLs; otherwise ICMP ping. |
| **HTTP(S)** | Requests the configured URL or optional health path; by default HTTP `200`-`399` counts as reachable. |
| **TCP** | Tests connectivity to a chosen TCP port. |
| **ICMP** | Tests whether the host responds to ping. |

Additional options include an exact expected HTTP status code, a slow-response warning threshold, a TLS-expiry warning threshold (default **30 days**) and maintenance mode to pause monitoring for a service. A specific expected HTTP status can be set when appropriate, including for a protected health endpoint.

Health checks run periodically in the container, and the application records hourly summaries for approximately **31 days**. The UI provides availability summaries for **24 hours, 7 days and 30 days** and a 24-hour history view. Measurements represent recorded checks, not a guarantee of continuous availability between checks.

## Icons and favicons

Choose an **emoji** or search the [Dashboard Icons](https://dashboardicons.com/) catalog for a service or section. Icon assets are cached on the server when fetched and can remain available when the upstream provider is temporarily unreachable.

**Website favicon discovery is enabled by default.** In authenticated Edit Mode, DSdashboard can suggest a favicon when you add a public web URL or import a bookmark; you can also click **Fetch site favicon** for an existing host. Manually chosen icons are not silently replaced. Favicon discovery **does not continually scan your saved services**.

For safety, favicon downloads:

- Require an authenticated editor and CSRF validation.
- Accept public DNS-based HTTP(S) websites only; internal addresses, local domains and raw IPs are blocked.
- Validate resolved IPs and redirects, prevent private-network redirects and DNS-rebinding connections, and enforce HTTPS certificate verification.
- Limit response sizes, request duration, redirects and concurrent requests.
- Accept only validated **PNG, ICO and WebP** image files; remote SVG is not saved as a website favicon.
- Store accepted icons in `/data/favicon-cache/` and serve them locally rather than embedding third-party image URLs.

To turn off new website favicon downloads, set the following environment variable and recreate the container:

```dotenv
DASHBOARD_FAVICONS_ENABLED=false
```

Previously cached favicons can still display. Websites on an internal VLAN or private address must use an emoji or Dashboard Icon instead.

## Installation

**Requirements:** Docker Engine, the Docker Compose plugin and writable persistent directories for `/site` and `/data`.

### Build from source

```bash
git clone https://github.com/dosenthegit/dsdashboard.git
cd dsdashboard
cp env.example .env
nano .env
chmod 600 .env
docker compose up -d --build
```

Before starting, set a **unique administrator password of at least 16 characters** in `.env`:

```dotenv
DASHBOARD_ADMIN_PASSWORD=replace-with-a-long-unique-password
```

Open `http://YOUR-SERVER-IP:8080` or your configured HTTPS reverse-proxy address.

### Use the published Docker image

From a directory containing this repository's `compose.hub.yaml` and `env.example`:

```bash
cp env.example .env
nano .env
chmod 600 .env
docker compose -f compose.hub.yaml up -d
```

The published-image Compose file uses `d0sn/dsdashboard:latest`. Verify the published image tag/version you intend to run; the `latest` tag can change independently of your local source checkout. **Use one deployment method at a time**, since both example Compose files use the same container name and port.

### Environment settings

| Variable | Default | Description |
| --- | --- | --- |
| `DASHBOARD_ADMIN_PASSWORD` | **Required** | First-run administrator password, minimum 16 characters. |
| `DASHBOARD_BIND_IP` | `0.0.0.0` | Host interface for the published Docker port. |
| `DASHBOARD_PORT` | `8080` | Host-side HTTP port. |
| `TZ` | `Europe/Stockholm` | Container timezone in the supplied Compose files. |
| `SESSION_TIMEOUT_MINUTES` | `30` | Initial session timeout in minutes. |
| `COOKIE_SECURE` | `false` | Set `true` when accessing the dashboard exclusively over HTTPS. |
| `DASHBOARD_PRIVATE_VIEW` | `false` | Initial setting for whether viewing requires login. |
| `STATUS_INTERVAL` | `60` | Seconds between health-check runs. |
| `STATUS_TIMEOUT` | `5` | Health-check timeout in seconds. |
| `STATUS_INSECURE_TLS` | `false` | Disables TLS verification for monitored HTTPS health checks when set to `true`; avoid unless necessary. |
| `DASHBOARD_FAVICONS_ENABLED` | `true` | Allows authenticated editors to fetch public website favicons; set `false` to disable. |
| `BACKUP_MAX_FILES` | `100` | Maximum retained configuration backups, clamped to 5-1000. |

The initial administrator password is stored as a salted scrypt hash in `/data/security.json`; **changing the `.env` value later does not change the existing password**. Change it in **Security (Edit Mode)** instead. Security settings stored in `/data/security.json` take precedence over first-run defaults.

## Persistent data and backups

| Container location | Contents |
| --- | --- |
| `/site/config.json` | Sections, services and dashboard configuration. |
| `/site/status.json` | Current monitoring results. |
| `/data/security.json` | Admin password hash and security preferences. |
| `/data/backups/` | Saved configuration snapshots. |
| `/data/status-history.json` | Monitoring history and uptime aggregates. |
| `/data/icon-cache/` | Downloaded Dashboard Icons and icon catalog cache. |
| `/data/favicon-cache/` | Downloaded website favicons. |

The Compose files persist `/site` and `/data` using bind mounts, so normal container recreation does not erase them. The web app's frontend files are served from **`/app/public/` in the Docker image**, not from runtime `/site` files.

DSdashboard creates automatic configuration backups before relevant changes and restorations; backups can also be created manually. Use **View Backups** to inspect and restore saved snapshots. Configuration backups contain icon references, **not the cached favicon image files**: for a complete disaster-recovery backup, save both the `/site` and `/data` directories, along with your deployment `.env` file stored securely.

## Security and network deployment

Viewing the dashboard is open by default, while **editing always requires authentication**. You can require login for viewing under **Security (Edit Mode)**. Administrative changes use authenticated sessions and CSRF protection; passwords are hashed, and login attempts are rate-limited.

Keep your runtime `/site/config.json`, `/site/status.json`, `/data` directory and `.env` file **out of the public Git repository**; a safe example is supplied in `defaults/config.json`, and missing runtime files are initialized by the application.

Use DSdashboard behind a trusted **HTTPS reverse proxy** with appropriate VLAN and firewall restrictions. If every browser connection uses HTTPS, set `COOKIE_SECURE=true`. Avoid exposing the container port directly to untrusted networks; when the reverse proxy is on the same host, `DASHBOARD_BIND_IP=127.0.0.1` can limit direct access. Keep outbound firewall restrictions in place even with the favicon safety checks.

The `STATUS_INSECURE_TLS` option affects **HTTPS monitoring checks**; it does **not** disable certificate validation for website favicon downloads.

## Useful commands

```bash
# Container health and logs
docker compose ps
docker compose logs -f

# Run a health-check cycle immediately
docker exec dsdashboard /app/check-services.sh

# Inspect current status data
docker exec dsdashboard cat /site/status.json

# Run source-code and API tests
npm run check
npm test

# Optional Chromium UI tests (requires Chrome/Chromium)
npm run test:browser:offline
```

The repository's GitHub Actions workflow runs application checks before publishing multi-architecture Docker images. Publishing an image does not automatically redeploy your running dashboard.

## License

See [LICENSE](LICENSE) for licensing details.
