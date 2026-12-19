"use strict";
// 4.3.1 regression tests for the new infrastructure modules
// (F02 lock, F09/N13 atomic writes, N04 body reading, C01/N16 notification queue, F03/C02/N09 icon service,
//  C06/N10 SSE hub, N15 Prometheus, N11 password hashing).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "dsdashboard-mod-"));
const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

const { writeFileAtomic, writeJsonAtomic } = require("../fs-atomic");
test("F09/N13: atomic write is restrictive from creation, leaves no temp files, survives failure", () => {
    const dir = tmp();
    const file = path.join(dir, "secret.json");
    writeJsonAtomic(file, { a: 1 }, { mode: 0o600 });
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { a: 1 });
    // a failing rename (target is a non-empty directory) must clean the temp file and leave the old target alone
    const blocked = path.join(dir, "blocked"); fs.mkdirSync(blocked); fs.writeFileSync(path.join(blocked, "x"), "x");
    assert.throws(() => writeFileAtomic(blocked, "data"));
    assert.deepEqual(fs.readdirSync(dir).sort(), ["blocked", "secret.json"]);
    // existing file with wider mode is tightened by the next write (mode applied before rename)
    fs.chmodSync(file, 0o666); writeFileAtomic(file, "{}", { mode: 0o640, fsync: false });
    assert.equal(fs.statSync(file).mode & 0o777, 0o640);
    // many sequential writes use unique temp names and never collide
    for (let i = 0; i < 50; i++) writeJsonAtomic(file, { i }, { fsync: false });
    assert.equal(fs.readdirSync(dir).filter(n => n.includes(".tmp")).length, 0);
});

const { readBody, readJsonBody } = require("../http-body");
test("N04: multi-byte characters across chunk boundaries survive; invalid UTF-8/JSON are 400; 413 keeps the socket usable", async () => {
    const server = http.createServer(async (req, res) => {
        try { const value = await readJsonBody(req, 200 * 1024); res.end(JSON.stringify({ ok: true, length: JSON.stringify(value).length, text: value.t })); }
        catch (error) { res.writeHead(error.status || 500, { Connection: error.status === 413 ? "close" : "keep-alive" }); res.end(JSON.stringify({ error: error.code })); }
    });
    const port = await listen(server);
    const post = (body, headers = {}) => fetch(`http://127.0.0.1:${port}/`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body });
    try {
        const text = "åäö€😀".repeat(10000);                       // ~130 KB of multi-byte characters: many chunk boundaries
        for (let i = 0; i < 6; i++) { const res = await (await post(JSON.stringify({ t: text }))).json(); assert.ok(res.text === text, "no U+FFFD corruption"); }
        const net = require("node:net");
        const raw = await new Promise(resolve => {      // chunk the body at byte offsets inside a multi-byte char
            const body = Buffer.from(JSON.stringify({ t: "€€€€" }));
            const s = net.connect(port, "127.0.0.1", () => {
                s.write(`POST / HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`);
                s.write(body.subarray(0, 8)); setTimeout(() => s.write(body.subarray(8)), 30);
            });
            let out = ""; s.on("data", d => out += d); s.on("close", () => resolve(out));
        });
        assert.match(raw, /€€€€/);
        const bad = await post(Buffer.from([0x7b, 0x22, 0x74, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0x22, 0x7d]));
        assert.equal(bad.status, 400); assert.equal((await bad.json()).error, "invalid_utf8");
        assert.equal((await post("{nope")).status, 400);
        const big = await post(JSON.stringify({ t: "x".repeat(300 * 1024) }));
        assert.equal(big.status, 413);
        assert.equal((await post(JSON.stringify({ t: "after" }))).status, 200, "server still serves after a 413");
    } finally { server.closeAllConnections?.(); await new Promise(r => server.close(r)); }
});

