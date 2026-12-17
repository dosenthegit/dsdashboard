"use strict";
// Dependency-free health checks. Invoked by start.sh; also exportable for tests.
const fs = require("node:fs");
const path = require("node:path");
const { CONFIG_PATH, STATUS_PATH, HISTORY_PATH, EVENTS_PATH } = require("./runtime-paths");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const tls = require("node:tls");
const { EventEmitter } = require("node:events");
const { sendNotifications } = require("./notify");
const { execFile } = require("node:child_process");

const TIMEOUT_MS = Math.max(1000, Math.min(30000, Number(process.env.STATUS_TIMEOUT || 5) * 1000));
const INSECURE_TLS = process.env.STATUS_INSECURE_TLS === "true";
const KEEP_HOURS = 24 * 31;
const MAX_EVENTS = 500;
const DEFAULT_FAILURE_THRESHOLD = Math.max(1, Math.min(10, Number(process.env.STATUS_FAILURE_THRESHOLD || 2) || 2));
const HISTORY_FLUSH_MS = Math.max(0, Number(process.env.HISTORY_FLUSH_SECONDS ?? 300) * 1000);
const MAX_BODY_BYTES = 256 * 1024;
const MAX_REDIRECTS = 5;

function atomicJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    try {
        fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
        fs.renameSync(tmp, file);
    } finally { try { fs.unlinkSync(tmp); } catch (_) { /* already renamed */ } }
}
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return fallback; } }
function checkerType(item) {
    const chosen = item.checkType || "auto";
    if (["http", "tcp", "icmp"].includes(chosen)) return chosen;
    return /^https?:\/\//i.test(item.url || "") ? "http" : "icmp";
}
function targetHost(target) {
    if (/^https?:\/\//i.test(target)) return new URL(target).hostname;
    if (!/^[a-zA-Z0-9_.:-]+$/.test(target) || target.startsWith("-")) throw new Error("Invalid check host");
    return target;
}
function httpCheck(item, timeoutMs = TIMEOUT_MS, redirects = 0, started = Date.now()) {
    return new Promise(resolve => {
        let url;
        try {
            url = new URL(item.url);
            if (!["http:", "https:"].includes(url.protocol)) throw new Error("HTTP check needs an http(s) URL");
            if (item.checkPath && redirects === 0) {
                const [pathname, ...query] = String(item.checkPath).split("?");
                url.pathname = pathname;
                url.search = query.length ? `?${query.join("?")}` : "";
            }
        } catch (err) { resolve({ state: "unknown", message: err.message }); return; }
        const transport = url.protocol === "https:" ? https : http;
        const insecure = INSECURE_TLS || item.allowSelfSigned === true;
        const req = transport.get(url, { timeout: timeoutMs, rejectUnauthorized: !insecure, headers: { "User-Agent": "DSdashboard/4.3", "Accept": "*/*" } }, response => {
            const code = response.statusCode || 0;
            if (item.followRedirects && code >= 300 && code < 400 && response.headers.location && redirects < MAX_REDIRECTS) {
                response.resume();
                let next;
                try { next = new URL(response.headers.location, url); } catch (_) { next = null; }
                if (next && ["http:", "https:"].includes(next.protocol)) {
                    httpCheck({ ...item, url: next.href }, timeoutMs, redirects + 1, started).then(resolve);
                    return;
                }
            }
            let settled = false;
            const finish = (bodyText, failure = null) => {
                if (settled) return;
                settled = true;
                const duration = Date.now() - started;
                if (failure) {
                    resolve({ state: "offline", responseMs: duration, statusCode: code, message: `HTTP: ${failure}`.slice(0, 160) });
                    return;
                }
                const wanted = Number(item.expectedStatus || 0);
                let ok = wanted ? code === wanted : code >= 200 && code <= 399;
                let message = `HTTP ${code}`;
                if (ok && item.expectedText && !bodyText.includes(item.expectedText)) { ok = false; message = "HTTP: expected text not found"; }
                let state = ok ? "online" : "offline";
                const warnResponseMs = Number(item.warnResponseMs || 0);
                if (ok && warnResponseMs > 0 && duration > warnResponseMs) state = "warning";
                const result = { state, responseMs: duration, statusCode: code, message };
                if (url.protocol === "https:" && response.socket && typeof response.socket.getPeerCertificate === "function") {
                    applyCertificate(result, response.socket.getPeerCertificate(), item, ok);
                }
                resolve(result);
            };
            if (!item.expectedText) { finish(""); response.destroy(); return; }
            let body = "";
            let exceeded = false;
            response.setEncoding("utf8");
            response.on("data", chunk => {
                body += chunk;
                if (body.length > MAX_BODY_BYTES) {
                    exceeded = true;
                    finish(body.slice(0, MAX_BODY_BYTES), "response body exceeded size limit");
                    response.destroy();
                }
            });
            response.on("end", () => { if (!exceeded) finish(body); });
            response.on("close", () => { if (!settled) finish(body, "response closed before completion"); });
            response.on("error", err => finish(body, err.message));
        });
        req.on("timeout", () => req.destroy(new Error("HTTP timeout")));
        req.on("error", err => resolve({ state: "offline", responseMs: Date.now() - started, message: `HTTP: ${err.message}`.slice(0, 160) }));
    });
}
function applyCertificate(result, cert, item, ok) {
    if (!cert || !cert.valid_to) return;
    const expiry = Date.parse(cert.valid_to);
    if (!Number.isFinite(expiry)) return;
    result.tlsExpiresAt = new Date(expiry).toISOString();
    result.tlsDaysRemaining = Math.ceil((expiry - Date.now()) / 86400000);
    if (expiry <= Date.now()) result.state = "offline";
    else if (ok && result.tlsDaysRemaining <= Number(item.tlsWarnDays ?? 30) && result.state === "online") result.state = "warning";
}
function tcpCheck(item, timeoutMs = TIMEOUT_MS) {
    return new Promise(resolve => {
        const started = Date.now();
        let host, port;
        try {
            host = targetHost(item.url);
            const fromUrl = /^https?:\/\//i.test(item.url) ? new URL(item.url) : null;
            port = Number(item.checkPort || fromUrl?.port || (fromUrl?.protocol === "https:" ? 443 : 80));
            if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid TCP port");
        } catch (error) { resolve({ state: "unknown", message: error.message }); return; }
        const useTls = item.tlsCheck === true;
        const insecure = INSECURE_TLS || item.allowSelfSigned === true;
        const socket = useTls
            ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: !insecure })
            : net.createConnection({ host, port });
        let finished = false;
        function finish(state, message, extra = {}) {
            if (finished) return;
            finished = true;
            socket.destroy();
            const responseMs = Date.now() - started;
            const result = { state: state === "online" && item.warnResponseMs > 0 && responseMs > item.warnResponseMs ? "warning" : state, responseMs, message, ...extra };
            resolve(result);
        }
        socket.setTimeout(timeoutMs);
        socket.once(useTls ? "secureConnect" : "connect", () => {
            if (!useTls) return finish("online", `TCP ${port} open`);
            const result = { state: "online" };
            applyCertificate(result, socket.getPeerCertificate(), item, true);
            finish(result.state, `TLS ${port} ok`, { tlsExpiresAt: result.tlsExpiresAt, tlsDaysRemaining: result.tlsDaysRemaining });
        });
        socket.once("timeout", () => finish("offline", "TCP timeout"));
        socket.once("error", e => finish("offline", `${useTls ? "TLS" : "TCP"}: ${e.message}`.slice(0, 160)));
    });
}
function icmpCheck(item, timeoutMs = TIMEOUT_MS) {
    return new Promise(resolve => {
        const started = Date.now();
        let host;
        try { host = targetHost(item.url); } catch (e) { resolve({ state: "unknown", message: e.message }); return; }
        // execFile avoids shell expansion. '--' prevents option injection via hostnames.
        execFile("ping", ["-n", "-c", "1", "-W", String(Math.ceil(timeoutMs / 1000)), "--", host], { timeout: timeoutMs + 1000 }, (error, stdout, stderr) => {
            const responseMs = Date.now() - started;
            if (error && error.code === "ENOENT") { resolve({ state: "unknown", message: "Ping binary unavailable" }); return; }
            const state = error ? "offline" : (item.warnResponseMs > 0 && responseMs > item.warnResponseMs ? "warning" : "online");
            resolve({ state, responseMs, message: error ? (stderr.trim() || "ICMP unavailable").slice(0, 160) : "ICMP reachable" });
        });
    });
}
async function checkItem(item) {
    const checkedAt = new Date().toISOString();
    const checkType = checkerType(item);
    if (item.maintenance) return { state: "maintenance", checkedAt, checkType, message: "Maintenance mode" };
    try {
        const check = checkType === "http" ? httpCheck : checkType === "tcp" ? tcpCheck : icmpCheck;
        const result = await check(item);
        // Inversion swaps only clear reachable/unreachable results (not warnings/unknown).
        if (item.invertStatus) {
            if (result.state === "online") result.state = "offline";
            else if (result.state === "offline") result.state = "online";
        }
        return { ...result, checkedAt, checkType };
    } catch (error) { return { state: "unknown", checkedAt, checkType, message: String(error.message || error).slice(0, 160) }; }
}
function updateHistory(old, details, now = new Date()) {
    const history = old && typeof old === "object" && old.services && typeof old.services === "object" ? old : { version: 1, services: {} };
    const hour = now.toISOString().slice(0, 13) + ":00:00.000Z";
    const cutoff = new Date(now.getTime() - KEEP_HOURS * 3600000).toISOString();
    for (const [id, value] of Object.entries(details)) {
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
        const list = Array.isArray(history.services[id]) ? history.services[id] : [];
        const row = list.at(-1)?.hour === hour ? list.at(-1) : { hour, total: 0, up: 0, warn: 0, down: 0, responseTotal: 0, responseSamples: 0 };
        if (row !== list.at(-1)) list.push(row);
        if (["online", "warning", "offline"].includes(value.state)) {
            row.total++;
            if (value.state === "online") row.up++;
            if (value.state === "warning") row.warn++;
            if (value.state === "offline") row.down++;
        }
        if (Number.isFinite(value.responseMs)) { row.responseTotal += value.responseMs; row.responseSamples++; }
        history.services[id] = list.filter(item => item.hour >= cutoff).slice(-KEEP_HOURS);
    }
    // Keep bounded history and drop unconfigured IDs (after rename/deletion).
    for (const id of Object.keys(history.services)) if (!Object.hasOwn(details, id)) delete history.services[id];
    return history;
}
function historySummary(history) {
    const periods = { "24h": 24, "7d": 168, "30d": 720 };
    const result = {};
    const now = Date.now();
    for (const [id, rows] of Object.entries(history.services || {})) {
        const summary = {};
        for (const [label, hours] of Object.entries(periods)) {
            const relevant = (Array.isArray(rows) ? rows : []).filter(row => Date.parse(row.hour) >= now - hours * 3600000);
            const total = relevant.reduce((s, r) => s + r.total, 0);
            const up = relevant.reduce((s, r) => s + r.up + (r.warn || 0), 0); // slow/expiring-cert warnings are still available
            const responseSamples = relevant.reduce((s, r) => s + (r.responseSamples || 0), 0);
            const responseTotal = relevant.reduce((s, r) => s + (r.responseTotal || 0), 0);
            summary[label] = { samples: total, uptime: total ? Math.round(up / total * 10000) / 100 : null, avgResponseMs: responseSamples ? Math.round(responseTotal / responseSamples) : null };
        }
        // Fixed-width 24 hourly bars; absent hours are explicitly Unknown.
        const recent = Object.fromEntries((Array.isArray(rows) ? rows : []).map(r => [r.hour, r]));
        summary.hourly = Array.from({ length: 24 }, (_, index) => {
            const hour = new Date(Math.floor(now / 3600000) * 3600000 - (23 - index) * 3600000).toISOString();
            const row = recent[hour];
            const uptime = row?.total ? Math.round((row.up + (row.warn || 0)) / row.total * 10000) / 100 : null;
            const state = !row?.total ? "unknown" : row.down ? "offline" : row.warn ? "warning" : "online";
            return { hour, uptime, state };
        });
        result[id] = summary;
    }
    return result;
}

