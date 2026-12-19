"use strict";
// 4.3.1 regression tests for the monitor (F02, F04, F06, F13, F14, N01, N02, N03, N05, N12, C03, C05).
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsdashboard-regmon-"));
Object.assign(process.env, {
    CONFIG_PATH: path.join(dir, "config.json"), STATUS_PATH: path.join(dir, "status.json"),
    HISTORY_PATH: path.join(dir, "history.json"), EVENTS_PATH: path.join(dir, "events.json"),
    STATUS_FAILURE_THRESHOLD: "2", STATUS_TIMEOUT: "2", STATUS_DEADLINE: "2"
});
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const monitor = require("../status-checker");
const { httpCheck, tcpCheck, nextDetail, run, readEvents, updateHistory, historySummary, applyFailureThreshold, configStore, fingerprint } = monitor;

const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const close = server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
const writeConfig = items => fs.writeFileSync(process.env.CONFIG_PATH, JSON.stringify({ sections: [{ id: "s", title: "S", items }] }));
const readStatus = () => JSON.parse(fs.readFileSync(process.env.STATUS_PATH, "utf8"));
const item = { id: "svc", name: "Svc", failureThreshold: 1 };
const chk = state => ({ state, checkedAt: new Date().toISOString(), message: state });
const step = (previous, state, it = item) => nextDetail(it, chk(state), previous);

test("F14/N05: state machine table (baseline, DOWN after maintenance/unknown, UP only with open incident)", () => {
    // first observation = baseline, never an event, even when offline
    let r = step(undefined, "online");
    assert.equal(r.event, null); assert.equal(r.detail.incidentId, null);
    r = step(undefined, "offline");
    assert.equal(r.event, null); assert.equal(r.detail.state, "offline"); assert.equal(r.detail.incidentId, null, "baseline-offline opens no incident");
    // recovery from a baseline-offline produces no (misleading) UP
    assert.equal(step(r.detail, "online").event, null);
    // online -> offline -> online
    const online = step(undefined, "online").detail;
    const down = step(online, "offline");
    assert.equal(down.event.kind, "down"); assert.ok(down.detail.incidentId);
    assert.equal(step(down.detail, "offline").event, null, "still down: no duplicate DOWN");
    const up = step(down.detail, "online");
    assert.equal(up.event.kind, "up"); assert.equal(up.event.incidentId, down.event.incidentId); assert.equal(up.detail.incidentId, null);
    // maintenance -> offline: DOWN (N05); unknown -> offline: DOWN
    for (const from of ["maintenance", "unknown"]) {
        const prev = step(online, from).detail;
        assert.equal(prev.state, from);
        const res = step(prev, "offline");
        assert.equal(res.event?.kind, "down", `${from} -> offline must open an incident`);
    }
    // maintenance never produces an event or notification, also not while an incident is open
    const inMaintenance = step(down.detail, "maintenance");
    assert.equal(inMaintenance.event, null); assert.equal(inMaintenance.detail.incidentId, down.detail.incidentId, "incident survives maintenance");
    assert.equal(step(inMaintenance.detail, "online").event.kind, "up", "recovery after maintenance closes the incident");
    // legacy 4.3.0 detail (offline, no incidentId) is an open incident
    const legacy = { state: "offline", since: "2026-01-01T00:00:00.000Z", checkedAt: "2026-01-01T00:00:00.000Z", failures: 5 };
    assert.equal(step(legacy, "online").event.kind, "up");
    assert.equal(step(legacy, "offline").event, null);
    // deterministic ids
    assert.equal(step(online, "offline").event.eventId, step(online, "offline").event.eventId);
});

test("F14: failure threshold keeps the effective state, applyFailureThreshold stays compatible", () => {
    const it = { id: "x", name: "X", failureThreshold: 3 };
    const online = step(undefined, "online", it).detail;
    const first = step(online, "offline", it);
    assert.equal(first.detail.state, "online"); assert.equal(first.detail.rawState, "offline"); assert.equal(first.event, null);
    const second = step(first.detail, "offline", it);
    assert.equal(second.detail.state, "online");
    const third = step(second.detail, "offline", it);
    assert.equal(third.detail.state, "offline"); assert.equal(third.event.kind, "down");
    assert.equal(applyFailureThreshold({}, { state: "unknown" }, { state: "online", failures: 1 }).state, "unknown");
});

