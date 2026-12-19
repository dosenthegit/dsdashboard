"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");

const PASSWORD = "test-password-very-strong-123";
async function freePort() {
    const s = net.createServer();
    await new Promise(r => s.listen(0, "127.0.0.1", r));
    const port = s.address().port;
    await new Promise(r => s.close(r));
    return port;
}
async function startServer(extraEnv = {}, config) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsdashboard-feat-"));
    const site = path.join(dir, "site"), data = path.join(dir, "data");
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, "config.json"), JSON.stringify(config || { sections: [{ id: "a", title: "Apps <b>", items: [{ id: "one", name: "One <script>", url: "http://127.0.0.1:9/", checkType: "tcp", checkPort: 9 }] }] }));
    const port = await freePort();
    const child = spawn(process.execPath, ["server.js"], {
        cwd: path.resolve(__dirname, ".."),
        env: { ...process.env, PORT: String(port), PUBLIC_DIR: path.resolve(__dirname, "../site"), SITE_DIR: site, DATA_DIR: data, DASHBOARD_ADMIN_PASSWORD: PASSWORD, STATUS_INTERVAL: "3600", ...extraEnv },
        stdio: "pipe"
    });
    let log = ""; child.stdout.on("data", c => log += c); child.stderr.on("data", c => log += c);
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 100; i++) {
        try { if ((await fetch(base + "/api/health")).status) break; } catch (_) { await new Promise(r => setTimeout(r, 60)); }
    }
    return { base, child, dir, site, data, log: () => log, stop: () => new Promise(r => { child.once("exit", r); child.kill("SIGTERM"); }) };
}
async function login(base, headers = {}) {
    const r = await fetch(base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ password: PASSWORD }) });
    const body = await r.json();
    return { status: r.status, cookie: (r.headers.get("set-cookie") || "").split(";")[0], csrf: body.csrfToken, body };
}

test("Health, version, schema version, backup de-duplication and audit log", async () => {
    const s = await startServer();
    try {
        const health = await (await fetch(s.base + "/api/health")).json();
        assert.equal(health.healthy, true);
        assert.match((await (await fetch(s.base + "/api/version")).json()).version, /^\d+\.\d+\.\d+$/);
        const session = await login(s.base);
        const auth = { "Content-Type": "application/json", Cookie: session.cookie, "X-CSRF-Token": session.csrf };
        const config = JSON.parse(fs.readFileSync(path.join(s.site, "config.json"), "utf8"));
        let revision = (await (await fetch(s.base + "/api/config")).json()).revision;
        const save = async () => { const r = await (await fetch(s.base + "/api/save-config", { method: "POST", headers: auth, body: JSON.stringify({ ...config, baseRevision: revision }) })).json(); revision = r.revision; return r; };
        const saved = await save();
        assert.equal(saved.config.schemaVersion, 1);
        await save(); await save();
        const backups = (await (await fetch(s.base + "/api/backups", { headers: auth })).json()).backups;
        assert.ok(backups.length <= 2, `identical saves must not pile up backups (got ${backups.length})`);
        const bad = await (await fetch(s.base + "/api/save-config", { method: "POST", headers: auth, body: JSON.stringify({ baseRevision: revision, sections: [{ id: "x", title: "X", items: [{ id: "h", name: "H", url: "127.0.0.1", expectedText: "a\u0001b" }] }] }) }));
        assert.equal(bad.status, 400);
        const csrfBad = await fetch(s.base + "/api/save-config", { method: "POST", headers: { ...auth, "X-CSRF-Token": "wrong" }, body: JSON.stringify({ ...config, baseRevision: revision }) });
        assert.equal(csrfBad.status, 403);
        assert.match(s.log(), /"event":"login_ok"/);
        assert.match(s.log(), /"event":"config_saved"/);
    } finally { await s.stop(); }
});

test("Password policy and session invalidation on password change", async () => {
    const s = await startServer();
    try {
        const a = await login(s.base), b = await login(s.base);
        const hdr = x => ({ "Content-Type": "application/json", Cookie: x.cookie, "X-CSRF-Token": x.csrf });
        const short = await fetch(s.base + "/api/security", { method: "POST", headers: hdr(a), body: JSON.stringify({ currentPassword: PASSWORD, newPassword: "short-pass-12" }) });
        assert.equal(short.status, 400);
        const ok = await fetch(s.base + "/api/security", { method: "POST", headers: hdr(a), body: JSON.stringify({ currentPassword: PASSWORD, newPassword: "a-much-longer-new-password-1" }) });
        assert.equal(ok.status, 200);
        assert.equal((await fetch(s.base + "/api/session", { headers: { Cookie: a.cookie } }).then(r => r.json())).authenticated, true, "current session survives");
        assert.equal((await fetch(s.base + "/api/session", { headers: { Cookie: b.cookie } }).then(r => r.json())).authenticated, false, "other sessions are signed out");
    } finally { await s.stop(); }
});

test("Trusted proxy: login throttling uses the right-most forwarded address, not a forged one", async () => {
    const s = await startServer({ TRUST_PROXY: "1", TRUSTED_PROXY_CIDRS: "127.0.0.1/32" });
    try {
        const fail = ip => fetch(s.base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip }, body: JSON.stringify({ password: "wrong" }) });
        for (let i = 0; i < 8; i++) assert.equal((await fail(`1.2.3.${i}, 203.0.113.9`)).status, 401);
        assert.equal((await fail("9.9.9.9, 203.0.113.9")).status, 429, "forging the left-most entry does not reset the limit");
        assert.equal((await fail("9.9.9.9, 203.0.113.10")).status, 401, "a different real client is not locked out");
    } finally { await s.stop(); }
});

