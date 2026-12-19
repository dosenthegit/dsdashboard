"use strict";
// 4.3.1 server-level regression tests (PoCs from the 4.3.0 cross-review turned into tests that expect the CORRECTED behavior).
// F01/C04 lost update, N04 U+FFFD, C05 corruption, N07 HEAD health, N06 login limiter, N11 hash upgrade, F07 cookies,
// CSRF on logout, SSE shutdown, N08 icon caching/auth, F08, backups (manual vs automatic), manual monitor trigger.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const PASSWORD = "test-password-very-strong-123";

const freePort = () => new Promise(resolve => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
async function startServer({ config, env = {}, prepare } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsdashboard-regsrv-"));
    const site = path.join(dir, "site"), data = path.join(dir, "data");
    fs.mkdirSync(site, { recursive: true }); fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(site, "config.json"), JSON.stringify(config || { sections: [{ id: "s", title: "S", items: [{ id: "a", name: "A", url: "127.0.0.1", checkType: "icmp" }] }] }));
    if (prepare) prepare({ dir, site, data });
    const port = await freePort();
    const child = spawn(process.execPath, ["server.js"], {
        cwd: root, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, PORT: String(port), SITE_DIR: site, DATA_DIR: data, DASHBOARD_ADMIN_PASSWORD: PASSWORD, STATUS_INTERVAL: "0", DASHBOARD_SCRYPT_LOG2_N: "14", HISTORY_PATH: path.join(data, "status-history.json"), ...env }
    });
    let log = ""; child.stdout.on("data", d => log += d); child.stderr.on("data", d => log += d);
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/version")).ok) break; } catch (_) { /* starting */ } await new Promise(r => setTimeout(r, 60)); }
    const api = async (url, { method = "GET", body, headers = {}, raw } = {}) => {
        const response = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...headers }, body: raw !== undefined ? raw : (body === undefined ? undefined : JSON.stringify(body)), redirect: "manual" });
        const text = await response.text(); let json = null; try { json = JSON.parse(text); } catch (_) { /* not json */ }
        return { status: response.status, headers: response.headers, body: json, text };
    };
    const login = async (extra = {}) => {
        const r = await api("/api/login", { method: "POST", body: { password: PASSWORD }, headers: extra });
        assert.equal(r.status, 200, r.text);
        return { cookie: r.headers.get("set-cookie").split(";")[0], csrf: r.body.csrfToken, setCookie: r.headers.get("set-cookie") };
    };
    const authOf = s => ({ Cookie: s.cookie, "X-CSRF-Token": s.csrf });
    const stop = async () => { child.kill("SIGTERM"); await new Promise(r => { if (child.exitCode !== null) r(); else { child.once("exit", r); setTimeout(r, 3000); } }); fs.rmSync(dir, { recursive: true, force: true }); };
    return { base, dir, site, data, api, login, authOf, stop, log: () => log, child, port };
}

test("F01/C04: two stale clients cannot overwrite each other (409), missing revision is 428, rejected saves leave no backup", async () => {
    const s = await startServer();
    try {
        const sess = await s.login(); const auth = s.authOf(sess);
        const first = (await s.api("/api/config")).body;       // both clients load the same revision
        const second = (await s.api("/api/config")).body;
        assert.equal(first.revision, second.revision);
        const a = JSON.parse(JSON.stringify(first.config)); a.sections[0].title = "Client A";
        const b = JSON.parse(JSON.stringify(second.config)); b.sections[0].items[0].name = "Client B";
        const saveA = await s.api("/api/save-config", { method: "POST", headers: auth, body: { config: a, baseRevision: first.revision } });
        assert.equal(saveA.status, 200);
        assert.notEqual(saveA.body.revision, first.revision);
        const backupsBefore = (await s.api("/api/backups", { headers: auth })).body.backups.length;
        const saveB = await s.api("/api/save-config", { method: "POST", headers: auth, body: { config: b, baseRevision: second.revision } });
        assert.equal(saveB.status, 409, "stale client is rejected, not silently applied");
        assert.equal(saveB.body.code, "revision_conflict");
        assert.equal((await s.api("/api/backups", { headers: auth })).body.backups.length, backupsBefore, "a rejected save creates no backup");
        const disk = JSON.parse(fs.readFileSync(path.join(s.site, "config.json"), "utf8"));
        assert.equal(disk.sections[0].title, "Client A"); assert.equal(disk.sections[0].items[0].name, "A", "client A's change is intact, B's was not merged in");
        assert.equal((await s.api("/api/save-config", { method: "POST", headers: auth, body: a })).status, 428, "revision is mandatory");
        assert.equal((await s.api("/api/save-config", { method: "POST", headers: { ...auth, "If-Match": `"${saveA.body.revision}"` }, body: a })).status, 200, "If-Match header also works");
        assert.equal((await s.api("/api/save-config", { method: "POST", headers: auth, body: { config: a, baseRevision: "f".repeat(64) } })).status, 409);
        // restore needs the revision as well
        const name = (await s.api("/api/backups", { headers: auth })).body.backups[0].name;
        assert.equal((await s.api("/api/restore", { method: "POST", headers: auth, body: { name } })).status, 428);
        const current = (await s.api("/api/config")).body.revision;
        assert.equal((await s.api("/api/restore", { method: "POST", headers: auth, body: { name, baseRevision: "e".repeat(64) } })).status, 409);
        assert.equal((await s.api("/api/restore", { method: "POST", headers: auth, body: { name, baseRevision: current } })).status, 200);
    } finally { await s.stop(); }
});