test("F06/N12: history counts raw observations, never maintenance/unknown; coverage and samples are reported", () => {
    const now = new Date();
    let h = updateHistory(null, { a: { state: "online", rawState: "offline", responseMs: 10 } }, now, new Set(["a", "b", "m"]));   // retry-masked failure
    h = updateHistory(h, { a: { state: "online", rawState: "online", responseMs: 30 }, m: { state: "maintenance" }, b: { state: "unknown" } }, now, new Set(["a", "b", "m"]));
    const row = h.services.a.at(-1);
    assert.equal(row.total, 2); assert.equal(row.down, 1, "masked failure is still recorded as down");
    assert.equal(h.services.m.at(-1).total, 0); assert.equal(h.services.b.at(-1).total, 0);
    const summary = historySummary(h);
    assert.equal(summary.a["24h"].uptime, 50); assert.equal(summary.a["24h"].samples, 2);
    assert.equal(summary.m["24h"].uptime, null, "no verified samples -> no uptime figure");
    assert.ok(summary.a["24h"].coverage > 0 && summary.a["24h"].coverage <= 100);
    assert.equal(updateHistory(h, {}, now, new Set(["a"])).services.b, undefined, "removed ids are dropped");
});

test("N03/F04: redirect loops, limits and cross-host/downgrade policy", async () => {
    let targetPort;
    const other = http.createServer((req, res) => { res.writeHead(200); res.end("other"); });
    const otherPort = await listen(other);
    const server = http.createServer((req, res) => {
        if (req.url === "/loop") { res.writeHead(302, { Location: "/loop" }); return res.end(); }
        if (req.url === "/a") { res.writeHead(302, { Location: "/b" }); return res.end(); }
        if (req.url === "/b") { res.writeHead(302, { Location: "/ok" }); return res.end(); }
        if (req.url === "/cross") { res.writeHead(302, { Location: `http://localhost:${otherPort}/` }); return res.end(); }
        if (req.url === "/creds") { res.writeHead(302, { Location: `http://user:pw@127.0.0.1:${otherPort}/` }); return res.end(); }
        if (req.url === "/ftp") { res.writeHead(302, { Location: "ftp://127.0.0.1/x" }); return res.end(); }
        res.writeHead(200); res.end("ok");
    });
    const port = await listen(server);
    try {
        const base = { url: `http://127.0.0.1:${port}`, followRedirects: true, checkType: "http" };
        const loop = await httpCheck({ ...base, checkPath: "/loop" });
        assert.equal(loop.state, "offline"); assert.match(loop.message, /too many redirects/);
        assert.equal((await httpCheck({ ...base, checkPath: "/a" })).state, "online", "same-host redirect chain works");
        const cross = await httpCheck({ ...base, checkPath: "/cross" });
        assert.equal(cross.state, "offline"); assert.match(cross.message, /another host/);
        assert.equal((await httpCheck({ ...base, checkPath: "/cross", redirectCrossHost: true })).state, "online", "opt-in allows cross-host");
        assert.match((await httpCheck({ ...base, checkPath: "/creds", redirectCrossHost: true })).message, /credentials/);
        assert.match((await httpCheck({ ...base, checkPath: "/ftp", redirectCrossHost: true })).message, /unsupported protocol/);
        assert.equal((await httpCheck({ ...base, checkPath: "/a", followRedirects: false })).statusCode, 302, "without followRedirects the 3xx itself is judged");
        assert.ok(monitor.redirectViolation(new URL("https://a.example/"), new URL("http://a.example/"), {}), "https->http needs opt-in");
        assert.equal(monitor.redirectViolation(new URL("https://a.example/"), new URL("http://a.example/"), { redirectDowngrade: true }), null);
        assert.equal(monitor.redirectViolation(new URL("https://A.example./"), new URL("https://a.example/x"), {}), null, "hostname normalization");
    } finally { await close(server); await close(other); }
});

