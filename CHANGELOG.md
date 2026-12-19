# Changelog

## 4.3.3

- Prevent stale password authentication and concurrent password changes; reserve login attempts before verification and cap active sessions at 256.
- Reject oversized requests without prematurely closing the connection.
- Rank verified Alpine candidates by CRITICAL, HIGH, MEDIUM, LOW and UNKNOWN counts, in that order, then newest Node major.
- Serialize registry publication and create GitHub Releases after verified tagged publication.

## 4.3.2 — release candidate

- Fix clean-checkout Compose validation with a temporary protected `.env` and missing-password checks.
- Upgrade Alpine packages and remove unused global package managers from the runtime filesystem.
- Build an OCI candidate once, smoke-test both architectures and require Trivy gates before digest-preserving promotion.
- Extend smoke checks for non-root, read-only runtime and ICMP.
- Limit CI compatibility tests to Node 24 and 26, with browser and latency tests on Node 24. Compare only the current official Node 24 and 26 Alpine tags for both architectures; select the eligible candidate with the fewest remaining findings, preferring the newest Node major on ties.
- Remove the hard-coded BusyBox minimum version; report all findings without a CVE blocking threshold; warn on CRITICAL and HIGH findings.


## V4.3.1 - Release candidate (not tagged, not published)

Implements the cross-review findings F01-F15, N01-N16 and C01-C07. See `docs/UPDATING.md` ("Upgrading from 4.3.0 ... to 4.3.1") for behaviour changes.

Data integrity
- Revision-checked configuration saves (`baseRevision`/`If-Match`, 409/428), serialized saves, idempotent `saveId`, backups only after the precondition passed, atomic writes with fsync, corrupt config/history/events/status/queue files moved aside, strict UTF-8 request bodies with a hard size limit.
- Frontend: serialized save queue, conflict dialog without silent overwrite, recovery after a lost response, ID-based edits, host Section selector (keyboard alternative to drag and drop), modal focus handling, light-theme status contrast, service-worker cache v2.

Monitoring
- Rewritten checker: cross-process lock, serialized runs with a coalescing queue, absolute per-check deadline, redirect policy (hops, loops, cross-host/downgrade opt-in), explicit state machine with baseline, deterministic event ids, publication order events -> notifications -> history -> status.json, stale results of changed or removed hosts discarded, uptime with coverage, persistent at-least-once notification queue with backoff.
- `POST /api/monitor/run`, `GET`/`HEAD /api/health` with problem list, richer `/metrics` (grouped families, escaped labels, series cap).

Security
- Async versioned scrypt with bounded concurrency and upgrade after login; IPv6 /64-aware login limiter with bounded memory; `COOKIE_SECURE=auto`; logout CSRF; live streams limited and closed on session end; sanitized logs; sanitized error payloads; icon service with catalog gating, size/time limits, validation, bounded cache and a pinned catalog commit; config backups `0600`.

Operations
- `scripts/update.sh`/`restore.sh` (consistent verified archive, no automatic rollback), `scripts/docker-smoke.sh`, SHA-pinned CI actions, Node 20/22/24/26 matrix, compose validation, shellcheck, Trivy and arm64 smoke job, `npm run test:a11y`, `npm run test:perf`.
- Removed the duplicate root files `APPLY_INSTRUCTIONS.md` and `DOCKERHUB-SETUP.md` (identical copies remain in `docs/internal/`).

## V4.3.0 review fixes (no version bump)

- Unified API and monitor runtime paths; custom `SITE_DIR` and `DATA_DIR` now apply to both, with explicit file overrides taking precedence. Added regression coverage for file placement and API visibility.

- HTTP expected-text checks now reject truncated, errored or oversized responses instead of potentially accepting partial content.
- Reverse-proxy forwarded addresses are only trusted from explicitly configured `TRUSTED_PROXY_CIDRS`, with IPv4/IPv6 CIDR support.
- Added regression tests for truncated HTTP responses and forged forwarding headers.
- Pinned the Node base image to a specific patch/Alpine tag and switched the Hub compose default from `latest` to a versioned image tag (publication must be confirmed before deployment).
- Updated configuration and upgrade documentation.


## V4.3.0 - Hardening, notifications and built-in monitoring

**Upgrade note (breaking defaults):** the container now runs as an unprivileged user (uid/gid 1000), binds to `127.0.0.1` by default and uses a read-only root filesystem. Before updating run `chown -R 1000:1000 site data` (or set `DASHBOARD_UID=0` / `DASHBOARD_GID=0` to keep the old behavior) and set `DASHBOARD_BIND_IP=0.0.0.0` if you reach the dashboard directly over the LAN. New passwords must be at least 16 characters (same rule as the first start).