const { createMonitorLock } = require("../monitor-lock");
test("F02: monitor lock is exclusive across processes, stale locks are taken over exactly once", async () => {
    const dir = tmp(); const file = path.join(dir, "monitor.lock");
    const a = createMonitorLock(file, { staleMs: 400, heartbeatMs: 100 });
    assert.equal(a.tryAcquire().acquired, true);
    const b = createMonitorLock(file, { staleMs: 400, heartbeatMs: 100 });
    const denied = b.tryAcquire();
    assert.equal(denied.acquired, false); assert.equal(denied.owner.pid, process.pid);
    // a live owner that keeps heartbeating is never taken over, even after more than staleMs
    a.startHeartbeat();
    await new Promise(r => setTimeout(r, 900));
    assert.equal(b.tryAcquire().acquired, false);
    a.release();
    assert.equal(b.tryAcquire().acquired, true, "free after release");
    b.release();
    // dead owner on this host (pid gone) -> immediately stale
    fs.writeFileSync(file, JSON.stringify({ token: "dead", pid: 2 ** 22 + 12345, host: os.hostname(), heartbeatAt: Date.now() }));
    assert.equal(createMonitorLock(file, { staleMs: 60000 }).tryAcquire().acquired, true);
    fs.rmSync(file, { force: true });
    // N contenders racing for a stale lock: exactly one wins
    fs.writeFileSync(file, JSON.stringify({ token: "old", pid: 1, host: "other-host", heartbeatAt: Date.now() - 100000 }));
    const contenders = Array.from({ length: 8 }, () => createMonitorLock(file, { staleMs: 1000 }));
    const winners = contenders.filter(c => c.tryAcquire().acquired);
    assert.equal(winners.length, 1);
    winners[0].release();
    // a lost lock is detected by the heartbeat
    const owner = createMonitorLock(file, { staleMs: 5000, heartbeatMs: 50 }); owner.tryAcquire();
    let lost = false; owner.startHeartbeat(() => { lost = true; });
    fs.writeFileSync(file, JSON.stringify({ token: "thief", pid: process.pid, host: os.hostname(), heartbeatAt: Date.now() }));
    await new Promise(r => setTimeout(r, 200));
    assert.equal(lost, true); assert.equal(owner.isHeld(), false);
    // a second PROCESS cannot get the lock either
    fs.rmSync(file, { force: true });
    const holder = createMonitorLock(file, { staleMs: 30000 }); holder.tryAcquire();
    const code = await new Promise(resolve => {
        const child = spawn(process.execPath, ["-e", `const {createMonitorLock}=require(${JSON.stringify(path.resolve(__dirname, "../monitor-lock"))});process.exit(createMonitorLock(${JSON.stringify(file)}).tryAcquire().acquired?0:7)`]);
        child.on("exit", resolve);
    });
    assert.equal(code, 7); holder.release();
});

const { createNotifier, buildRequest, ntfyTarget } = require("../notify");
const down = (id = "e1") => ({ eventId: id, kind: "down", id: "svc", name: "Tjänsten ÅÄÖ – nere", time: new Date().toISOString(), from: "online", to: "offline", message: "HTTP 503" });
const quietLog = { warn() {} };
test("C01: notification queue is persistent, retries with backoff, honors Retry-After, stops on permanent 4xx, resumes after restart", async () => {
    const dir = tmp(); const file = path.join(dir, "q.json");
    let clock = 1_000_000; const now = () => clock;
    const env = { NOTIFY_WEBHOOK_URL: "https://hooks.example/x" };
    let responses = [{ status: 500 }, { status: 429, headers: { "retry-after": "120" } }, { status: 200 }];
    const calls = [];
    const fetch = async (url, init) => { calls.push({ url, init }); const r = responses.shift() || { status: 200 }; return { status: r.status, headers: { get: k => (r.headers || {})[k.toLowerCase()] ?? null }, body: null }; };
    let n = createNotifier({ env, file, now, fetch, log: quietLog, backoffBaseMs: 30000, timeoutMs: 1000 });
    assert.equal(n.enqueue([down()]).added, 1);
    assert.equal(n.enqueue([down()]).added, 0, "same event never queued twice");
    assert.ok(JSON.parse(fs.readFileSync(file, "utf8")).items.length === 1, "persisted immediately");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    await n.pump(); await new Promise(r => setTimeout(r, 20));
    let item = n._items()[0];
    assert.equal(item.status, "pending"); assert.equal(item.attempts, 1); assert.equal(item.nextAttemptAt, clock + 30000, "exponential backoff base");
    n.stop();
    // process restart: queue is reloaded, interrupted 'sending' state is retried
    n = createNotifier({ env, file, now, fetch, log: quietLog, backoffBaseMs: 30000 });
    assert.equal(n.stats().pending, 1);
    clock += 30001; await n.pump(); await new Promise(r => setTimeout(r, 20));
    item = n._items()[0];
    assert.equal(item.attempts, 2); assert.ok(item.nextAttemptAt >= clock + 120000, "Retry-After honored");
    clock += 130000; await n.pump(); await new Promise(r => setTimeout(r, 20));
    assert.equal(n._items()[0].status, "sent"); assert.equal(calls.length, 3);
    assert.ok(!fs.readFileSync(file, "utf8").includes("hooks.example"), "no secrets/URLs are stored in the queue file");
    n.stop();
    // permanent 4xx -> failed, no retry; exhausted attempts -> failed
    responses = [{ status: 404 }];
    n = createNotifier({ env, file: path.join(dir, "q2.json"), now, fetch, log: quietLog });
    n.enqueue([down("e2")]); await n.pump(); await new Promise(r => setTimeout(r, 20));
    assert.equal(n._items()[0].status, "failed"); assert.equal(n.stats().permanent, 1);
    n.stop();
    const always500 = async () => ({ status: 500, headers: { get: () => null }, body: null });
    n = createNotifier({ env, file: null, now, fetch: always500, log: quietLog, maxAttempts: 3, backoffBaseMs: 10000, backoffCapMs: 10000 });
    n.enqueue([down("e3")]);
    for (let i = 0; i < 5; i++) { clock += 20000; await n.pump(); await new Promise(r => setTimeout(r, 20)); }
    assert.equal(n._items()[0].status, "failed"); assert.equal(n._items()[0].attempts, 3); assert.equal(n.stats().exhausted, 1);
    n.stop();
});

