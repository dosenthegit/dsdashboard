# DSDashboard build and update guide

- GitHub `main` builds: cached build, pushes Docker Hub and GHCR.
- Sunday 05:35 Europe/Stockholm: `no-cache` and `pull`, builds and publishes `linux/amd64` plus `linux/arm64`.
- Manual GitHub Actions builds: optional `full_rebuild` input.
- Git version tags publish semantic version tags. `latest` follows `main` only.
- Existing Docker installations are not updated until manually redeployed.
- Deploy with `compose.hub.yaml` (existing image-based Compose file). Back up `.env`, `site/` and `data/`.
- Run `./scripts/update.sh` in the deployment directory to pull, archive persistent content, restart, and check health.
- The script does not automatically roll back; if it fails, inspect `docker compose -f compose.hub.yaml logs --tail=100`.
- Local builds default to `node:24-alpine`. CI resolves official Node 24 and 26 Alpine candidates to immutable digests, builds and scans both architectures, and selects the safest eligible candidate.
- Rebuilding without cache does not necessarily update pinned application packages. Review dependency security notices separately.

## Upgrading to 4.0.0

1. Back up `.env`, your runtime `site/` and persistent `data/` folders before updating.
2. Push the updated source and review GitHub Actions `verify` before publication. If `verify` fails, the publish job will not run.
3. Deploy the newly published image with `docker compose -f compose.hub.yaml pull && docker compose -f compose.hub.yaml up -d` (or `docker compose up -d --build` when building locally).
4. The first new status check writes detailed records into the existing `/site/status.json` and creates `/data/status-history.json`. No manual config migration is required.
5. `DASHBOARD_PRIVATE_VIEW=false` by default. To enable private browsing after the initial startup, sign into Edit Mode and use **Security → Private dashboard**. Restarting does not reset that choice.
6. Existing host `url`, `invertStatus`, `icon`, and section details remain intact. Default check type is `auto`, and HTTPS warning threshold is 30 days.
7. Monitor `docker logs dsdashboard`, and test `/api/health` for container health.

Note: in 4.0.0 HTTP 4xx/5xx now report Offline by default. For health endpoints requiring authentication, use an expected HTTP code (for example `401`) or a separate TCP check. Existing dashboard entries are otherwise compatible, but status semantics deliberately changed.

## Upgrading from 4.0.0 to 4.1.0

- All V4 configuration files, persistent volume paths, user accounts, Dashboard Icons values and status data remain compatible.
- In **Edit Mode**, drag a bookmark or HTTP(S) link from the browser into a service section to open **Add Bookmark**. Saving is manual and uses existing CSRF-protected config persistence.
- No environment variables, extra packages or migrations are required. Existing internal drag-and-drop to reorder cards and sections is unchanged.
- Back up `/site` and `/data` before upgrading and test the new image in a separate stack first.

## Upgrading from 4.1.0 to 4.2.0

- Back up your current `/site` and `/data` directories before updating. No database changes or new Docker volumes/environment variables are required.
- Build the V4.2 source and recreate the container; keep the same persistent volumes, admin password and security settings.
- Existing V4/V4.1 sections display at their original full width until explicitly resized. Your `config.json` gains a `widthPercent` number when saved by V4.2.
- In **Edit Mode**, drag the **↔ handle** at the right edge of a section, or enter an exact decimal width in **Edit Section**. The existing **⋮⋮** handle still reorders sections.
- For a two-column row, set widths totaling approximately 100%; multiple sections can share a row when viewport and minimum readable widths permit. At viewport widths below 760px, sections are stacked full-width while saved width preferences remain intact.
- Widths are included in normal config backups and imports. If you later downgrade to a pre-4.2 image and save configuration there, your section-width values may be lost; restore the V4.2 backup if needed.

## Upgrading from 4.2.5 to 4.2.6

