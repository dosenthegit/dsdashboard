# DSdashboard V4.2.13 – Complete Git source release (uptime percentage-only display)

This package contains the complete application source, workflows, tests, current-version README and both documentation images. V4.2.13 removes the `/24h` suffix from per-service uptime metrics while preserving the 24-hour calculation, dashboard-wide uptime label, detailed history, and all existing V4.2.12 features. It does NOT include a personal runtime dashboard configuration or operational monitoring data.

## Commit to the public source repository

1. Copy the contents of this folder into your local `dsdashboard` Git checkout, including hidden files such as `.github/`, `.gitignore`, and `.dockerignore`. Keep your existing `.git/` folder.
2. Do not copy any personal `.env`, `/site/config.json`, `/site/status.json`, or `/data` content into the repository.
3. Because previously committed runtime files remain tracked even after adding them to `.gitignore`, untrack these two paths if present:

   ```bash
   git rm --cached --ignore-unmatch site/config.json site/status.json
   ```

4. Verify before committing:

   ```bash
   npm run check
   npm test
   npm run test:browser:offline
   git add -A
   git status --short
   git diff --cached --name-only
   ```

5. Commit and push only when the staged diff does not contain secrets or personal service URLs:

   ```bash
   git commit -m "Release DSdashboard v4.2.13 - Simplified Card Uptime"
   git push origin main
   ```

**Important:** A push to `main` triggers the repository's Docker build/publish workflow when configured with working credentials, so check GitHub Actions after pushing. Do not deploy the new image to the production stack until verified.

## Docker test deployment

If you use Dockhand on the same host as the local image build, `compose.test.yaml` reuses the established test site/data volumes and port 8081. Build on that Docker host with:

```bash
docker build -t dsdashboard:v4.2.13-test .
```

Then use `compose.test.yaml` and recreate the test stack. Your production volumes are not part of this source package.