test("C01: bounded queue drops the oldest, a corrupt queue file is moved aside, an outage never blocks callers", async () => {
    const dir = tmp(); const file = path.join(dir, "q.json");
    const env = { NOTIFY_WEBHOOK_URL: "https://hooks.example/x" };
    const hang = () => new Promise(() => {});
    let n = createNotifier({ env, file, fetch: hang, log: quietLog, maxQueue: 10, timeoutMs: 200, concurrency: 1 });
    const t0 = Date.now();
    for (let i = 0; i < 25; i++) n.enqueue([down(`q${i}`)]);
    assert.ok(Date.now() - t0 < 1000, "enqueue is synchronous and fast even when the receiver hangs");
    assert.ok(n.stats().pending <= 10); assert.ok(n.stats().dropped >= 15);
    n.stop();
    fs.writeFileSync(file, "{garbage");
    n = createNotifier({ env, file, fetch: hang, log: quietLog });
    assert.equal(n.stats().pending, 0);
    assert.ok(fs.readdirSync(dir).some(f => f.startsWith("q.json.corrupt-")), "damaged queue preserved for inspection");
    n.stop();
});

test("N16: ntfy sends UTF-8 JSON to the server root with a topic field and keeps bearer auth", () => {
    const env = { NOTIFY_NTFY_URL: "https://ntfy.example.org/mina-larm", NOTIFY_NTFY_TOKEN: "tk_secret" };
    const request = buildRequest("ntfy", down(), env);
    assert.equal(request.url, "https://ntfy.example.org/");
    const body = JSON.parse(request.init.body);
    assert.equal(body.topic, "mina-larm"); assert.match(body.title, /ÅÄÖ/, "non-ASCII title preserved");
    assert.equal(request.init.headers.Authorization, "Bearer tk_secret");
    assert.match(request.init.headers["Content-Type"], /utf-8/i);
    assert.deepEqual(ntfyTarget("https://h.example/sub/path/topic1"), { url: "https://h.example/sub/path/", topic: "topic1" });
});