let historyCache = null;
let lastHistoryFlush = 0;
const monitorState = { lastRunAt: 0, lastCheckedCount: 0, running: false, startedAt: Date.now(), intervalMs: 0 };
const bus = new EventEmitter();

function readHistory() {
    if (!historyCache) historyCache = readJson(HISTORY_PATH, { version: 1, services: {} });
    return historyCache;
}
function flushHistory() {
    if (historyCache) { atomicJson(HISTORY_PATH, historyCache); lastHistoryFlush = Date.now(); }
}
function readEvents() { const v = readJson(EVENTS_PATH, []); return Array.isArray(v) ? v : []; }
function appendEvents(events) {
    if (!events.length) return;
    const all = readEvents().concat(events).slice(-MAX_EVENTS);
    atomicJson(EVENTS_PATH, all);
}

// Applies retry/flap protection: a single failed probe of a service that was up is not shown as offline
// until `failureThreshold` consecutive failures have been seen.
function applyFailureThreshold(item, detail, previous) {
    const threshold = Math.max(1, Math.min(10, Number(item.failureThreshold) || DEFAULT_FAILURE_THRESHOLD));
    if (detail.state === "offline") {
        const failures = (Number(previous?.failures) || 0) + 1;
        detail.failures = failures;
        if (failures < threshold && previous && (previous.state === "online" || previous.state === "warning")) {
            detail.rawState = "offline";
            detail.state = previous.state;
            detail.message = `${detail.message || "Check failed"} (retry ${failures}/${threshold})`.slice(0, 160);
        }
    } else if (detail.state === "online" || detail.state === "warning") {
        detail.failures = 0;
    } else {
        detail.failures = Number(previous?.failures) || 0;
    }
    return detail;
}

