# DSdashboard V4.2.4 — full-width service cards in flexible sections

In V4.2.3 the service grid's `auto-fill` reserved empty columns, so a section
with only one or two hosts showed small cards on the left and unused space to
the right. V4.2.4 changes the service grid to `auto-fit`. Now a single service
card can fill the section's full width and two cards each use about half of it.
The synchronized heights of cards in side-by-side sections remain supported.

## Upgrade the Dockhand V4 test stack

1. Optionally back up `/opt/dsdashboard-v4/test-site` and `/opt/dsdashboard-v4/test-data`.
2. Unzip this archive so `Dockerfile`, `server.js` and `site/` are under `/opt/dsdashboard-v4/dsdashboard-main/`.
3. Build the image **on the Docker host Dockhand uses**:

```sh
docker build --no-cache -t dsdashboard:v4.2.4-test /opt/dsdashboard-v4/dsdashboard-main
```

4. Replace your existing test stack's Compose with `compose.dsdashboard-v4.2.4-test.yaml` and choose **Recreate**, keeping the configured `DASHBOARD_ADMIN_PASSWORD`.
5. Open a full-width section containing one or two hosts and check that the cards use the available width. Then verify a row of two resized sections containing six versus seven hosts in Normal, Compact and Large modes. Test in both Edit Mode and normal view.
6. Hard refresh the browser (`Ctrl+Shift+R`) if a previous stylesheet remains cached.

Port `8081` and volumes `/opt/dsdashboard-v4/test-site:/site` and `/opt/dsdashboard-v4/test-data:/data` are unchanged. No `config.json` migration or backend change is required.

```sh
npm run check
npm test
npm run test:browser:offline
```

---

# DSdashboard V4.2.3 — equal-height service cards across section rows

This release builds on V4.2.2. Service cards in **sections on the same horizontal row** now use the same height, including when one section contains **6 cards** and another **7 cards**. Icons and status footers align by row. If the sections have unequal counts, extra space remains below the shorter grid. The service grid's `auto-fill` columns also prevent sparse sections from stretching their remaining cards just because they have fewer services. Card widths remain responsive to each section's freely selected width.

## Upgrade your existing Dockhand V4 test stack

1. Optionally back up `/opt/dsdashboard-v4/test-site` and `/opt/dsdashboard-v4/test-data`.
2. Unzip so the source files sit under `/opt/dsdashboard-v4/dsdashboard-main/`.
3. Build the image on the SAME Docker host Dockhand uses:

```sh
docker build --no-cache -t dsdashboard:v4.2.3-test /opt/dsdashboard-v4/dsdashboard-main
```

4. In Dockhand update the existing test stack to `compose.dsdashboard-v4.2.3-test.yaml`; keep your existing `DASHBOARD_ADMIN_PASSWORD` and choose **Recreate**. Use the existing test mounts `/opt/dsdashboard-v4/test-site:/site` and `/opt/dsdashboard-v4/test-data:/data`, and port `8081`. Do not copy your real runtime configuration into the source archive.
5. Resize two sections onto a single row. In Edit Mode and viewing mode verify consistent card heights with unequal card counts (e.g. 6/7), and check Normal / Compact / Large modes. Reload the page to verify the saved section sizes still apply. Use Ctrl+Shift+R if old frontend assets remain cached.

No configuration migration is needed. V4.2.3 modifies only frontend CSS/JavaScript, tests and documentation; all backend APIs, status checking and security settings remain unchanged. All UI tests use mocked browser APIs and do not send real requests to your services.

### Local validation

```sh
npm run check
npm test
npm run test:browser:offline
npm run test:browser
```

---

# DSdashboard V4.2.2 — centered editor and synchronized section heights

**What changed:** Add Host / Edit Section / Add Section tools are now in a centered tabbed dialog (rather than a right or left sidebar). Sections sharing a row have the same bottom edge; section headers line up and service icons use a consistent 42/28/48px slot for Normal/Compact/Large layouts.

## Local Dockhand upgrade (test environment)

1. Back up `/opt/dsdashboard-v4/test-site` and `/opt/dsdashboard-v4/test-data` if you want an easy rollback.
2. Extract this archive so `Dockerfile`, `server.js` and `site/` reside in `/opt/dsdashboard-v4/dsdashboard-main/`.
3. Build on the Docker host Dockhand actually uses:

```sh
docker build --no-cache -t dsdashboard:v4.2.2-test /opt/dsdashboard-v4/dsdashboard-main
```

4. In Dockhand update the existing V4 test stack to `compose.dsdashboard-v4.2.2-test.yaml`. Keep `DASHBOARD_ADMIN_PASSWORD` configured in Dockhand and select **Recreate**. The service continues to use **port 8081**, `/opt/dsdashboard-v4/test-site:/site`, and `/opt/dsdashboard-v4/test-data:/data`.
5. Open Edit Mode, click **Editor tools**, and switch between the three tabs. Use **+ Add Host** in a section to open the dialog with its section selected.
6. Resize several sections so they share a row, with different numbers of services. Borders and card-header baselines should line up both in Edit Mode and normal mode.

The popup is closed when entering Edit Mode, so it does not obstruct resizing. Click outside or press Escape to close it. It is not necessary to change `config.json` or your Docker environment. Use a hard refresh (`Ctrl+Shift+R`) if old frontend assets are cached by Chrome or Synology's reverse proxy.

## Test commands

```sh
npm run check
npm test
npm run test:browser:offline
```