- Public website favicon discovery becomes enabled by default when `DASHBOARD_FAVICONS_ENABLED` is absent. Only authenticated editors can trigger downloads.
- Set `DASHBOARD_FAVICONS_ENABLED=false` in Docker Compose or `.env` to disable and recreate the container.
- Retain the current `/site` and `/data` mounts. No migration, network privileges or additional Docker volumes are needed.
- The V4.2.4 card/section layout is unchanged. Back up `/data/favicon-cache` with the data volume if you want locally cached favicons retained.

## Upgrading from 4.2.x to 4.3.0

1. Back up `./site`, `./data` and `.env`.
2. The container no longer runs as root. Make the data directories writable for uid/gid 1000: `chown -R 1000:1000 site data` (or set `DASHBOARD_UID=0` and `DASHBOARD_GID=0` in `.env` to keep running as root).
3. The default bind address is now `127.0.0.1`. If you access the dashboard directly over the LAN, set `DASHBOARD_BIND_IP=0.0.0.0` in `.env`. If you use a reverse proxy, also set `TRUST_PROXY=1` and `TRUSTED_PROXY_CIDRS` to the actual reverse-proxy source address or narrowly scoped subnet. Do not trust the entire LAN or public clients.
4. Pull or rebuild and recreate the container. Existing `config.json` files are migrated automatically (a `schemaVersion` field is added on the next save).
5. Verify with `curl -fsS http://127.0.0.1:8080/api/health`; it now returns HTTP 503 if the checker has stopped.

## Upgrading from 4.3.0 (and 4.2.x) to 4.3.1

These notes describe changes introduced in 4.3.1 and retained in 4.3.2. Version 4.3.2 is the current release candidate; verify publication before deployment.

1. **Back up first** with `scripts/update.sh` (see below) - it stops the container for a consistent snapshot, writes a `.sha256` and verifies the archive. Coming from 4.2.x, also read "Upgrading from 4.2.x to 4.3.0" above (uid 1000, bind address).
2. Deploy as usual. Config, history, incidents, backups, sessions and password hashes keep working; no manual migration.
3. Files written by 4.3.1: `data/monitor.lock` (ownership), `data/notify-queue.json` (pending notifications) and, if something was corrupt, `*.corrupt-<timestamp>` copies. `status.json` gets `_meta.configRevision` (version 3). Config backups are now mode `0600`.
4. **Hash upgrade:** the admin password hash is re-created with the stronger versioned scrypt format after the **next successful login**. After that, 4.3.0 can no longer verify the password. To downgrade, restore the pre-update archive or set a new password with the old image.
5. **Service worker / caches:** the shell cache is now `dsdashboard-shell-v2`; browsers drop the old one on the next load. Content already downloaded in a browser while private view was off cannot be revoked.

### Behaviour changes to know about