Security
- Run as `USER node`; compose adds `read_only`, `cap_drop: ALL`, `no-new-privileges` and a ping sysctl. Removed `bash`, `curl` and `jq` from the image.
- `TRUST_PROXY=<hops>` makes login throttling use the client IP added by your reverse proxy (right-most `X-Forwarded-For` entry, never a forgeable left-most one); a network-wide failed-login ceiling is added.
- Changing the password signs out all other sessions. CSRF tokens are compared in constant time. HSTS header when `COOKIE_SECURE=true`. Malformed URL encoding returns 400 instead of 500. A missing or corrupt `security.json` now gives a clear error.
- Structured JSON audit log (login, throttling, configuration save/restore, backup delete, password change) on stdout.
- Icon catalog origin configurable (`DASHBOARD_ICON_ORIGIN`) so it can be pinned to a commit.

Monitoring
- The checker now runs inside the server process (no new Node process every minute, runs never overlap). `check-services.sh` still forces a manual cycle.
- Retry threshold (`STATUS_FAILURE_THRESHOLD`, default 2, per-host override) prevents one failed probe from showing a service as offline.
- New per-host options: expected response text, HTTP path with `?query`, follow redirects, per-host self-signed certificates, TLS certificate check for TCP ports (IMAPS, SMTPS, ...).
- HTTP checks without text matching discard the body after the headers.
- Slow/expiring-certificate warnings now count as available in uptime percentages.
- Status-change event log (`/data/events.json`, `/api/incidents`) shown in the UI; notifications via webhook, ntfy or Telegram.
- History is kept in memory and written to disk every `HISTORY_FLUSH_SECONDS` (default 300) to reduce flash wear.
- `/api/health` now returns 503 when the checker has stopped; `/api/version` added.

Integrations and UI
- Optional Prometheus endpoint `/metrics` (bearer token) and optional read-only public `/status` page (names and states only).
- Server-Sent Events (`/api/stream`) update the dashboard immediately after each check; polling pauses while the tab is hidden.
- Installable PWA (manifest + shell-only service worker; API data is never cached). Visible stale-data warning, "Problems first" ordering, reduced-motion support.

Performance and housekeeping
- Static files get ETag revalidation and brotli/gzip compression; the security configuration is cached by file mtime.
- Graceful shutdown on SIGTERM/SIGINT (flushes history). Backups are not duplicated when the configuration did not change.
- `schemaVersion` added to `config.json`. CI workflow runs checks and tests before publishing; Dependabot for Actions and Docker. `.editorconfig` added; working notes moved to `docs/internal/`.
- New tests for monitoring, notifications, API features and an XSS guard for `innerHTML` templates.

## V4.2.14 - Drag and drop into empty sections

- Fix moving an existing host card into a newly created empty section in Edit Mode.
- Accept internal host drops across the whole section, not just an occupied services grid.
- Add a visible 76px drop target in empty sections and avoid event bubbling into bookmark import handlers.
- Add Chromium regression tests for dropping on both empty section and empty grid, verifying persistence and unchanged bookmark import behavior.
- No changes to data format, monitoring, UI scaling or existing baseline functionality.

## V4.2.13 - Simplified uptime metrics on service cards

- Display recorded 24-hour availability on service cards as a percentage only (for example `100.0%`, without `/24h`).
- Keep the dashboard-wide **Uptime (24h)** label, 24-hour availability calculation, summary text and detailed 24h/7d/30d history unchanged.
- Update the README example and Chromium regression coverage; preserve all other behavior and configuration.

## V4.2.12 - Direct search-result navigation

- Fixes web search behavior when a non-Google provider opens its homepage instead of showing the requested results: pressing Enter now constructs and opens an explicit results URL with the correct provider-specific query parameter.
- Uses URLSearchParams for encoding special characters and Swedish text; explicitly selects web search on DuckDuckGo and Qwant.
- Positions the Edit Mode tip to the left of the web search field on desktop and just above it on narrow screens, without reducing the mobile input width.
- Keeps the existing eight providers, keyboard menu, local engine preference, separate font sliders and responsive layout unchanged.
- Adds Chromium regression coverage for all eight providers' full submitted URLs, blank queries, and encoded search terms.

## V4.2.11 – Independent hostname and status/info font sizes

