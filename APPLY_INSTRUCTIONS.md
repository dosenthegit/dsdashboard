# DSdashboard V4.2.6 — secure website favicons enabled by default

This release is based on our **stable V4.2.4 baseline** and retains its layout, responsive cards, centered editor and bookmark import.

## Upgrade the existing Dockhand test stack

1. Back up `/opt/dsdashboard-v4/test-site` and `/opt/dsdashboard-v4/test-data` if desired.
2. Unzip so `server.js`, `favicon-fetcher.js`, `Dockerfile`, `site/`, etc. reside under `/opt/dsdashboard-v4/dsdashboard-main/`.
3. Build the new test image **on the Docker host Dockhand uses**:

```sh
docker build --no-cache -t dsdashboard:v4.2.6-test /opt/dsdashboard-v4/dsdashboard-main
```

4. Replace the test stack in Dockhand with `compose.dsdashboard-v4.2.6-test.yaml` (or the included `compose.test.yaml`) and choose **Recreate**. Keep your existing `DASHBOARD_ADMIN_PASSWORD`. The Compose file uses the enabled-by-default behavior. To disable it, uncomment `DASHBOARD_FAVICONS_ENABLED: "false"` in Compose.
5. Use your existing **port 8081** and volumes `/opt/dsdashboard-v4/test-site:/site` and `/opt/dsdashboard-v4/test-data:/data`. No migration is needed.
6. In Edit Mode, drag an ordinary public-site bookmark (e.g. Aftonbladet) into a section and look for **Website icon saved locally**. Before clicking Add Bookmark, you can still pick a different icon. In Add Host, enter the same site URL and move focus out of the URL field. For existing hosts, use **Fetch site favicon**.
7. Verify that the icon remains after a reload/recreate. Also test an internal URL (for example `https://nas.local`): favicon fetching should be rejected and the selected icon unchanged.
8. Use `Ctrl+Shift+R` if you still see old JavaScript/CSS.

**Security:** Favicon fetching is enabled by default but only available to authenticated editors with a valid CSRF token. To switch it off, set `DASHBOARD_FAVICONS_ENABLED=false` and recreate the container. It downloads **public website raster icons only** using a pinned, validated public DNS resolution. No private/VLAN/metadata IP targets, SVG, custom ports or weak HTTPS certificates are permitted. See `docs/SECURE_FAVICONS.md` for details and limitations.

**Backup:** downloaded files live in `/data/favicon-cache` (inside existing `/data` mount). The normal config backup includes icon IDs, but copying the **whole `/data` directory** is required to move actual favicon images to another host.

**Rollback:** restore the V4.2.4 image/tag and corresponding Compose. Existing section and host layouts are unchanged, but V4.2.4 does not understand the new `fav:` icon values (select prior icons if rolling back).

## Tests

```sh
npm run check
npm test
npm run test:browser:offline
```

---

## 4.2.6 — Safe favicon discovery enabled by default (2026-11-29)

- Enabled when `DASHBOARD_FAVICONS_ENABLED` is omitted; explicit `false` disables it. Existing download restrictions remain intact.
- New tests cover default-on, opt-out and fail-closed invalid settings.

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