test("F01/C04: concurrent saves are serialized (exactly one wins per revision) and a lost response is idempotent via saveId", async () => {
    const s = await startServer();
    try {
        const sess = await s.login(); const auth = s.authOf(sess);
        const { config, revision } = (await s.api("/api/config")).body;
        const results = await Promise.all(Array.from({ length: 8 }, (_, i) => { const c = JSON.parse(JSON.stringify(config)); c.sections[0].title = `T${i}`; return s.api("/api/save-config", { method: "POST", headers: auth, body: { config: c, baseRevision: revision } }); }));
        assert.equal(results.filter(r => r.status === 200).length, 1);
        assert.equal(results.filter(r => r.status === 409).length, 7);
        // lost response: the same saveId is acknowledged, not applied twice and not a conflict
        const cur = (await s.api("/api/config")).body;
        const c2 = JSON.parse(JSON.stringify(cur.config)); c2.sections[0].title = "Once";
        const saveId = "retry-" + crypto.randomBytes(6).toString("hex");
        const one = await s.api("/api/save-config", { method: "POST", headers: auth, body: { config: c2, baseRevision: cur.revision, saveId } });
        const again = await s.api("/api/save-config", { method: "POST", headers: auth, body: { config: c2, baseRevision: cur.revision, saveId } });
        assert.equal(one.status, 200); assert.equal(again.status, 200); assert.equal(again.body.alreadyApplied, true); assert.equal(again.body.revision, one.body.revision);
        assert.equal((await s.api("/api/config")).body.saveId, saveId, "GET reports the id of the last save so the client can reconcile");
    } finally { await s.stop(); }
});

test("N04: a ~100 KB config with multi-byte text survives repeated saves without U+FFFD; invalid UTF-8 and oversize are rejected", async () => {
    const items = Array.from({ length: 300 }, (_, i) => ({ id: `h${i}`, name: `Värd ${i} åäö €😀`, description: "Beskrivning med åäö €😀 ".repeat(7), url: `10.0.${i % 250}.${(i % 200) + 1}`, checkType: "icmp" }));
    const s = await startServer({ config: { sections: [{ id: "big", title: "Stor sektion åäö", items: items.slice(0, 150) }, { id: "big2", title: "Sektion två €", items: items.slice(150).map((x, i) => ({ ...x, id: `g${i}` })) }] } });
    try {
        const sess = await s.login(); const auth = s.authOf(sess);
        let cur = (await s.api("/api/config")).body;
        for (let i = 0; i < 6; i++) {
            const body = JSON.stringify({ config: cur.config, baseRevision: cur.revision });
            assert.ok(Buffer.byteLength(body) > 90 * 1024 && Buffer.byteLength(body) < 1024 * 1024);
            const r = await s.api("/api/save-config", { method: "POST", headers: auth, raw: body });
            assert.equal(r.status, 200, r.text.slice(0, 200));
            const disk = fs.readFileSync(path.join(s.site, "config.json"), "utf8");
            assert.equal(disk.includes("\uFFFD"), false, `save ${i}: no replacement characters on disk`);
            cur = { config: r.body.config, revision: r.body.revision };
        }
        assert.equal((await s.api("/api/save-config", { method: "POST", headers: auth, raw: Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xc3, 0x28, 0x22, 0x7d]) })).status, 400);
        const huge = await s.api("/api/save-config", { method: "POST", headers: auth, raw: JSON.stringify({ x: "y".repeat(1100 * 1024) }) });
        assert.equal(huge.status, 413);
        assert.equal((await s.api("/api/version")).status, 200, "server healthy after a 413");
    } finally { await s.stop(); }
});

