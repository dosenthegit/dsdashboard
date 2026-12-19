"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

async function freePort() {
    const s = net.createServer();
    await new Promise(r => s.listen(0, "127.0.0.1", r));
    const p = s.address().port;
    await new Promise(r => s.close(r));
    return p;
}

async function runServer(allowed, callback) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsdashboard-favicon-"));
    const site = path.join(root, "site"); const data = path.join(root, "data");
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, "config.json"), JSON.stringify({ sections: [
        { id: "default", title: "Default", items: [ { id: "host", name: "Host", url: "https://www.aftonbladet.se", icon: "🌐" } ] }
    ] }));
    const port = await freePort();
    const env = { ...process.env, PORT: String(port), SITE_DIR: site, DATA_DIR: data,
        DASHBOARD_ADMIN_PASSWORD: "test-strong-password-01234" };
    if (allowed === undefined) delete env.DASHBOARD_FAVICONS_ENABLED; // Exercise the actual default.
    else env.DASHBOARD_FAVICONS_ENABLED = String(allowed);
    const child = spawn(process.execPath, ["server.js"], {
        cwd: path.resolve(__dirname, ".."), env, stdio: "pipe"
    });
    let stderr = "";
    child.stderr.on("data", c => stderr += c);
    const request = async (route, method = "GET", body, headers = {}) => {
        const response = await fetch(`http://127.0.0.1:${port}${route}`, {
            method, headers: { "Content-Type": "application/json", ...headers },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const data = (response.headers.get("content-type") || "").includes("application/json") ? await response.json() : await response.arrayBuffer();
        return { status: response.status, body: data, headers: response.headers };
    };
    try {
        for (let i = 0; i < 100; i++) {
            try { if ((await request("/api/health")).status === 200) break; } catch (_) { /* startup */ }
            await new Promise(r => setTimeout(r, 40));
        }
        await callback({ request, site, data });
    } finally {
        child.kill("SIGTERM");
        await new Promise(resolve => {
            if (child.exitCode !== null) return resolve();
            child.once("exit", resolve);
            setTimeout(resolve, 2500);
        });
        fs.rmSync(root, { recursive: true, force: true });
        assert.equal(stderr, "", stderr);
    }
}

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WZ9e1QAAAAASUVORK5CYII=", "base64");

test("favicon API is enabled when environment variable is omitted, but requires login and CSRF", async () => {
    await runServer(undefined, async ({ request }) => {
        assert.equal((await request("/api/favicon-settings")).status, 401);
        assert.equal((await request("/api/favicon", "POST", { url: "https://www.aftonbladet.se" })).status, 401);
        const login = await request("/api/login", "POST", { password: "test-strong-password-01234" });
        const headers = { Cookie: login.headers.get("set-cookie").split(";")[0], "X-CSRF-Token": login.body.csrfToken };
        assert.equal((await request("/api/favicon-settings", "GET", undefined, headers)).body.enabled, true);
        // No actual outside request: local URL is denied by URL validation.
        assert.equal((await request("/api/favicon", "POST", { url: "http://127.0.0.1/" }, { Cookie: headers.Cookie })).status, 403);
        assert.equal((await request("/api/favicon", "POST", { url: "http://127.0.0.1/" }, headers)).status, 400);
    });
});

test("favicon API is disabled with DASHBOARD_FAVICONS_ENABLED=false and requires authentication + CSRF", async () => {
    await runServer(false, async ({ request }) => {
        assert.equal((await request("/api/favicon-settings")).status, 401);
        assert.equal((await request("/api/favicon", "POST", { url: "https://www.aftonbladet.se" })).status, 401);
        const login = await request("/api/login", "POST", { password: "test-strong-password-01234" });
        const headers = { Cookie: login.headers.get("set-cookie").split(";")[0], "X-CSRF-Token": login.body.csrfToken };
        assert.equal((await request("/api/favicon-settings", "GET", undefined, headers)).body.enabled, false);
        assert.equal((await request("/api/favicon", "POST", { url: "https://www.aftonbladet.se" }, { Cookie: headers.Cookie })).status, 403);
        assert.equal((await request("/api/favicon", "POST", { url: "https://www.aftonbladet.se" }, headers)).status, 403);
    });
});

test("enabled favicon API refuses LAN/localhost and serves cached local icon after config save", async () => {
    await runServer(true, async ({ request, site, data }) => {
        const login = await request("/api/login", "POST", { password: "test-strong-password-01234" });
        const auth = { Cookie: login.headers.get("set-cookie").split(";")[0], "X-CSRF-Token": login.body.csrfToken };
        assert.equal((await request("/api/favicon-settings", "GET", undefined, auth)).body.enabled, true);
        for (const url of ["http://localhost/", "http://192.168.1.4/", "http://169.254.169.254/", "http://printer.local/", "https://example.com:8443/"]) {
            const blocked = await request("/api/favicon", "POST", { url }, auth);
            assert.equal(blocked.status, 400, JSON.stringify({ url, error: blocked.body }));
        }
        const hash = crypto.createHash("sha256").update(png).digest("hex");
        const icon = `fav:${hash}.png`;
        const cacheDir = path.join(data, "favicon-cache");
        fs.writeFileSync(path.join(cacheDir, `${hash}.png`), png);
        fs.writeFileSync(path.join(cacheDir, "index.json"), JSON.stringify({ origins: {
            "https://www.aftonbladet.se": { icon, fetchedAt: Date.now() }
        } }));
        const favicon = await request("/api/favicon", "POST", { url: "https://www.aftonbladet.se/secret?key=hidden" }, auth);
        assert.equal(favicon.status, 200);
        assert.equal(favicon.body.cached, true);
        assert.equal(favicon.body.icon, icon);
        const config = JSON.parse(fs.readFileSync(path.join(site, "config.json"), "utf8"));
        config.sections[0].items[0].icon = icon;
        const revision = (await request("/api/config")).body.revision;
        const save = await request("/api/save-config", "POST", { ...config, baseRevision: revision }, auth);
        assert.equal(save.status, 200, JSON.stringify(save.body));
        assert.equal(save.body.config.sections[0].items[0].icon, icon);
        assert.equal((await request("/api/config")).body.config.sections[0].items[0].icon, icon);
        const served = await request(`/favicons/${hash}.png`);
        assert.equal(served.status, 200);
        assert.equal(served.headers.get("content-type"), "image/png");
        assert.deepEqual(Buffer.from(served.body), png);
        assert.equal((await request("/favicons/../../etc/passwd")).status, 404);
        assert.equal((await request(`/favicons/${hash}.svg`)).status, 404);
        const privacy = await request("/api/security", "POST", { privateView: true }, auth);
        assert.equal(privacy.status, 200);
        assert.equal((await request(`/favicons/${hash}.png`)).status, 401);
        assert.equal((await request(`/favicons/${hash}.png`, "GET", undefined, auth)).status, 200);
    });
});


test("invalid favicon enable flag fails closed", async () => {
    await runServer("yes-please", async ({ request }) => {
        const login = await request("/api/login", "POST", { password: "test-strong-password-01234" });
        const auth = { Cookie: login.headers.get("set-cookie").split(";")[0] };
        assert.equal((await request("/api/favicon-settings", "GET", undefined, auth)).body.enabled, false);
    });
});
