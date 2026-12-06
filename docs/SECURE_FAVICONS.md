# DSdashboard — safe website favicons

**Current behavior:** Secure public-website favicon discovery is available to authenticated editors, enabled by default and disabled with `DASHBOARD_FAVICONS_ENABLED=false`.

## Default: enabled, with explicit opt-out

The server-side feature is **enabled by default** when `DASHBOARD_FAVICONS_ENABLED` is not defined. To disable all website favicon discovery:

```yaml
environment:
  DASHBOARD_FAVICONS_ENABLED: "false"
```

Remove the override or set it to `"true"` to enable it again. Unexpected values are treated as disabled, not enabled. The included `compose.test.yaml` uses the enabled default and documents the opt-out for the current Dockhand test stack. Keep `DASHBOARD_ADMIN_PASSWORD` configured as before and continue using `/site` and `/data` persistent volumes.

## User interface

In authenticated **Edit Mode**:

- **Drag a bookmark** into a section. The Add Bookmark dialog detects the website icon and selects it automatically when available. You may still choose a different icon before saving.
- **Add Host manually**. Paste or type a public HTTP(S) website URL and leave the URL field. The favicon is selected when available. A manually selected emoji or Dashboard Icon is never replaced by subsequent automatic checks.
- **Edit an existing host**. Use **Fetch site favicon** to retrieve or refresh the icon. This also works in Add Host and Add Bookmark.
- If no accepted icon exists, the host continues to use its existing icon; there is no remote image URL saved in `config.json`.

The downloaded icon is stored under `/data/favicon-cache/` as a content-addressed `*.png`, `*.ico` or `*.webp` file. The host config records a safe `fav:<SHA-256>.<format>` reference. The dashboard loads it via `/favicons/<SHA-256>.<format>` from its **own origin**, not from the third-party website. Favicon files persist across container recreation if `/data` is retained.

## Network and security policy

1. **Admin-only:** `POST /api/favicon` requires an authenticated session **and** the existing CSRF header; normal visitors cannot trigger downloads. Edit mode is required for the UI.
2. **On by default, with explicit opt-out:** only authenticated editors can start discovery; normal dashboard viewing does not trigger favicon downloads. Set `DASHBOARD_FAVICONS_ENABLED=false` and recreate to refuse all downloads.
3. **Public DNS sites only:** no raw IP addresses, private/reserved DNS answers, local domains, Unix sockets or custom ports. All DNS answers must be public. The connection is pinned to the validated DNS result to prevent DNS rebinding between lookup and connection.
4. **Redirects:** each redirect target is validated and resolved again (maximum two). HTTPS-to-HTTP downgrades are refused. HTTPS certificate verification remains enabled even if health checks elsewhere permit self-signed TLS.
5. **No URL credentials / path leakage:** only a URL's origin root (`https://example.org/`) is fetched for HTML metadata. Bookmark URL paths, queries and fragments are not sent as part of discovery.
6. **Bounded resources:** at most 128 KiB per image, 192 KiB HTML, 6.5 seconds total per network request, three simultaneous discovery jobs, 20 attempts per authenticated session per 10 minutes and a capped cache of unused files.
7. **Raster only:** PNG, ICO and WebP are checked by file signature and format constraints. Remote SVG, HTML, JavaScript and other payloads are never saved as a favicon; no SVG sanitization is attempted.
8. **No additional container privileges:** no network access or write permission other than the existing server-to-internet access and `/data` cache storage is required.

**Operational defenses:** Keep VLAN firewall rules preventing the container from contacting management networks, even though the application refuses private destinations. Limit the dashboard's ingress to your trusted VLAN/reverse proxy. Enable `COOKIE_SECURE=true` if the dashboard is accessed exclusively over HTTPS. An external website sees the server's outbound IP and user agent when an admin requests its icon. This is the normal consequence of retrieving public web assets.

**Limits:** Websites that provide SVG-only icons, require login, restrict automated requests or use local/intranet addresses cannot provide an automatic favicon with this strict policy. Use an emoji or Dashboard Icon instead. This is an intentional security tradeoff.

**Backup:** Configuration backups include the `fav:<hash>` reference but *not* the binary images. Include `/data/favicon-cache` when migrating/backing up the Docker data volume. If the cache is missing, cards fall back to an emoji; the rest of the configuration remains valid.

## Verification

```sh
npm run check
npm test
npm run test:browser:offline
```

The tests include default-on / explicit-off configuration and SSRF cases (localhost, metadata IP, rebinding, redirect-to-private), authentication and CSRF, file format detection, cached image serving and a real Chromium UI test with mocked website responses. The remote website itself is not contacted by these offline tests.