- **Config API (`POST /api/config`, restore):** requires the revision you loaded - `baseRevision` in the body or an `If-Match` header. Missing: `428`. Stale: `409` with `code: "revision_conflict"` and `currentRevision`. A retry with the same `saveId` after a lost response is answered `200` with `alreadyApplied`. Request body: `{ "config": {...}, "baseRevision": "<sha256>", "saveId": "<unique>" }`; the 4.3.0 shape (config at top level + `baseRevision`) is still accepted. Scripts that posted without a revision must read `GET /api/config` first and echo `revision`. The UI never overwrites silently: on conflict it offers *discard my change and load the latest* or *load the latest and re-apply my change*.
- **Corrupt `config.json`:** the dashboard serves the last known good configuration read-only, `/api/health` returns 503, saves return 503; restoring a backup is still allowed.
- **Redirects:** at most 5 hops; loops and credentials in the URL are rejected. Redirects to a *different host* or from https to http are no longer followed by default and the service shows offline with an explicit message. Enable **follow redirects to another host** / **allow https-to-http** per host where this is intended. This is deliberately **not** granted automatically on upgrade - review hosts that turn offline after the update.
- **Uptime:** counted from raw check results; maintenance/unknown are not counted; the summary reports `samples`, `hoursObserved` and `coverage`, so a young history is no longer shown as 100 % over 30 days.
- **Incidents/notifications:** the first observation of a service is a baseline (no event); a service that is offline from the start opens no incident and sends no "up" on recovery. Notifications are queued on disk, delivered at least once (so a duplicate is possible after a crash), retried with backoff (30 s doubling up to 15 min, `Retry-After` honoured), 4xx are permanent failures, at most 8 attempts, queue capped at 200 (oldest dropped, logged). Secrets are never written to the queue. ntfy is posted as JSON to the server root with a `topic` field (Bearer token supported).
- **Monitor ownership:** one process per data directory runs the checks. A second server or `check-services.sh` exits/refuses (exit 3). `POST /api/monitor/run` gives 409 when the monitor is disabled or this process is not the owner.
- **Cookies/HSTS:** `COOKIE_SECURE=auto` (default) - plain-HTTP LAN access works, HTTPS behind a trusted proxy gets `Secure`. Set `true` only when every access is HTTPS.
- **Health:** `GET` and `HEAD /api/health` are unauthenticated and equal (Compose `wget --spider` uses HEAD); 503 lists problems (storage, config, stale monitor, lost lock).
- **Logout** requires the CSRF token when a session exists. **Live streams** are closed on logout, session expiry, password change (other sessions) and when private view is switched on.
- **Icons:** the catalog is read from a pinned commit; only slugs/formats present in the catalog are fetched; responses are size/time-limited and validated; the cache is bounded. Private view: icons need a session and use `Cache-Control: private, no-store`.

### `scripts/update.sh` and `scripts/restore.sh`

```bash
scripts/update.sh                # pull -> stop writer -> verified archive (+ .sha256/.meta) -> start new -> wait for healthy
scripts/update.sh --online       # archive while running: the files are copied one by one, so the snapshot can mix two
                                 # moments (config vs. history). Prefer the default unless downtime is unacceptable.
scripts/update.sh --with-caches  # also include icon/favicon caches (excluded by default, re-downloadable)
scripts/restore.sh <archive.tar.gz> <new-empty-directory>   # verifies SHA-256 + path safety, restores only into an EMPTY directory
```

Archives are `0600`, contain `.env` and password hashes - store them like a secret. The previous image is tagged `dsdashboard-previous:<timestamp>`. There is **no automatic rollback**: if the new version is unhealthy, restore into a fresh directory and start the previous image tag. Needs GNU tar (Synology DSM and Debian/Ubuntu have it; BusyBox tar is not enough). `UPDATE_BACKUP_KEEP` (default 5) archives are kept.

### Backups of the config

Automatic backups are `config-YYYYMMDD-HHMMSS-mmm.json` and are pruned by `BACKUP_MAX_FILES`; manual backups end in `-manual.json` and are **never** pruned automatically.

## 4.3.2 candidate promotion and rollback

CI exports a multi-platform OCI archive with SBOM and provenance, loads each platform for smoke and scan checks, and verifies its config digest. Publication uses Skopeo `copy --all --preserve-digests` and compares registry index digests. No rebuild occurs in the publish job. Registry compatibility and exact digest preservation must pass CI before release. If one registry succeeds and another fails, stop and restore affected tags to their previously recorded index digests; do not rebuild. Record previous digests before promotion. For application rollback, stop the container, retain copies of site/data and restart using the previous known-good published image digest. No application schema change is introduced. Upgrade and rollback smoke tests remain outstanding.

CI compares official Node 24 and 26 Alpine candidates, including Alpine 3.22 variants. Alpine packages are upgraded at build time. npm/npx/corepack and global modules are removed from the final filesystem; inherited base layers can still contain them. Both architectures must pass smoke tests and scan identity checks. CVE counts do not block publication. Rank by total findings across both platforms, then newest Node major, then default Alpine tag. CRITICAL and HIGH findings produce warnings, including fixable findings. No eligible candidate means no publication.