const { createIconService, validateIcon } = require("../icon-service");
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(40)]);
function fakeCatalog(extra = {}) {
    const svg = Array.from({ length: 150 }, (_, i) => `icon${i}.svg`).concat(["good.svg", "big.svg", "html.svg", "slow.svg", "dual.svg"]);
    return { svg, png: ["dual.png", ...Array.from({ length: 10 }, (_, i) => `p${i}.png`)], webp: [], ...extra };
}
test("F03/C02/N09: icon proxy bounds memory, never calls upstream for unknown icons, single-flights, validates and caches atomically", async () => {
    const dir = tmp();
    const hits = []; let inFlight = 0, maxInFlight = 0;
    const upstream = http.createServer(async (req, res) => {
        hits.push(req.url); inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); res.on("close", () => inFlight--);
        if (req.url === "/tree.json") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(fakeCatalog())); }
        if (req.url === "/svg/good.svg") { res.writeHead(200); return res.end('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'); }
        if (req.url === "/svg/html.svg") { res.writeHead(200); return res.end("<html><script>alert(1)</script></html>"); }
        if (req.url === "/svg/big.svg") { res.writeHead(200); const chunk = Buffer.alloc(64 * 1024, 0x20); const t = setInterval(() => { if (!res.write(chunk)) return; }, 1); res.on("close", () => clearInterval(t)); return; }   // endless
        if (req.url === "/svg/slow.svg") { res.writeHead(200); res.write("<svg"); return; }                 // never finishes
        if (req.url === "/png/dual.png") { await new Promise(r => setTimeout(r, 150)); res.writeHead(200); return res.end(PNG); }
        res.writeHead(404); res.end();
    });
    const port = await listen(upstream);
    const svc = createIconService({ cacheDir: dir, origin: `http://127.0.0.1:${port}`, maxIconBytes: 512 * 1024, timeoutMs: 600, concurrency: 2, maxWaiting: 3, negativeTtlMs: 300 });
    try {
        // unknown slug: no upstream request for the icon (only the catalog)
        const before = hits.length;
        await assert.rejects(svc.get("not-in-catalog", "svg"), e => e.status === 404);
        assert.equal(hits.filter(h => h.startsWith("/svg/not-in-catalog")).length, 0);
        for (let i = 0; i < 20; i++) await assert.rejects(svc.get(`random-${i}`, "svg"), e => e.status === 404);
        assert.equal(hits.filter(h => h.includes("random-")).length, 0, "20 unknown icons -> 0 upstream icon requests");
        assert.ok(hits.length - before <= 1, "only the catalog may be fetched");
        // wrong format for a known slug is also gated by the catalog
        await assert.rejects(svc.get("good", "png"), e => e.status === 404);
        // valid icon cached, then served without upstream
        const good = await svc.get("good", "svg"); assert.match(good.bytes.toString(), /<svg/);
        const n = hits.length; await svc.get("good", "svg"); assert.equal(hits.length, n, "second request comes from disk");
        assert.equal(fs.statSync(path.join(dir, "good.svg")).mode & 0o777, 0o600);
        // active content / oversized / never-ending upstream responses are rejected and never cached
        await assert.rejects(svc.get("html", "svg"), e => e.status === 502);
        const rss0 = process.memoryUsage().rss;
        await assert.rejects(svc.get("big", "svg"), e => e.status === 502);
        assert.ok(process.memoryUsage().rss - rss0 < 80 * 1024 * 1024, "streaming limit keeps memory bounded");
        const t0 = Date.now(); await assert.rejects(svc.get("slow", "svg"), e => e.status === 502); assert.ok(Date.now() - t0 < 1500, "absolute timeout");
        for (const name of ["html.svg", "big.svg", "slow.svg"]) assert.equal(fs.existsSync(path.join(dir, name)), false);
        // single-flight: 10 parallel requests = 1 upstream request
        const d0 = hits.filter(h => h === "/png/dual.png").length;
        await Promise.all(Array.from({ length: 10 }, () => svc.get("dual", "png")));
        assert.equal(hits.filter(h => h === "/png/dual.png").length - d0, 1);
        // negative cache: repeated failure doesn't hit upstream again until it expires
        await assert.rejects(svc.get("html", "svg"));            // (re)primes the 300 ms negative entry
        const s0 = hits.filter(h => h === "/svg/html.svg").length;
        for (let i = 0; i < 5; i++) await assert.rejects(svc.get("html", "svg"));
        assert.equal(hits.filter(h => h === "/svg/html.svg").length, s0);
        // corrupt cache entry is discarded and re-fetched
        fs.writeFileSync(path.join(dir, "good.svg"), "<html>garbage</html>");
        assert.match((await svc.get("good", "svg")).bytes.toString(), /<svg/);
        assert.ok(maxInFlight <= 3, `upstream concurrency stays bounded (saw ${maxInFlight})`);
        assert.equal(validateIcon(Buffer.from("<svg onload='x'><script>"), "svg"), false);
        assert.equal(validateIcon(PNG, "png"), true); assert.equal(validateIcon(Buffer.from("nope"), "png"), false);
    } finally { upstream.closeAllConnections?.(); await new Promise(r => upstream.close(r)); }
});