test("C05: a corrupt config is reported, never replaced by an empty one; saving is blocked, restore works, health degrades", async () => {
    const s = await startServer();
    try {
        const sess = await s.login(); const auth = s.authOf(sess);
        const good = (await s.api("/api/config")).body;
        assert.equal((await s.api("/api/backup", { method: "POST", headers: auth })).status, 200);
        const backupName = (await s.api("/api/backups", { headers: auth })).body.backups[0].name;
        fs.writeFileSync(path.join(s.site, "config.json"), '{"sections": [ {"id": "x", ');
        const view = (await s.api("/api/config")).body;
        assert.equal(view.degraded.code, "config_corrupt"); assert.equal(view.editable, false);
        assert.deepEqual(view.config, good.config, "last known good configuration is shown, not an empty one");
        const save = await s.api("/api/save-config", { method: "POST", headers: auth, body: { config: good.config, baseRevision: view.revision } });
        assert.equal(save.status, 503); assert.equal(save.body.code, "config_corrupt");
        assert.equal(fs.readFileSync(path.join(s.site, "config.json"), "utf8"), '{"sections": [ {"id": "x", ', "file untouched");
        const health = await s.api("/api/health");
        assert.equal(health.status, 503); assert.ok(health.body.problems.some(p => p.code === "config_corrupt"));
        const restore = await s.api("/api/restore", { method: "POST", headers: auth, body: { name: backupName, baseRevision: view.revision } });
        assert.equal(restore.status, 200, restore.text);
        assert.equal((await s.api("/api/health")).status, 200);
    } finally { await s.stop(); }
});

test("N07: HEAD and GET /api/health are unauthenticated, identical in status, bodyless for HEAD; one offline service is not unhealthy", async () => {
    const s = await startServer({ env: { STATUS_INTERVAL: "60" } });
    try {
        const get = await fetch(s.base + "/api/health"); const head = await fetch(s.base + "/api/health", { method: "HEAD" });
        assert.equal(head.status, get.status); assert.equal(head.status, 200);
        assert.equal((await head.text()), ""); assert.equal(head.headers.get("content-type"), get.headers.get("content-type"));
        const body = await get.json(); assert.equal(body.healthy, true); assert.ok(!JSON.stringify(body).match(/password|token|secret/i));
        const metricsLeak = await s.api("/metrics"); assert.equal(metricsLeak.status, 404);
        // private view must not make the health check fail with 401
        const sess = await s.login();
        assert.equal((await s.api("/api/security", { method: "POST", headers: s.authOf(sess), body: { privateView: true } })).status, 200);
        assert.equal((await fetch(s.base + "/api/health", { method: "HEAD" })).status, 200);
    } finally { await s.stop(); }
});

test("N11: a 4.3.0 password hash still works and is upgraded to the versioned format after a successful login", async () => {
    const salt = "legacy-salt-value";
    const legacy = { algorithm: "scrypt", salt, hash: crypto.scryptSync("legacy-password-123456", salt, 64).toString("base64") };
    const s = await startServer({ env: { DASHBOARD_ADMIN_PASSWORD: "", DASHBOARD_SCRYPT_LOG2_N: "15" }, prepare: ({ data }) => fs.writeFileSync(path.join(data, "security.json"), JSON.stringify({ password: legacy, sessionTimeoutMinutes: 30, privateView: false })) });
    try {
        assert.equal((await s.api("/api/login", { method: "POST", body: { password: "wrong-password-xxxxxxxx" } })).status, 401);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.data, "security.json"), "utf8")).password, legacy, "failed login leaves the hash alone");
        const ok = await s.api("/api/login", { method: "POST", body: { password: "legacy-password-123456" } });
        assert.equal(ok.status, 200);
        const upgraded = JSON.parse(fs.readFileSync(path.join(s.data, "security.json"), "utf8")).password;
        assert.equal(upgraded.version, 2); assert.equal(upgraded.N, 32768);
        assert.equal((await s.api("/api/login", { method: "POST", body: { password: "legacy-password-123456" } })).status, 200, "login works with the upgraded hash");
        assert.equal(fs.statSync(path.join(s.data, "security.json")).mode & 0o777, 0o600);
    } finally { await s.stop(); }
});