test("N02: an absolute deadline stops slow-drip, never-answering and tarpit servers (HTTP and TCP) and leaks nothing", async () => {
    const sockets = new Set();
    const drip = http.createServer((req, res) => {
        res.writeHead(200); const t = setInterval(() => res.write("x"), 300); res.on("close", () => clearInterval(t));
    });
    drip.on("connection", s => sockets.add(s));
    const mute = net.createServer(s => { sockets.add(s); s.on("error", () => {}); s.resume(); /* accepts, never answers (but notices when the client closes) */ });
    const dp = await listen(drip), mp = await listen(mute);
    const handlesBefore = process.getActiveResourcesInfo().filter(x => x === "Timeout").length;
    try {
        const t0 = Date.now();
        const r1 = await httpCheck({ url: `http://127.0.0.1:${dp}/`, expectedText: "never-appears" }, 5000, 1000);
        assert.equal(r1.state, "offline"); assert.ok(Date.now() - t0 < 2500, `deadline respected (${Date.now() - t0} ms)`);
        const t1 = Date.now();
        const r2 = await httpCheck({ url: `http://127.0.0.1:${mp}/` }, 5000, 800);
        assert.equal(r2.state, "offline"); assert.ok(Date.now() - t1 < 2000);
        const t2 = Date.now();
        const r3 = await tcpCheck({ url: "127.0.0.1", checkPort: mp, tlsCheck: true }, 5000, 800);   // TLS handshake never completes
        assert.equal(r3.state, "offline"); assert.match(r3.message, /deadline|timeout/i); assert.ok(Date.now() - t2 < 2000);
        await new Promise(r => setTimeout(r, 400));
        // the client sockets were really closed by our abort (the server side sees them end)
        const stillOpen = [...sockets].filter(s => !s.destroyed && s.readyState === "open").length;
        assert.equal(stillOpen, 0, "aborted checks must close their sockets");
        assert.ok(process.getActiveResourcesInfo().filter(x => x === "Timeout").length <= handlesBefore + 2, "no leaked timers");
    } finally { for (const s of sockets) s.destroy(); await close(drip); await new Promise(r => mute.close(r)); }
});

test("N01/F13/C01: a failing history write never swallows the DOWN event; events are idempotent", async () => {
    let code = 200;
    const server = http.createServer((req, res) => { res.writeHead(code); res.end("ok"); });
    const port = await listen(server);
    try {
        fs.rmSync(process.env.EVENTS_PATH, { force: true }); fs.rmSync(process.env.STATUS_PATH, { force: true });
        writeConfig([{ id: "n1", name: "N1", url: `http://127.0.0.1:${port}/`, checkType: "http", failureThreshold: 1 }]);
        await run({ skipNotifications: true });
        assert.equal(readEvents().length, 0, "baseline cycle: no events");
        code = 503;
        // make the history file path unwritable (a directory occupies the target)
        fs.rmSync(process.env.HISTORY_PATH, { force: true }); fs.mkdirSync(process.env.HISTORY_PATH);
        await run({ skipNotifications: true });
        assert.equal(readEvents().at(-1).kind, "down", "DOWN event persisted although history failed");
        assert.equal(readStatus()._details.n1.state, "offline");
        assert.ok(monitor.monitorHealth().problems.some(p => p.code === "storage_history"), "storage error is reported by health");
        fs.rmSync(process.env.HISTORY_PATH, { recursive: true });
        await run({ skipNotifications: true });
        assert.equal(readEvents().filter(e => e.kind === "down").length, 1, "no duplicate DOWN");
        assert.ok(fs.existsSync(process.env.HISTORY_PATH), "history flush retried after recovery");
        assert.equal(monitor.monitorHealth().problems.some(p => p.code === "storage_history"), false);
    } finally { await close(server); }
});