test("C02/F03: oversized catalog is rejected, unavailable catalog serves only local cache", async () => {
    const dir = tmp();
    const upstream = http.createServer((req, res) => {
        if (req.url === "/tree.json") { res.writeHead(200); const t = setInterval(() => res.write(" ".repeat(65536)), 1); res.on("close", () => clearInterval(t)); return; }
        res.writeHead(200); res.end("<svg></svg>");
    });
    const port = await listen(upstream);
    const svc = createIconService({ cacheDir: dir, origin: `http://127.0.0.1:${port}`, maxCatalogBytes: 1024 * 1024, timeoutMs: 800 });
    fs.writeFileSync(path.join(dir, "cached.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
    try {
        const cat = await svc.catalog(); assert.equal(cat.unavailable, true);
        assert.match((await svc.get("cached", "svg")).bytes.toString(), /<svg/, "local cache still served");
        await assert.rejects(svc.get("other", "svg"), e => e.status === 503, "no upstream guessing while the catalog is unavailable");
    } finally { upstream.closeAllConnections?.(); await new Promise(r => upstream.close(r)); }
});

const { createStreamHub } = require("../sse");
test("C06/N10: SSE hub enforces limits, skips blocked clients, closes stalled ones and by predicate", async () => {
    const server = http.createServer();
    const hub = createStreamHub({ maxStreams: 3, maxPerKey: 2, stallMs: 50, maxBufferBytes: 1024 });
    server.on("request", (req, res) => {
        const key = req.headers["x-key"] || "k"; const opened = hub.open(req, res, { key, sessionId: req.headers["x-sid"] || null });
        if (!opened.ok) { res.writeHead(opened.status); res.end(); }
    });
    const port = await listen(server);
    const open = (headers = {}) => new Promise(resolve => { const req = http.get({ port, host: "127.0.0.1", headers }, res => resolve({ req, res })); });
    try {
        const a = await open({ "x-key": "a", "x-sid": "s1" }), b = await open({ "x-key": "a", "x-sid": "s1" });
        const third = await open({ "x-key": "a" }); assert.equal(third.res.statusCode, 429, "per-client limit");
        const c = await open({ "x-key": "c" }); assert.equal(c.res.statusCode, 200);
        const full = await open({ "x-key": "d" }); assert.equal(full.res.statusCode, 503, "global limit");
        assert.equal(hub.count(), 3);
        hub.closeWhere(e => e.sessionId === "s1");
        await new Promise(r => setTimeout(r, 100));
        assert.equal(hub.count(), 1, "streams of an ended session are closed");
        // a client that stops reading is skipped and eventually closed; the hub never buffers unboundedly
        c.res.pause(); for (const s of hub._streams) s.res.socket?.setNoDelay(true);
        const big = "x".repeat(256 * 1024);
        for (let i = 0; i < 400; i++) hub.send(`data: ${big}\n\n`);
        for (const s of hub._streams) assert.ok(s.res.writableLength < 8 * 1024 * 1024 + 1, "bounded buffer");
        await new Promise(r => setTimeout(r, 120)); hub.send("data: tick\n\n");
        await new Promise(r => setTimeout(r, 120));
        assert.equal(hub.count(), 0, "stalled client is closed");
        for (const x of [a, b, c]) x.req.destroy();
    } finally { hub.closeAll(); server.closeAllConnections?.(); await new Promise(r => server.close(r)); }
});

const { renderMetrics, promLabel } = require("../metrics");
// Minimal exposition-format validator (replaces promtool, which is not installed here).
function validateExposition(text) {
    const families = new Map(); let current = null; const closed = new Set();
    for (const line of text.split("\n")) {
        if (!line) continue;
        let m;
        if ((m = /^# HELP ([a-zA-Z_:][a-zA-Z0-9_:]*) .+$/.exec(line))) { assert.ok(!closed.has(m[1]), `family ${m[1]} repeated`); if (current && current !== m[1]) closed.add(current); current = m[1]; families.set(m[1], { help: true, samples: 0 }); continue; }
        if ((m = /^# TYPE ([a-zA-Z_:][a-zA-Z0-9_:]*) (gauge|counter|untyped)$/.exec(line))) { assert.equal(current, m[1], "TYPE follows its HELP"); families.get(m[1]).type = m[2]; continue; }
        m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(?:[a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\.)*"(?:,|(?=\})))*\})? (-?\d+(\.\d+)?([eE][+-]?\d+)?|NaN|[+-]Inf)$/.exec(line);
        assert.ok(m, `invalid sample line: ${line}`);
        assert.equal(m[1], current, `sample of ${m[1]} is not grouped with its family (${current})`);
        families.get(current).samples++;
    }
    for (const [name, f] of families) assert.ok(f.type, `family ${name} lacks TYPE`);
    return families;
}
test("N15: Prometheus output groups samples per family, escapes labels, caps series", () => {
    const evil = 'q"uote\\ back\nnewline';
    const config = { sections: [{ id: "s1", title: evil, items: Array.from({ length: 3 }, (_, i) => ({ id: `i${i}`, name: `N${i} ${evil}` })) }, { id: "s2", title: "B", items: [{ id: "z", name: "Z" }] }] };
    const details = {}; for (const id of ["i0", "i1", "i2", "z"]) details[id] = { state: id === "i1" ? "offline" : "online", responseMs: 12, tlsDaysRemaining: 40 };
    const history = { i0: { "24h": { uptime: 99.5, samples: 10 } }, i1: { "24h": { uptime: 50, samples: 4 } } };
    const text = renderMetrics({ version: "4.3.1", config, status: { _meta: { checkedAt: new Date().toISOString() }, _details: details }, history, health: { healthy: true, notifications: { pending: 2, failed: 1 } } });
    const families = validateExposition(text);
    assert.ok(families.get("dsdashboard_service_up").samples === 4);
    assert.ok(!text.includes("\nnewline"), "newline in label value is escaped");
    assert.equal(promLabel(evil), 'q\\"uote\\\\ back\\nnewline');
    assert.match(text, /dsdashboard_notification_queue_pending 2/);
    const labelLen = promLabel("x".repeat(500)).length; assert.equal(labelLen, 100, "label values are truncated");
});

const passwords = require("../password");
test("N11: scrypt is async, versioned, legacy hashes verify and are flagged for rehash, queue is bounded", async () => {
    const crypto = require("node:crypto");
    const fast = { N: 2 ** 14, r: 8, p: 1, keylen: 64 };
    const hashed = await passwords.hashPassword("correct horse battery staple", fast);
    assert.equal(hashed.version, 2); assert.equal(hashed.N, 16384);
    assert.equal(await passwords.verifyPassword("correct horse battery staple", hashed), true);
    assert.equal(await passwords.verifyPassword("wrong", hashed), false);
    const legacy = { algorithm: "scrypt", salt: "abc", hash: crypto.scryptSync("legacy-password-123456", "abc", 64).toString("base64") };   // exact 4.3.0 format
    assert.equal(await passwords.verifyPassword("legacy-password-123456", legacy), true, "4.3.0 hashes keep working");
    assert.equal(passwords.needsRehash(legacy), true);
    assert.equal(passwords.needsRehash(await passwords.hashPassword("x", passwords.defaultParams({}))), false);
    assert.equal(passwords.defaultParams({}).N, 131072);
    assert.equal(passwords.defaultParams({ DASHBOARD_SCRYPT_LOG2_N: "15" }).N, 32768);
    assert.equal(passwords.defaultParams({ DASHBOARD_SCRYPT_LOG2_N: "40" }).N, 131072, "invalid exponent falls back");
    assert.equal(await passwords.verifyPassword("x", { ...hashed, N: 2 ** 30 }), false, "absurd parameters are refused, not executed");
    // the event loop stays responsive while hashing (async)
    let ticks = 0; const t = setInterval(() => ticks++, 5);
    await passwords.verifyPassword("x", legacy); clearInterval(t);
    assert.ok(ticks >= 3, `event loop kept running during scrypt (${ticks} ticks)`);
    // bounded queue: 1 running + 8 waiting, the rest get 503 auth_busy
    const results = await Promise.allSettled(Array.from({ length: 14 }, () => passwords.verifyPassword("x", legacy)));
    const busy = results.filter(r => r.status === "rejected" && r.reason.code === "auth_busy");
    assert.ok(busy.length >= 4 && busy.length <= 6, `excess requests are rejected (busy=${busy.length})`);
    assert.equal(busy[0].reason.status, 503);
});