test("N06: login limiter — Retry-After, shared-IP lockout does not block a known-good client, memory bounded", async () => {
    const s = await startServer({ env: { TRUST_PROXY: "1", TRUSTED_PROXY_CIDRS: "127.0.0.0/8" } });
    try {
        // known-good client signs in first
        const good = await s.login({ "X-Forwarded-For": "203.0.113.7" });
        assert.ok(good.cookie);
        // 8 failures from one address -> 429 with Retry-After for that address
        for (let i = 0; i < 8; i++) assert.equal((await s.api("/api/login", { method: "POST", body: { password: "nope-nope-nope-nope" }, headers: { "X-Forwarded-For": "198.51.100.9" } })).status, 401);
        const blocked = await s.api("/api/login", { method: "POST", body: { password: PASSWORD }, headers: { "X-Forwarded-For": "198.51.100.9" } });
        assert.equal(blocked.status, 429); assert.ok(Number(blocked.headers.get("retry-after")) > 0);
        // a distributed guessing run exhausts the global ceiling (60) from rotating addresses ...
        for (let i = 0; i < 70; i++) await s.api("/api/login", { method: "POST", body: { password: "nope-nope-nope-nope" }, headers: { "X-Forwarded-For": `192.0.2.${i + 1}` } });
        const stranger = await s.api("/api/login", { method: "POST", body: { password: PASSWORD }, headers: { "X-Forwarded-For": "192.0.2.250" } });
        assert.equal(stranger.status, 429, "unknown client is throttled by the global ceiling");
        assert.ok(Number(stranger.headers.get("retry-after")) > 0);
        // ... but the owner who has logged in from their address before is not locked out
        assert.equal((await s.api("/api/login", { method: "POST", body: { password: PASSWORD }, headers: { "X-Forwarded-For": "203.0.113.7" } })).status, 200);
        // forged forwarding headers from an UNTRUSTED peer are ignored: covered by the unit-level proxy tests of 4.3.0
        // IPv6: addresses in one /64 share a bucket
        for (let i = 0; i < 8; i++) await s.api("/api/login", { method: "POST", body: { password: "nope-nope-nope-nope" }, headers: { "X-Forwarded-For": `2001:db8:1:2::${i + 1}` } });
        assert.equal((await s.api("/api/login", { method: "POST", body: { password: PASSWORD }, headers: { "X-Forwarded-For": "2001:db8:1:2:ffff::9" } })).status, 429, "rotating inside a /64 does not reset the limit");
    } finally { await s.stop(); }
});

test("F07: COOKIE_SECURE auto sets Secure only for trusted-proxy HTTPS; true/false are explicit; HSTS follows", async () => {
    const proxied = await startServer({ env: { TRUST_PROXY: "1", TRUSTED_PROXY_CIDRS: "127.0.0.0/8" } });
    try {
        const plain = await proxied.api("/api/login", { method: "POST", body: { password: PASSWORD } });
        assert.ok(!/;\s*Secure/i.test(plain.headers.get("set-cookie")), "plain HTTP LAN login works (no Secure cookie)");
        assert.equal(plain.headers.get("strict-transport-security"), null);
        const https = await proxied.api("/api/login", { method: "POST", body: { password: PASSWORD }, headers: { "X-Forwarded-Proto": "https" } });
        assert.match(https.headers.get("set-cookie"), /;\s*Secure/i); assert.match(https.headers.get("strict-transport-security") || "", /max-age/);
        const spoof = await proxied.api("/api/login", { method: "POST", body: { password: PASSWORD }, headers: { "X-Forwarded-Proto": "http" } });
        assert.ok(!/;\s*Secure/i.test(spoof.headers.get("set-cookie")));
    } finally { await proxied.stop(); }
    const untrusted = await startServer();   // no trusted proxy configured: the header is attacker-controlled and must be ignored
    try {
        const r = await untrusted.api("/api/login", { method: "POST", body: { password: PASSWORD }, headers: { "X-Forwarded-Proto": "https" } });
        assert.ok(!/;\s*Secure/i.test(r.headers.get("set-cookie")), "unverified X-Forwarded-Proto is ignored");
    } finally { await untrusted.stop(); }
    for (const [value, expectSecure] of [["true", true], ["false", false]]) {
        const s = await startServer({ env: { COOKIE_SECURE: value } });
        try { const r = await s.api("/api/login", { method: "POST", body: { password: PASSWORD } }); assert.equal(/;\s*Secure/i.test(r.headers.get("set-cookie")), expectSecure); }
        finally { await s.stop(); }
    }
});