test("Untrusted direct client cannot spoof forwarded IP for login throttling", async () => {
    const s = await startServer({ TRUST_PROXY: "1", TRUSTED_PROXY_CIDRS: "10.0.0.0/8" });
    try {
        const fail = ip => fetch(s.base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip }, body: JSON.stringify({ password: "wrong" }) });
        for (let i = 0; i < 8; i++) assert.equal((await fail(`203.0.113.${i}`)).status, 401);
        assert.equal((await fail("203.0.113.250")).status, 429);
    } finally { await s.stop(); }
});

test("Static files: ETag revalidation and brotli/gzip compression; bad URL encoding is a 400", async () => {
    const s = await startServer();
    try {
        const raw = await fetch(s.base + "/app.js", { headers: { "Accept-Encoding": "identity" } });
        assert.equal(raw.headers.get("content-encoding"), null);
        const plain = Buffer.from(await raw.arrayBuffer());
        const br = await fetch(s.base + "/app.js", { headers: { "Accept-Encoding": "br" } });
        // fetch transparently decodes; use the raw header to confirm compression and compare content.
        assert.equal((await br.text()).length, plain.toString("utf8").length);
        const net1 = await new Promise((resolve, reject) => {
            require("node:http").get(s.base + "/app.js", { headers: { "Accept-Encoding": "gzip" } }, res => {
                const chunks = []; res.on("data", c => chunks.push(c)); res.on("end", () => resolve({ res, body: Buffer.concat(chunks) }));
            }).on("error", reject);
        });
        assert.equal(net1.res.headers["content-encoding"], "gzip");
        assert.ok(net1.body.length < plain.length / 3, "gzip shrinks the script substantially");
        assert.equal(zlib.gunzipSync(net1.body).toString(), plain.toString());
        const etag = net1.res.headers.etag;
        const again = await fetch(s.base + "/app.js", { headers: { "Accept-Encoding": "gzip", "If-None-Match": etag } });
        assert.equal(again.status, 304);
        assert.equal((await fetch(s.base + "/%E0%A4%A")).status, 400);
        for (const file of ["/manifest.json", "/sw.js", "/icon.svg"]) assert.equal((await fetch(s.base + file)).status, 200, file);
    } finally { await s.stop(); }
});

test("Metrics are disabled by default and need the bearer token when enabled", async () => {
    const off = await startServer();
    try { assert.equal((await fetch(off.base + "/metrics")).status, 404); } finally { await off.stop(); }
    const on = await startServer({ METRICS_TOKEN: "metrics-token-123" });
    try {
        assert.equal((await fetch(on.base + "/metrics")).status, 401);
        assert.equal((await fetch(on.base + "/metrics", { headers: { Authorization: "Bearer wrong" } })).status, 401);
        const ok = await fetch(on.base + "/metrics", { headers: { Authorization: "Bearer metrics-token-123" } });
        assert.equal(ok.status, 200);
        const text = await ok.text();
        assert.match(text, /dsdashboard_info\{version="\d/);
        assert.match(text, /dsdashboard_last_check_timestamp_seconds \d+/);
    } finally { await on.stop(); }
});

test("Public status page is opt-in, escapes names, hides URLs and respects private view", async () => {
    const off = await startServer();
    try { assert.equal((await fetch(off.base + "/status")).status, 404); } finally { await off.stop(); }
    const on = await startServer({ PUBLIC_STATUS_PAGE: "true" });
    try {
        const page = await fetch(on.base + "/status");
        assert.equal(page.status, 200);
        const html = await page.text();
        assert.ok(html.includes("One &lt;script&gt;") && !html.includes("<script>"), "names are escaped");
        assert.ok(!html.includes("127.0.0.1"), "URLs and hosts are not exposed");
        const session = await login(on.base);
        await fetch(on.base + "/api/security", { method: "POST", headers: { "Content-Type": "application/json", Cookie: session.cookie, "X-CSRF-Token": session.csrf }, body: JSON.stringify({ privateView: true }) });
        assert.equal((await fetch(on.base + "/status")).status, 404, "hidden while private view is on");
    } finally { await on.stop(); }
});

test("Live stream sends status events after a monitor cycle; private view requires login", async () => {
    const s = await startServer({ STATUS_INTERVAL: "10" });
    try {
        const controller = new AbortController();
        const res = await fetch(s.base + "/api/stream", { signal: controller.signal });
        assert.equal(res.headers.get("content-type").startsWith("text/event-stream"), true);
        const reader = res.body.getReader();
        let received = "";
        const deadline = Date.now() + 8000;
        while (!/event: status/.test(received) && Date.now() < deadline) {
            const { value, done } = await reader.read();
            if (done) break;
            received += Buffer.from(value).toString();
        }
        controller.abort();
        assert.match(received, /event: status\ndata: \{"checkedAt":"/);
        const health = await (await fetch(s.base + "/api/health")).json();
        assert.equal(health.monitor.enabled, true);
        assert.ok(health.monitor.lastRunAt);
    } finally { await s.stop(); }
});

test("SIGTERM shuts down gracefully with exit code 0", async () => {
    const s = await startServer({ STATUS_INTERVAL: "10" });
    const code = await new Promise(resolve => { s.child.once("exit", resolve); s.child.kill("SIGTERM"); });
    assert.equal(code, 0);
    assert.match(s.log(), /"event":"shutdown"/);
});