function transitionEvents(items, details, previousDetails, now) {
    const events = [];
    for (const item of items) {
        const before = previousDetails?.[item.id]?.state;
        const after = details[item.id]?.state;
        if (!before || !after || before === after) continue;
        const wasUp = before === "online" || before === "warning";
        const isUp = after === "online" || after === "warning";
        if ((wasUp && after === "offline") || (before === "offline" && isUp)) {
            events.push({ time: now, id: item.id, name: String(item.name || item.id).slice(0, 100), from: before, to: isUp ? "online" : "offline", message: String(details[item.id].message || "").slice(0, 160) });
        }
    }
    return events;
}

async function run(options = {}) {
    const config = readJson(CONFIG_PATH, { sections: [] });
    const items = Array.isArray(config.sections) ? config.sections.flatMap(s => Array.isArray(s.items) ? s.items : []) : [];
    const previous = readJson(STATUS_PATH, {});
    const previousDetails = previous && typeof previous === "object" ? previous._details : null;
    const details = {};
    // Small worker pool limits simultaneous I/O and avoids overloading network equipment.
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(items.length, 12) }, async () => {
        while (index < items.length) {
            const item = items[index++];
            if (!item || !/^[A-Za-z0-9_-]{1,64}$/.test(item.id) || !item.url) continue;
            details[item.id] = applyFailureThreshold(item, await checkItem(item), previousDetails?.[item.id]);
        }
    }));
    const checkedAt = new Date().toISOString();
    const status = { _meta: { checkedAt, version: 2 }, _details: details };
    for (const [id, detail] of Object.entries(details)) status[id] = detail.state === "online" || detail.state === "warning";
    atomicJson(STATUS_PATH, status);
    const history = updateHistory(readHistory(), details);
    historyCache = history;
    if (!options.throttleHistory || Date.now() - lastHistoryFlush >= HISTORY_FLUSH_MS) flushHistory();
    // The very first run only establishes a baseline: no events, no notifications.
    const events = previousDetails ? transitionEvents(items, details, previousDetails, checkedAt) : [];
    if (events.length) {
        try { appendEvents(events); } catch (error) { console.warn(`Could not write event log: ${error.message}`); }
        if (!options.skipNotifications) sendNotifications(events).catch(() => { /* logged inside */ });
    }
    monitorState.lastRunAt = Date.now();
    monitorState.lastCheckedCount = Object.keys(details).length;
    bus.emit("update", { checkedAt, events });
    return { checkedAt, checked: Object.keys(details).length, events };
}