test("CSRF/auth ordering: logout needs the token, mutations check auth+CSRF before backup existence, SSE closes on logout/private-mode/password change", async () => {
    const s = await startServer();
    try {
        const sess = await s.login(); const auth = s.authOf(sess);
        assert.equal((await s.api("/api/logout", { method: "POST", headers: { Cookie: sess.cookie } })).status, 403, "cross-site logout is refused");
        assert.equal((await s.api("/api/session", { headers: { Cookie: sess.cookie } })).body.authenticated, true, "session survived the forged logout");
        // existence must not be revealed to unauthenticated or CSRF-less callers
        assert.equal((await s.api("/api/backup/config-20200101-000000-000.json", { method: "DELETE" })).status, 401);
        assert.equal((await s.api("/api/backup/config-20200101-000000-000.json", { method: "DELETE", headers: { Cookie: sess.cookie } })).status, 403);
        assert.equal((await s.api("/api/backup/config-20200101-000000-000.json", { method: "DELETE", headers: auth })).status, 404);
        assert.equal((await s.api("/api/restore", { method: "POST", body: { name: "config-20200101-000000-000.json" } })).status, 401);
        // SSE: stream opened by the session is closed on logout
        const open = (headers = {}) => new Promise((resolve, reject) => { const req = http.get(s.base + "/api/stream", { headers }, res => resolve({ req, res })); req.on("error", reject); });
        const ended = ({ res }) => new Promise(resolve => { res.resume(); res.on("close", () => resolve("closed")); res.on("end", () => resolve("closed")); setTimeout(() => resolve("open"), 1500); });
        const anon = await open();
        const mine = await open({ Cookie: sess.cookie });
        assert.equal(anon.res.statusCode, 200);
        // turning private view on closes anonymous streams but not the signed-in one
        const anonEnded = ended(anon);
        assert.equal((await s.api("/api/security", { method: "POST", headers: auth, body: { privateView: true } })).status, 200);
        assert.equal(await anonEnded, "closed", "anonymous stream closed when private view is enabled");
        assert.equal((await s.api("/api/stream")).status, 401);
        const pending = ended(mine);
        assert.equal((await s.api("/api/logout", { method: "POST", headers: auth })).status, 200);
        assert.equal(await pending, "closed", "stream closed on logout");
        // password change closes streams of other sessions
        const a = await s.login(), b = await s.login();
        const streamB = await open({ Cookie: b.cookie }); const waitB = ended(streamB);
        const change = await s.api("/api/security", { method: "POST", headers: s.authOf(a), body: { currentPassword: PASSWORD, newPassword: "a-brand-new-long-password-1" } });
        assert.equal(change.status, 200);
        assert.equal(await waitB, "closed", "other session's stream closed after password change");
        assert.equal((await s.api("/api/session", { headers: { Cookie: b.cookie } })).body.authenticated, false);
        anon.req.destroy(); mine.req.destroy(); streamB.req.destroy();
    } finally { await s.stop(); }
});

test("SSE limits: per-client cap (429) and no leak after clients disconnect", async () => {
    const s = await startServer({ env: { SSE_MAX_PER_CLIENT: "3" } });
    try {
        const open = () => new Promise((resolve, reject) => { const req = http.get(s.base + "/api/stream", res => resolve({ req, res })); req.on("error", reject); });
        const opened = []; for (let i = 0; i < 3; i++) opened.push(await open());
        assert.equal((await open()).res.statusCode, 429);
        opened.forEach(o => o.req.destroy());
        await new Promise(r => setTimeout(r, 200));
        const again = await open(); assert.equal(again.res.statusCode, 200); again.req.destroy();
    } finally { await s.stop(); }
});

