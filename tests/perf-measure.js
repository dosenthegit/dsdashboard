"use strict";
// Response-time measurement (F09): latency of cheap API calls while the monitor runs a large cycle, while logins are
// hashed and while icons are requested. Usage: node tests/perf-measure.js [--root <dir with server.js>] [--json]
// It is a measurement tool with generous failure thresholds, not a benchmark.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
const rootArg = args.indexOf("--root");
const root = path.resolve(rootArg >= 0 ? args[rootArg + 1] : path.join(__dirname, ".."));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = async () => { const s = net.createServer(); await new Promise(r => s.listen(0, "127.0.0.1", r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };
const pct = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null;
async function sample(url, count, gap = 15, headers = {}) {
    const times = [];
    for (let i = 0; i < count; i++) { const t = process.hrtime.bigint(); try { await (await fetch(url, { headers })).arrayBuffer(); } catch (_) { /* counted as slow */ } times.push(Number(process.hrtime.bigint() - t) / 1e6); await sleep(gap); }
    times.sort((a, b) => a - b);
    return { n: times.length, p50: +pct(times, 0.5).toFixed(1), p95: +pct(times, 0.95).toFixed(1), max: +times.at(-1).toFixed(1) };
}
(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsdashboard-perf-"));
    const site = path.join(tmp, "site"), data = path.join(tmp, "data");
    fs.mkdirSync(site, { recursive: true });
    const target = http.createServer((req, res) => { setTimeout(() => { res.writeHead(200); res.end("ok"); }, 20 + Math.random() * 60); });
    await new Promise(r => target.listen(0, "127.0.0.1", r));
    const items = Array.from({ length: 180 }, (_, i) => ({ id: `svc${i}`, name: `Service ${i}`, url: `http://127.0.0.1:${target.address().port}/${i}`, checkType: "http" }));
    fs.writeFileSync(path.join(site, "config.json"), JSON.stringify({ sections: [{ id: "a", title: "A", items: items.slice(0, 90) }, { id: "b", title: "B", items: items.slice(90) }] }));
    const port = await freePort();
    const server = spawn(process.execPath, ["server.js"], { cwd: root, stdio: "ignore", env: { ...process.env, PORT: String(port), SITE_DIR: site, DATA_DIR: data, PUBLIC_DIR: path.join(root, "site"), DASHBOARD_ADMIN_PASSWORD: "perf-test-password-123456", STATUS_INTERVAL: "10", HISTORY_FLUSH_SECONDS: "5" } });
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/version")).ok) break; } catch (_) { /* starting */ } await sleep(100); }
    const result = { root, version: JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version, services: items.length };
    try {
        await sleep(1500);
        result.idle_version = await sample(base + "/api/version", 60);
        result.static_appjs_cold_then_warm = await sample(base + "/app.js", 20, 5, { "Accept-Encoding": "br" });
        // wait for a monitor cycle and measure while checks are running
        const cycleStart = sample(base + "/api/status", 120, 10);
        result.during_monitor_status = await cycleStart;
        // login load: 6 parallel wrong-password logins repeatedly (CPU/memory heavy scrypt) while sampling a cheap endpoint
        let stop = false;
        const logins = (async () => { while (!stop) await Promise.all(Array.from({ length: 4 }, (_, i) => fetch(base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.0.0.${i}` }, body: JSON.stringify({ password: "wrong-password-xxxxxxxxxxxx" }) }).then(r => r.arrayBuffer()).catch(() => {}))); })();
        result.during_logins_version = await sample(base + "/api/version", 80, 10);
        stop = true; await logins;
        // icon load: many unknown icons
        let stop2 = false;
        const icons = (async () => { let n = 0; while (!stop2) await Promise.all(Array.from({ length: 10 }, () => fetch(`${base}/icons/unknown-${n++}.svg`).then(r => r.arrayBuffer()).catch(() => {}))); })();
        result.during_icon_misses_version = await sample(base + "/api/version", 60, 10);
        stop2 = true; await icons;
        const rss = Number((fs.readFileSync(`/proc/${server.pid}/status`, "utf8").match(/VmRSS:\s+(\d+)/) || [])[1] || 0) / 1024;
        result.server_rss_mib = Math.round(rss);
    } finally { server.kill("SIGTERM"); target.close(); await sleep(300); fs.rmSync(tmp, { recursive: true, force: true }); }
    console.log(args.includes("--json") ? JSON.stringify(result) : JSON.stringify(result, null, 2));
    const worst = Math.max(result.during_monitor_status.p95, result.during_logins_version.p95, result.during_icon_misses_version.p95);
    if (worst > 500) { console.error(`FAILED: p95 latency under load ${worst} ms exceeds 500 ms`); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