// In-process scheduler (replaces spawning a new Node process every interval). Runs never overlap.
function startMonitor(intervalSeconds = 60) {
    const intervalMs = Math.max(10, Number(intervalSeconds) || 60) * 1000;
    monitorState.intervalMs = intervalMs;
    monitorState.startedAt = Date.now();
    let timer = null;
    let stopped = false;
    const tick = async () => {
        if (stopped || monitorState.running) return;
        monitorState.running = true;
        try { await run({ throttleHistory: true }); }
        catch (error) { console.error(JSON.stringify({ level: "error", event: "monitor_failed", error: String(error.message).slice(0, 200) })); }
        finally { monitorState.running = false; }
        if (!stopped) { timer = setTimeout(tick, intervalMs); timer.unref?.(); }
    };
    timer = setTimeout(tick, 1000); timer.unref?.();
    return { stop() { stopped = true; clearTimeout(timer); try { flushHistory(); } catch (_) { /* best effort */ } } };
}

function monitorHealth(now = Date.now()) {
    if (!monitorState.intervalMs) return { enabled: false, healthy: true };
    const maxAgeMs = Math.max(monitorState.intervalMs * 3, 180000);
    const reference = monitorState.lastRunAt || monitorState.startedAt;
    const ageSeconds = Math.round((now - reference) / 1000);
    return { enabled: true, healthy: now - reference <= maxAgeMs, lastRunAt: monitorState.lastRunAt ? new Date(monitorState.lastRunAt).toISOString() : null, ageSeconds, intervalSeconds: monitorState.intervalMs / 1000 };
}

if (require.main === module) run().then(value => console.log(`Status checked ${value.checked} services at ${value.checkedAt}`)).catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { httpCheck, tcpCheck, icmpCheck, checkItem, updateHistory, historySummary, run, startMonitor, monitorHealth, getHistory: readHistory, readEvents, applyFailureThreshold, transitionEvents, bus };