test("N08/F08/F03: icons — private view requires auth before cache/upstream and is private,no-store; public view is cacheable; unknown slugs never reach upstream", async () => {
    const upstreamHits = [];
    const upstream = http.createServer((req, res) => {
        upstreamHits.push(req.url);
        if (req.url === "/tree.json") { res.writeHead(200); return res.end(JSON.stringify({ svg: Array.from({ length: 150 }, (_, i) => `ic${i}.svg`).concat(["real.svg"]), png: [], webp: [] })); }
        if (req.url === "/svg/real.svg") { res.writeHead(200); return res.end('<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>'); }
        res.writeHead(404); res.end();
    });
    await new Promise(r => upstream.listen(0, "127.0.0.1", r));
    const s = await startServer({ env: { PUBLIC_DIR: path.join(root, "site"), DASHBOARD_ICON_ORIGIN: `http://127.0.0.1:${upstream.address().port}` } });
    try {
        const pub = await s.api("/icons/real.svg");
        assert.equal(pub.status, 200); assert.match(pub.headers.get("cache-control"), /public/); assert.match(pub.headers.get("content-security-policy"), /sandbox/);
        for (let i = 0; i < 10; i++) assert.equal((await s.api(`/icons/nothere${i}.svg`)).status, 404);
        assert.equal(upstreamHits.filter(u => u.includes("nothere")).length, 0, "unknown icons never cause upstream requests");
        const sess = await s.login();
        assert.equal((await s.api("/api/security", { method: "POST", headers: s.authOf(sess), body: { privateView: true } })).status, 200);
        const before = upstreamHits.length;
        const anon = await s.api("/icons/real.svg"); assert.equal(anon.status, 401, "private view: no icon without a session, even if cached");
        assert.equal((await s.api("/icons/ic5.svg")).status, 401); assert.equal(upstreamHits.length, before, "unauthenticated request did not reach upstream");
        const mine = await s.api("/icons/real.svg", { headers: { Cookie: sess.cookie } });
        assert.equal(mine.status, 200); assert.match(mine.headers.get("cache-control"), /private, no-store/);
        const fav = await s.api("/favicons/" + "a".repeat(64) + ".png"); assert.equal(fav.status, 401);
        const sw = await s.api("/sw.js"); assert.equal(sw.status, 200);
        assert.match(sw.text, /dsdashboard-shell-v2/, "service worker cache was bumped");
        assert.ok(!/api\//.test(sw.text.replace(/\/\/.*$/gm, "").replace(/never[^\n]*/g, "")) || /SHELL\.includes/.test(sw.text), "service worker only handles the shell list");
    } finally { await s.stop(); await new Promise(r => upstream.close(r)); }
});

test("F02: manual monitor run — authenticated, CSRF-protected, rate limited; standalone checker refuses while the built-in monitor owns the lock", async () => {
    const target = http.createServer((req, res) => { res.writeHead(200); res.end("ok"); });
    await new Promise(r => target.listen(0, "127.0.0.1", r));
    const cfg = { sections: [{ id: "s", title: "S", items: [{ id: "t", name: "T", url: `http://127.0.0.1:${target.address().port}/`, checkType: "http" }] }] };
    const s = await startServer({ config: cfg, env: { STATUS_INTERVAL: "60", MONITOR_LOCK_PATH: undefined } });
    try {
        assert.equal((await s.api("/api/monitor/run", { method: "POST" })).status, 401);
        const sess = await s.login();
        assert.equal((await s.api("/api/monitor/run", { method: "POST", headers: { Cookie: sess.cookie } })).status, 403);
        for (let i = 0; i < 100 && JSON.stringify((await s.api("/api/status")).body?.status?._details || {}) === "{}"; i++) await new Promise(r => setTimeout(r, 100));
        const run = await s.api("/api/monitor/run", { method: "POST", headers: s.authOf(sess) });
        assert.equal(run.status, 202, run.text); assert.ok(["started", "queued", "already-queued"].includes(run.body.state));
        assert.equal((await s.api("/api/monitor/run", { method: "POST", headers: s.authOf(sess) })).status, 429, "rapid repeats are rate limited");
        const lock = JSON.parse(fs.readFileSync(path.join(s.data, "monitor.lock"), "utf8")); assert.equal(lock.pid, s.child.pid);
        const standalone = await new Promise(resolve => { const c = spawn(process.execPath, ["status-checker.js"], { cwd: root, env: { ...process.env, CONFIG_PATH: path.join(s.site, "config.json"), STATUS_PATH: path.join(s.site, "status.json"), HISTORY_PATH: path.join(s.data, "status-history.json"), EVENTS_PATH: path.join(s.data, "events.json") }, stdio: "pipe" }); let err = ""; c.stderr.on("data", d => err += d); c.on("exit", code => resolve({ code, err })); });
        assert.equal(standalone.code, 3); assert.match(standalone.err, /owned by another process/);
        const metrics = await s.api("/metrics"); assert.equal(metrics.status, 404);
        // graceful shutdown releases the lock
        s.child.kill("SIGTERM"); await new Promise(r => s.child.once("exit", r));
        assert.equal(fs.existsSync(path.join(s.data, "monitor.lock")), false, "lock released on shutdown");
    } finally { await s.stop(); await new Promise(r => target.close(r)); }
});

test("Backups: manual backups are never pruned by retention; names are validated", async () => {
    const s = await startServer({ env: { BACKUP_MAX_FILES: "5" } });
    try {
        const sess = await s.login(); const auth = s.authOf(sess);
        const manual = await s.api("/api/backup", { method: "POST", headers: auth });
        assert.match(manual.body.name, /-manual\.json$/); assert.equal(manual.body.type, "manual");
        let cur = (await s.api("/api/config")).body;
        for (let i = 0; i < 12; i++) { const c = JSON.parse(JSON.stringify(cur.config)); c.sections[0].title = `v${i}`; const r = await s.api("/api/save-config", { method: "POST", headers: auth, body: { config: c, baseRevision: cur.revision } }); cur = { config: r.body.config, revision: r.body.revision }; }
        const list = (await s.api("/api/backups", { headers: auth })).body.backups;
        assert.ok(list.some(b => b.name === manual.body.name), "manual backup survived 12 automatic backups");
        assert.equal(list.filter(b => b.type === "automatic").length, 5);
        for (const bad of ["../x", "config-1.json", "config-20200101-000000-000-manual.json.bak", "config-20200101-000000-000-evil.json"]) assert.equal((await s.api(`/api/backup/${encodeURIComponent(bad)}`, { headers: auth })).status, 404);
        // backup files are not world-readable
        assert.equal(fs.statSync(path.join(s.data, "backups", manual.body.name)).mode & 0o777, 0o600);
    } finally { await s.stop(); }
});

test("F15: logs are single-line JSON without secrets or control characters", async () => {
    const s = await startServer();
    try {
        await s.api("/api/login", { method: "POST", body: { password: "definitely-wrong-password" } });
        const sess = await s.login();
        await s.api("/api/save-config", { method: "POST", headers: s.authOf(sess), body: { config: { sections: [] }, baseRevision: "0".repeat(64) } });
        const log = s.log();
        assert.ok(!log.includes("definitely-wrong-password") && !log.includes(PASSWORD) && !log.includes(sess.csrf) && !log.includes(sess.cookie.split("=")[1]));
        for (const line of log.split("\n").filter(Boolean)) if (line.startsWith("{")) JSON.parse(line);
        assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(log));
    } finally { await s.stop(); }
});

test("4.3.3: concurrent password changes cannot both succeed", async () => {
    const s = await startServer();
    try {
        const a = await s.login();
        const results = await Promise.all(["new-password-long-111", "new-password-long-222"].map(newPassword => s.api("/api/security", {method:"POST", headers:s.authOf(a), body:{currentPassword:PASSWORD,newPassword}})));
        assert.equal(results.filter(r => r.status === 200).length, 1);
        assert.ok(results.every(r => [200,401,409].includes(r.status)));
        assert.equal((await s.api("/api/login", {method:"POST",body:{password:PASSWORD}})).status,401);
    } finally { await s.stop(); }
});
test("4.3.3: parallel failed logins respect per-key limit", async () => {
    const s = await startServer();
    try {
        const results = await Promise.all(Array.from({length:16}, () => s.api("/api/login", {method:"POST",body:{password:"wrong-password"}})));
        assert.equal(results.filter(r => r.status === 401).length,8);
        assert.equal(results.filter(r => r.status === 429).length,8);
    } finally { await s.stop(); }
});
