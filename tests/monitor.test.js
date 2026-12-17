"use strict";
// Environment must be set before the checker module is loaded (it reads paths at require time).
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsdashboard-monitor-"));
Object.assign(process.env, {
    CONFIG_PATH: path.join(dir, "config.json"),
    STATUS_PATH: path.join(dir, "status.json"),
    HISTORY_PATH: path.join(dir, "history.json"),
    EVENTS_PATH: path.join(dir, "events.json"),
    STATUS_FAILURE_THRESHOLD: "2"
});
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { checkItem, run, readEvents, updateHistory, historySummary, applyFailureThreshold, monitorHealth } = require("../status-checker");

const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const close = server => new Promise(resolve => server.close(resolve));
const writeConfig = items => fs.writeFileSync(process.env.CONFIG_PATH, JSON.stringify({ sections: [{ id: "s", title: "S", items }] }));
const readStatus = () => JSON.parse(fs.readFileSync(process.env.STATUS_PATH, "utf8"));

test("Retry threshold hides one-off failures; confirmed outage and recovery create events", async () => {
    let code = 200;
    const server = http.createServer((req, res) => { res.writeHead(code); res.end("ok"); });
    const port = await listen(server);
    try {
        writeConfig([
            { id: "slow", name: "Default threshold", url: `http://127.0.0.1:${port}/`, checkType: "http" },
            { id: "fast", name: "Immediate", url: `http://127.0.0.1:${port}/`, checkType: "http", failureThreshold: 1 }
        ]);
        await run({ skipNotifications: true });                      // baseline, no events
        assert.equal(readStatus()._details.slow.state, "online");
        assert.equal(readEvents().length, 0);
        code = 503;
        await run({ skipNotifications: true });
        let status = readStatus()._details;
        assert.equal(status.slow.state, "online", "first failure is only a retry");
        assert.match(status.slow.message, /retry 1\/2/);
        assert.equal(status.fast.state, "offline", "threshold 1 reports immediately");
        await run({ skipNotifications: true });
        assert.equal(readStatus()._details.slow.state, "offline", "second consecutive failure confirms the outage");
        code = 200;
        await run({ skipNotifications: true });
        status = readStatus()._details;
        assert.equal(status.slow.state, "online");
        assert.equal(status.slow.failures, 0);
        const events = readEvents().filter(e => e.id === "slow");
        assert.deepEqual(events.map(e => e.to), ["offline", "online"]);
    } finally { await close(server); }
});

test("Webhook notification is sent on confirmed state change only", async () => {
    const received = [];
    const hook = http.createServer((req, res) => { let b = ""; req.on("data", c => b += c); req.on("end", () => { received.push(JSON.parse(b)); res.end("ok"); }); });
    const hookPort = await listen(hook);
    let code = 200;
    const target = http.createServer((req, res) => { res.writeHead(code); res.end("x"); });
    const port = await listen(target);
    process.env.NOTIFY_WEBHOOK_URL = `http://127.0.0.1:${hookPort}/hook`;
    try {
        fs.rmSync(process.env.STATUS_PATH, { force: true });
        writeConfig([{ id: "n1", name: "Notified", url: `http://127.0.0.1:${port}/`, checkType: "http", failureThreshold: 1 }]);
        await run();
        code = 500;
        await run();
        for (let i = 0; i < 50 && !received.length; i++) await new Promise(r => setTimeout(r, 40));
        assert.equal(received.length, 1);
        assert.equal(received[0].to, "offline");
        assert.match(received[0].title, /^DOWN: Notified/);
    } finally { delete process.env.NOTIFY_WEBHOOK_URL; await close(hook); await close(target); }
});

test("Expected text, query in check path and redirect following", async () => {
    const seen = [];
    const server = http.createServer((req, res) => {
        seen.push(req.url);
        if (req.url === "/old") { res.writeHead(302, { Location: "/new" }); res.end(); return; }
        res.writeHead(200); res.end("hello world");
    });
    const port = await listen(server);
    const base = { id: "t", url: `http://127.0.0.1:${port}`, checkType: "http" };
    try {
        assert.equal((await checkItem({ ...base, expectedText: "world" })).state, "online");
        const missing = await checkItem({ ...base, expectedText: "absent" });
        assert.equal(missing.state, "offline");
        assert.match(missing.message, /expected text/);
        await checkItem({ ...base, checkPath: "/health?full=1" });
        assert.ok(seen.includes("/health?full=1"));
        assert.equal((await checkItem({ ...base, checkPath: "/old", expectedStatus: 200 })).state, "offline");
        assert.equal((await checkItem({ ...base, checkPath: "/old", expectedStatus: 200, followRedirects: true })).state, "online");
    } finally { await close(server); }
});

test("Warnings count as available in uptime; threshold helper ignores unknown/maintenance", () => {
    const t = new Date();
    let history = updateHistory({}, { a: { state: "warning" } }, t);
    history = updateHistory(history, { a: { state: "online" } }, t);
    assert.equal(historySummary(history).a["24h"].uptime, 100);
    const detail = applyFailureThreshold({}, { state: "unknown" }, { state: "online", failures: 1 });
    assert.equal(detail.state, "unknown");
    assert.equal(monitorHealth().enabled, false);
});

test("TLS certificate check on a TCP port (skipped when openssl is unavailable)", async t => {
    const { spawnSync } = require("node:child_process");
    const key = path.join(dir, "k.pem"), cert = path.join(dir, "c.pem");
    const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "10", "-subj", "/CN=localhost"]);
    if (made.status !== 0) return t.skip("openssl not available");
    const https = require("node:https");
    const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => res.end("ok"));
    const port = await listen(server);
    try {
        const strict = await checkItem({ id: "x", url: "127.0.0.1", checkType: "tcp", checkPort: port, tlsCheck: true });
        assert.equal(strict.state, "offline", "self-signed certificate is rejected by default");
        const relaxed = await checkItem({ id: "x", url: "127.0.0.1", checkType: "tcp", checkPort: port, tlsCheck: true, allowSelfSigned: true, tlsWarnDays: 30 });
        assert.equal(relaxed.state, "warning", "certificate expiring in 10 days warns");
        assert.ok(relaxed.tlsDaysRemaining <= 10);
        const http = await checkItem({ id: "y", url: `https://127.0.0.1:${port}/`, checkType: "http", allowSelfSigned: true, tlsWarnDays: 5 });
        assert.equal(http.state, "online");
        assert.ok(Number.isFinite(http.tlsDaysRemaining), "HTTPS check still reports certificate days after early body discard");
    } finally { await close(server); }
});

// An interrupted HTTP response must never be treated as a successful text match.
test("HTTP expected text rejects truncated and oversized responses", async () => {
    const http = require("node:http");
    const { httpCheck } = require("../status-checker");
    const server = http.createServer((req, res) => {
        if (req.url === "/truncated") {
            res.writeHead(200, { "Content-Length": "10000" });
            res.write("healthy");
            res.destroy();
        } else {
            res.writeHead(200);
            res.end("healthy".repeat(50000));
        }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
        const port = server.address().port;
        for (const route of ["truncated", "large"]) {
            const result = await httpCheck({ url: `http://127.0.0.1:${port}/${route}`, expectedText: "healthy" }, 3000);
            assert.equal(result.state, "offline", `${route} must not pass`);
        }
    } finally { await new Promise(resolve => server.close(resolve)); }
});