test("C03: results of removed or changed items are discarded; unchanged ones are kept", async () => {
    const slow = http.createServer((req, res) => setTimeout(() => { res.writeHead(200); res.end("ok"); }, 400));
    const fast = http.createServer((req, res) => { res.writeHead(200); res.end("ok"); });
    const sp = await listen(slow), fp = await listen(fast);
    try {
        fs.rmSync(process.env.STATUS_PATH, { force: true });
        writeConfig([{ id: "keep", name: "Keep", url: `http://127.0.0.1:${fp}/`, checkType: "http" }, { id: "gone", name: "Gone", url: `http://127.0.0.1:${sp}/`, checkType: "http" }, { id: "chg", name: "Chg", url: `http://127.0.0.1:${sp}/`, checkType: "http" }]);
        const cycle = run({ skipNotifications: true });
        await new Promise(r => setTimeout(r, 120));
        // config changes while the cycle is running: "gone" removed, "chg" now points elsewhere
        writeConfig([{ id: "keep", name: "Keep", url: `http://127.0.0.1:${fp}/`, checkType: "http" }, { id: "chg", name: "Chg", url: `http://127.0.0.1:${fp}/other`, checkType: "http" }]);
        configStore.invalidate();
        const result = await cycle;
        const status = readStatus();
        assert.ok(status._details.keep, "unchanged item published");
        assert.equal(status._details.gone, undefined, "removed item never published");
        assert.equal(status._details.chg, undefined, "changed item's stale result discarded");
        assert.ok(result.discarded >= 2);
        await new Promise(r => setTimeout(r, 50));
        await run({ skipNotifications: true });
        assert.ok(readStatus()._details.chg, "next cycle checks the new configuration");
        assert.notEqual(fingerprint({ url: "a" }), fingerprint({ url: "b" }));
    } finally { await close(slow); await close(fast); }
});

test("C05: a corrupt config is never treated as empty; last-known-good keeps monitoring, health degrades", async () => {
    const server = http.createServer((req, res) => { res.writeHead(200); res.end("ok"); });
    const port = await listen(server);
    try {
        writeConfig([{ id: "ok1", name: "Ok1", url: `http://127.0.0.1:${port}/`, checkType: "http" }]);
        await run({ skipNotifications: true });
        const before = fs.readFileSync(process.env.CONFIG_PATH, "utf8");
        fs.writeFileSync(process.env.CONFIG_PATH, "{ this is not json");
        configStore.invalidate();
        await run({ skipNotifications: true });
        assert.ok(readStatus()._details.ok1, "monitoring continues with the last known good configuration");
        assert.ok(monitor.monitorHealth().problems.some(p => p.code === "config_corrupt"));
        assert.equal(fs.readFileSync(process.env.CONFIG_PATH, "utf8"), "{ this is not json", "file untouched (no automatic repair)");
        assert.equal(configStore.view().editable, false);
        fs.writeFileSync(process.env.CONFIG_PATH, before); configStore.invalidate();
        await run({ skipNotifications: true });
        assert.equal(monitor.monitorHealth().problems.some(p => p.code === "config_corrupt"), false);
    } finally { await close(server); }
});

test("F02: manual/scheduled runs are serialized and coalesce (max one waiting)", async () => {
    const server = http.createServer((req, res) => setTimeout(() => { res.writeHead(200); res.end("ok"); }, 250));
    const port = await listen(server);
    try {
        writeConfig([{ id: "q", name: "Q", url: `http://127.0.0.1:${port}/`, checkType: "http" }]);
        const first = await monitor.requestRun({ skipNotifications: true });
        const second = await monitor.requestRun({ skipNotifications: true });
        const third = await monitor.requestRun({ skipNotifications: true });
        assert.equal(first.state, "started"); assert.equal(second.state, "queued"); assert.equal(third.state, "already-queued");
        await Promise.all([first.result, second.result, third.result]);
    } finally { await close(server); }
});