- Add a dedicated **Hostname font size** slider (80–180%) to control only service-card names, independent of status/info typography and layout scale.
- Rename the existing Font size slider to **Status/info font size** (80–180%); it adjusts descriptions, response times, TLS expiry, uptime and status labels without changing hostnames.
- Keep **Layout scale** (25–150%) separate for card geometry, icons and spacing. All three controls update immediately and realign card rows.
- Preserve existing font preferences: the old `dashboard-card-font-size` value remains the status/info value and seeds the new hostname preference, which is independently stored under `dashboard-hostname-font-size` when needed.
- Preserve dashboard configuration, responsive section layout, search engine selector, favicon safeguards, Hide status, security controls, README images and Docker volumes.
- Extend Chromium regressions to verify that each slider changes only its intended elements, including combinations on mobile/desktop/ultrawide screens.

## V4.2.10 – Search Engine Selector & Summary Layout

- Select Google, Bing, DuckDuckGo, Yahoo, Brave Search, Ecosia, Startpage or Qwant by clicking the top search logo, without entering Edit Mode.
- Search engine changes immediately and persists as a local browser preference; the query remains in the field when changing providers, and searches open in a new tab.
- A small search-engine tip is visible only in Edit Mode; the menu supports keyboard navigation and stays within the dashboard frontend.
- Move Last check into the Warning / Unknown / Maintenance summary line and remove the bottom Dashboard footer.
- Preserve all V4.2.9 baseline features, layout/typography preferences, secure favicon handling, health monitoring and backup functionality.


## 4.2.9 – Independent card font size slider

- Add a dedicated **Font size** slider (80–180%, default 130%) beside Layout scale.
- Increase service-card title, description, response time, TLS-expiry, uptime and status text by default for readability.
- Separate text sizing from the **25–150%** Layout scale so compact cards can still use readable fonts; icon sizing and card spacing remain controlled by Layout scale.
- Extend the layout slider minimum from 50% to **25%**, including CSS grid column floors, card minimum height and compact-mode edit controls (not just the HTML input range). Values at 50–150% retain their existing behavior.
- Apply changes instantly, persist the font size per browser in `localStorage`, and preserve existing layout preferences and `config.json`.
- Recalculate cross-section card-row alignment after changing fonts; retain Hide status, responsive layouts and all existing features.
- Extend UI regression coverage for font size range, independence, persistence, mobile/desktop layouts, overflow and Hide status.

## 4.2.8 – Continuous layout scale

- Replaced Compact / Normal / Large with a live **Layout scale** slider (50–150%, 1% increments), with a true minimum smaller than Compact.
- Scale service-card dimensions, typography, icon slots, gaps and action controls without changing the responsive section configuration.
- Save the setting locally per browser and migrate previously saved layout modes automatically.
- Keep single-column mobile cards, section percentages, auto-fit expansion and shared card-row height alignment.
- Expanded browser regressions to verify that 50% cards are smaller than former Compact (75%), live slider movement, persistence, legacy migration and responsive extremes.
- **Hide status** now hides status labels/dots, response time, TLS expiry and 24-hour uptime on service cards, neutralizes status-colored card borders and recalculates aligned card rows; dashboard-wide totals remain visible.


## 4.2.7 — Adaptive responsive interface

- Scale section padding, service card minimum widths, typography, icons and spacing with the active viewport.
- Preserve the continuous percentage-based section layout and align card rows on screens that display sections side by side.
- Recalculate section width gap corrections after resizing, zoom, orientation changes and dashboard container width changes without changing saved config values.
- Reflow search, filters, summary cards, controls and centered editor dialogs on tablets and phones.
- Respect reduced-motion preferences.
- Keep all monitoring, favicon, bookmark, editing, import/export and backup behavior unchanged.

## 4.2.6 — Safe favicon downloads enabled by default (2026-11-29)

- Favicon discovery is enabled when `DASHBOARD_FAVICONS_ENABLED` is omitted; set `DASHBOARD_FAVICONS_ENABLED=false` to disable it entirely.
- Only the default changes. The 4.2.5 admin-only, CSRF, DNS/SSRF, TLS, redirect, image validation, resource limits and local caching controls are preserved unchanged.
- Unknown flag values fail closed (disabled). No background crawling or requests from anonymous viewers; favicon discovery remains associated with authenticated editing.
- The Dockhand test Compose demonstrates the default without setting the flag and includes an opt-out example.
- Added tests verifying implicit enablement, explicit disablement and invalid-value behavior. No section/card layout, configuration format or new volume changes.

## 4.2.5 — Safe optional website favicons (2026-11-29)

