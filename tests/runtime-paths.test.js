"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const exec = promisify(execFile);
const root = path.resolve(__dirname, "..");
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
async function until(fn) {
    for (let i = 0; i < 100; i++) {
        try { const result = await fn(); if (result) return result; } catch (_) {}
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error("Timed out waiting for monitor/API");
}
for (const overrides of [false, true]) test(`Runtime paths: ${overrides ? "explicit file overrides" : "custom directories"}`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-paths-"));
    const site = path.join(dir, "custom-site"), data = path.join(dir, "custom-data");
    fs.mkdirSync(site); fs.mkdirSync(data);
    const env = { ...process.env, SITE_DIR: site, DATA_DIR: data, PORT: "0", DASHBOARD_MONITOR: "true", STATUS_INTERVAL: "60", HISTORY_FLUSH_SECONDS: "0", DASHBOARD_ADMIN_PASSWORD: "test-password-very-strong-123" };
    for (const key of ["CONFIG_PATH", "STATUS_PATH", "HISTORY_PATH", "EVENTS_PATH", "NOTIFY_WEBHOOK_URL", "NOTIFY_NTFY_URL", "NOTIFY_TELEGRAM_BOT_TOKEN"]) delete env[key];
    const defaults = [path.join(site, "config.json"), path.join(site, "status.json"), path.join(data, "status-history.json"), path.join(data, "events.json")];
    const files = overrides ? ["config", "status", "history", "events"].map(name => path.join(dir, name + ".json")) : defaults;
    if (overrides) ["CONFIG_PATH", "STATUS_PATH", "HISTORY_PATH", "EVENTS_PATH"].forEach((key, i) => env[key] = files[i]);
    const [config, status, history, events] = files;
    let code = 200;
    const target = http.createServer((req, res) => { res.writeHead(code); res.end("ok"); });
    const port = await listen(target);
    const probe = http.createServer(); const apiPort = await listen(probe); await new Promise(r => probe.close(r)); env.PORT = String(apiPort);
    fs.writeFileSync(config, JSON.stringify({ sections: [{ id: "s", title: "S", items: [{ id: "probe", name: "Probe", url: `http://127.0.0.1:${port}/`, checkType: "http", failureThreshold: 1 }] }] }));
    const child = spawn(process.execPath, ["server.js"], { cwd: root, env, stdio: "ignore" });
    const exited = new Promise(resolve => child.once("exit", resolve));
    const get = async endpoint => (await fetch(`http://127.0.0.1:${apiPort}/api/${endpoint}`)).json();
    try {
        await until(async () => (await get("status")).status?._details?.probe?.state === "online");
        assert.equal(read(status)._details.probe.state, "online");
        await until(() => fs.existsSync(history));
        assert.ok(read(history).services.probe);
        assert.ok((await get("history")).history.probe);
        code = 503;
        // 4.3.1: while the built-in monitor owns monitoring, the standalone script refuses to run (exit code 3).
        await assert.rejects(exec(process.execPath, ["status-checker.js"], { cwd: root, env }), error => error.code === 3);
        const login = await fetch(`http://127.0.0.1:${apiPort}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: env.DASHBOARD_ADMIN_PASSWORD }) });
        const session = await login.json();
        const run = await fetch(`http://127.0.0.1:${apiPort}/api/monitor/run`, { method: "POST", headers: { Cookie: login.headers.get("set-cookie").split(";")[0], "X-CSRF-Token": session.csrfToken } });
        assert.equal(run.status, 202);
        await until(async () => (await get("status")).status?._details?.probe?.state === "offline");
        assert.equal(read(status)._details.probe.state, "offline");
        assert.equal((await get("status")).status._details.probe.state, "offline");
        assert.equal(read(events).at(-1).to, "offline");
        assert.equal((await get("incidents")).events[0].to, "offline");
        if (overrides) for (const file of defaults) assert.equal(fs.existsSync(file), false, file);
    } finally {
        child.kill(); await exited;
        await new Promise(r => target.close(r));
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