The Chromium test that opens a local HTTP server can depend on the CI/browser's navigation policy; the offline Chromium test exercises the rendered UI with a mock API.

---

# Previous installation notes (V4.2.1 and V4.1)

# DSdashboard V4.2.1 — fixed Edit Mode layout

This maintenance version replaces the fixed 380px editing column with floating, automatically positioned editing tools. Section widths and wrapping are now the same in Edit Mode and normal viewing mode; all other V4.2 features remain.

Build on the Docker host running Dockhand:

```bash
docker build --no-cache -t dsdashboard:v4.2.1-test /opt/dsdashboard-v4/dsdashboard-main
```

Use the provided `compose.dsdashboard-v4.2.1-test.yaml` in the existing test stack (image `dsdashboard:v4.2.1-test`, `pull_policy: never`, port `8081`, test volumes unchanged) and select Recreate.

Inside Edit Mode, click **✕ Hide** or on the dashboard to close the floating editor panel; click **✎ Editor tools** to restore it. **+ Add Host** in a section opens it and moves it to the opposite side. On mobile it docks as a bottom sheet.

**Note:** The new sidebar overlays the page instead of shrinking it. You may need to hide the editor tools to see and interact with a covered right-side section. This is intentional: the layout preview remains accurate. No data migration is needed. Keep backup copies of test data and configuration before upgrading.

---

# DSdashboard 4.1 – installation and upgrade guide

This archive contains the **complete** updated DSdashboard 4.1.0 source tree (all V4 features retained, plus bookmark drag-and-drop), including frontend, Node backend, tests and GitHub Actions workflow.

## Publishing to your existing GitHub repository

1. Back up the existing GitHub repository (or make a protected tag/branch).
2. Extract the archive, then copy its files into the corresponding paths in your repository. Do **not** upload your personal runtime `.env`, `site/config.json` from the running installation or the `data/` directory.
3. Review the changes (`git diff`) before pushing to `main`.
4. The CI `verify` job now runs JavaScript/DOM checks, backend tests and two headless Chromium UI tests. Publishing to Docker Hub/GHCR runs only if those checks pass.
5. Pull and recreate the running container after the new image is published.

## Deployment via Docker Hub

From the directory containing `compose.hub.yaml` and your existing `.env`:

```sh
# Back up persistent runtime data first (site/, data/, .env).
docker compose -f compose.hub.yaml pull
docker compose -f compose.hub.yaml up -d
```

For a source-code build use `docker compose up -d --build` instead.

The `/site` volume contains runtime `config.json` and `status.json`; `/data` stores security settings and backups. The frontend is served from `/app/public`, bundled inside the new image. **Never delete or overwrite your real `/site` and `/data` volumes when upgrading.**

## Optional settings

In `.env`, you can add `BACKUP_MAX_FILES=100`. For brand new installations, `DASHBOARD_PRIVATE_VIEW=true` makes dashboard viewing require login from the first start. For existing installations, enable the private viewing checkbox under Security in Edit Mode; changing `.env` alone does not override an existing `/data/security.json`.

Health history starts collecting at first deployment in `/data/status-history.json` and uses up to 31 days of hourly aggregates. Dashboard Icons are cached under `/data/icon-cache/`. The check worker now treats HTTP 4xx/5xx as Offline unless you explicitly configure an expected response code on that service. For self-signed or internally issued TLS certificates, configure trust correctly, or as a last resort set `STATUS_INSECURE_TLS=true` (affects all HTTPS checks).

## Tests

```sh
npm run check
npm test
npm run test:browser:offline
npm run test:browser
```

An administrator policy in some Chromium installations blocks local HTTP addresses, preventing the *real-server* browser test locally. The GitHub Actions workflow runs this test in a clean Ubuntu runner before it publishes images.

## Test bookmark drag-and-drop before deploying

1. Build a local image from the extracted project: `docker build -t dsdashboard:v4.1-test .`
2. Deploy to a **separate** test stack / port with separate `/site` and `/data` volumes. When using Dockhand, select the Docker environment where you built the image and set `pull_policy: never`.
3. Sign into **Edit Mode**, then drag one browser bookmark into a section's dashed drop area.
4. Verify name/URL/section, press **Add Bookmark**, and refresh the browser to confirm it persists.
5. Try dropping the same URL again: the duplicate warning should require confirmation.
6. Verify internal host and section reordering still works.

The feature uses the existing `/api/save-config` endpoint and does not add new persistent fields. The browser's format for dragged bookmarks varies; dragging a single ordinary web link should work in browsers supporting HTML drag-and-drop.

## New in 4.2 — live section resizing

This release builds on 4.1 (including browser bookmark drag-and-drop). No change is required to existing `/site` or `/data` volumes.

1. Build `dsdashboard:v4.2-test` from this source directory.
2. Update your Dockhand test stack image reference from `dsdashboard:v4.1-test` to `dsdashboard:v4.2-test`, keeping the existing test mounts and port 8081.
3. Enter Edit Mode. Drag the blue-bordered `↔` handle on a section's right edge. Release to save. Existing sections default to 100% width.
4. Resize other sections until they fit side by side, or use Edit Section to set precise percentages. The `100%` button resets a resized section.
5. Exit Edit Mode and reload the page to verify the layout persists. Below 760px screen width, sections intentionally stack as full width.

This changes the section config schema by adding `widthPercent`. Save a V4.1 backup before upgrading; V4.1 cannot preserve custom widths if you later downgrade and edit/save there.