- Builds strictly on the verified V4.2.4 baseline; no changes to section sizing, card layout, status or bookmark data model.
- New server-side favicon discovery and local content-addressed cache (`/data/favicon-cache`); only PNG, ICO and WebP are accepted.
- Automatic favicon suggestion for browser bookmark drops and manual Add Host URL changes; a **Fetch site favicon** action is available on host forms, and manual selections are respected.
- Fetch endpoint is administrator-only, CSRF protected, rate limited and **off by default**. The V4.2.5 Dockhand test Compose opts in explicitly.
- Public-DNS-only outbound fetches with DNS pinning, per-hop redirect revalidation, HTTPS certificate verification and strict time/size/concurrency limits. Private, local and reserved addresses, custom ports, credentials and SVG are refused.
- New security, caching and UI regression tests; no new Docker privileges or volumes.

## 4.2.4 — Fluid service-card widths restored (2026-11-29)

- Fix regression introduced in 4.2.3: empty CSS grid columns no longer reserve space next to a few service cards in a wide section.
- Use CSS Grid `auto-fit` for Normal, Compact and Large layouts so one card fills its section, two cards share the full available width, and larger groups distribute across responsive columns.
- Keep 4.2.3 shared card-row heights and section/border alignment with 6 versus 7 cards on the same dashboard row, without stretching card heights to fill empty vertical section space.
- Allow narrow user-resized sections in Large/Compact layout without a fixed minimum grid column causing horizontal overflow.
- Add Chromium pixel-layout regressions for sparse vs filled grids, full-width cards, 6/7 cards, and all layout modes.
- Preserve all existing config fields, volume mounts, Docker healthchecks and backend APIs.

## 4.2.3 — Aligned service-card rows across sections (2026-11-29)

- Align **all service card heights** across sections sharing the same visual row, even when one section has six cards and another has seven. Both the icons and footers keep matching horizontal baselines in Normal, Compact and Large modes.
- Recalculate shared row heights from each card's natural content after resizing, filtering, status updates or entering/leaving Edit Mode. Long descriptions or wrapped metrics determine a safe shared height without clipping content.
- Retain empty space at the bottom of a section with fewer cards, rather than stretching its final cards to occupy every available row.
- Replace `auto-fit` with `auto-fill` in service grids to avoid widening the last few cards when the section has more available columns than services. Card widths remain responsive to the width the user chooses for each section.
- Preserve section width percentages, row-aligned section borders and headers, centered editor popup, bookmark import, backups and existing volumes/config.
- Add offline Chromium regressions for 6-vs-7 cards in Edit Mode (Normal / Compact / Large), actual view-mode card wrappers, and stable card width with different item counts.

## 4.2.2 — Centered editor & consistent section rows (2026-11-29)

- Replace the edge-docked editing drawer with a centered, scrollable editor dialog. Add Host, Edit Section and Add Section are accessible as tabs; the dashboard keeps the same full width while editing.
- Keep the popup hidden when entering Edit Mode to simplify section resizing. Open it via Editor tools or the section's + Add Host button; close via Close, Escape or the backdrop.
- Stretch sections in each flex row to a shared bottom edge, even when different sections have different service counts.
- Synchronize section header heights inside a visual row, keeping service-card start positions aligned when one heading wraps. Recompute on resize, width changes and dashboard rerender.
- Normalize emoji and Dashboard Icons display slots to 42px in Normal, 28px in Compact, 48px in Large layout, independent of section width.
- Keep bookmark drop zones aligned at the section bottom; preserve internal section reordering, bookmark imports, status checking and existing config/volume compatibility.
- Extend Chromium offline visual tests to assert centered popup, tab switching, header and bottom alignment, card icon dimensions, width preservation and mobile responsiveness.

## 4.2.1 — Edit Mode layout stability (2026-11-29)

- Fix a 380px Edit Mode sidebar column that reduced the dashboard width and changed section wrapping on exit.
- Keep the dashboard at identical width in viewing and editing modes; editor panels float in an independent, scrollable overlay.
- Add a Hide button and a persistent Editor tools launcher so the overlay can be moved out of the way without losing unsaved form input.
- Clicking the dashboard automatically hides the tools; a section's + Add Host opens them and chooses the opposite screen edge.
- Adapt the overlay into a bottom sheet on narrow screens, without affecting saved section percentages or existing Docker/config volumes.
- Expand Chromium regression tests to verify precise section width and row-layout parity when entering/exiting Edit Mode.

## 4.2.0 — Resizable side-by-side dashboard sections (2026-11-29)

- Continuously resize each section horizontally using a pointer handle on its right edge, active only after authenticated Edit Mode login.
- Store per-section `widthPercent` as a finite decimal percentage (5–100%; two decimal places). Older V4/V4.1 configs default to 100% and remain usable without migration.
- Wrap fractional-width sections into rows with exact flex-gap compensation, preserving natural section heights and preventing horizontal overflow. Small viewports automatically use full-width sections.
- Add an exact numeric width field in Edit Section, a one-click 100% reset and keyboard resize support.
- Save when dragging ends through the existing CSRF-protected config API and automatic backup flow; the width is present in exports and restores.
- Preserve bookmark imports and internal host/section drag-and-drop. Validate widths server-side and add API plus live Chromium pointer/layout regression tests.

## 4.1.0 — Browser bookmark drag-and-drop (2026-11-28)

- Add one external bookmark, address-bar URL or webpage hyperlink by dropping it into an existing section in authenticated Edit Mode.
- Supports common Chrome/Edge `text/uri-list` + `text/html` and Firefox `text/x-moz-url` drag data, plus plain-text HTTP(S) links.
- Show a review modal with editable name, URL, icon and section, plus advanced ID/health options; do not auto-save on drop.
- Flag URL duplicates and require explicit permission to save them anyway.
- Validate HTTP(S) URLs, reject embedded credentials, and preserve server-side input validation and CSRF protections.
- Keep internal host/section reorder behavior and existing config schema unchanged.
- Extend offline Chromium regression tests to cover link formats, duplicate confirmation, invalid links, specific sections, and internal drag-and-drop.

## 4.0.0 — Integrated 3.1 + 3.2 + 3.3

- Local service search (`Ctrl+K`), favorites, status filters, compact/large layouts and optional hidden status labels.
- Online/Warning/Offline/Unknown/Maintenance states and freshness indicators.
- HTTP expected-status and health-path checks, TCP/ICMP probes, slow response warnings and HTTPS certificate expiry warnings.
- Persistent, bounded hourly health history with 24h/7d/30d uptime and response-time summaries.
- Optional password-protected dashboard viewing (`privateView`), while keeping the edit password/session flow.
- Icon index and on-demand image caching under `/data/icon-cache`; support for longer `di:` icon slugs.
- Config backup preview, auto-retention and pre-restore backup.
- Node.js backend tests, offline Chromium UI tests and real-server Chromium smoke gate before Docker publication.
- Docker healthcheck moved to public `/api/health` so private viewing does not mark the container unhealthy.
- Backward-compatible with existing sections, services, emoji and Dashboard Icons config values.

## Dashboard Icons catalog update (2026-11-26)

- Icon search loads the complete native Dashboard Icons file index instead of only a small hard-coded list.
- Supports SVG and PNG-only icons, keeps the curated fallback, and limits displayed matches for performance.
- Allows jsDelivr catalog requests in Content Security Policy.

## Dashboard Icons integration (2026-11-26)

- Added searchable emoji and Dashboard Icons pickers for hosts and sections.
- Added `di:<slug>` image rendering in service cards, section headers, live preview, and mobile preview.
- Kept existing emoji configuration fully compatible.
- Icons are loaded from jsDelivr and need network access; broken assets fall back to an emoji.

# DSDashboard – update bundle changelog

## 2026-11-22 – Frontend startup fix
- Removed `app.js` event bindings for toolbar controls that are not present in `index.html`.
- Restored missing `restoreFileInput` required by backup restore from file.
- Reused the host emoji library for section icons, without duplicate `ICONS` declarations.
- Added `scripts/check-frontend.js` and `npm run check` to the image publication workflow to catch missing static DOM IDs.
- Disabled HTML, JavaScript and CSS caching to avoid mixed versions after deployments.
- Added an embedded favicon to avoid a favicon 404 in the browser.
- Corrected the README and update instructions: bundled UI lives at `/app/public`, while `/site` holds runtime configuration/status.

## 2026-10-27
- Added Sunday 03:00 UTC weekly clean multi-platform rebuild, preserving normal build caching.
- Added optional manual full rebuild through GitHub workflow dispatch.
- Pinned Node major to Node.js 24 LTS instead of floating `node:lts-alpine`.
- Retained Docker Hub + GHCR tags, README synchronization and existing repository variable/secret names.
- Added controlled Docker Hub deployment update helper with backup and health check.
- Added README updates and an operations guide.
- No changes to application JavaScript or runtime configuration schema.
