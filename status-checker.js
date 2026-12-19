"use strict";
// Dependency-free health checks, incident tracking and the (single-owner) monitor cycle.
//
// Ownership: exactly one process runs cycles and writes status/history/events/queue files. Inside the server the
// scheduler and the manual trigger share one serialized runner; the standalone mode (check-services.sh) is only
// allowed while the built-in monitor is not running (cross-process lock, see monitor-lock.js).
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const tls = require("node:tls");
const { EventEmitter } = require("node:events");
const { execFile } = require("node:child_process");
const { CONFIG_PATH, STATUS_PATH, HISTORY_PATH, EVENTS_PATH, LOCK_PATH, QUEUE_PATH } = require("./runtime-paths");
const { writeJsonAtomic } = require("./fs-atomic");
const { createConfigStore } = require("./config-store");
const { createNotifier } = require("./notify");
const { createMonitorLock } = require("./monitor-lock");

const clampEnv = (value, fallback, min, max) => { const n = Number(value); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
const TIMEOUT_MS = Math.max(1000, Math.min(30000, clampEnv(process.env.STATUS_TIMEOUT, 5, 1, 30) * 1000));
// Absolute deadline for one whole check (DNS + connect + TLS + every redirect hop + body). Default: 3x the idle timeout.
const DEADLINE_MS = Math.max(TIMEOUT_MS, Math.min(120000, clampEnv(process.env.STATUS_DEADLINE, TIMEOUT_MS * 3 / 1000, 1, 120) * 1000));
const INSECURE_TLS = process.env.STATUS_INSECURE_TLS === "true";
const KEEP_HOURS = 24 * 31;
const MAX_EVENTS = 500;
const DEFAULT_FAILURE_THRESHOLD = Math.max(1, Math.min(10, Number(process.env.STATUS_FAILURE_THRESHOLD || 2) || 2));
const HISTORY_FLUSH_MS = Math.max(0, Number(process.env.HISTORY_FLUSH_SECONDS ?? 300) * 1000);
const MAX_BODY_BYTES = 256 * 1024;
const MAX_REDIRECTS = 5;
const CHECK_CONCURRENCY = 12;

const log = (level, event, fields = {}) => console[level === "error" ? "error" : level === "warn" ? "warn" : "log"](JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }));

// ---------------------------------------------------------------------------------------------------------------
// Persistence helpers. Damaged files are moved aside (never interpreted as "empty" and never overwritten blindly).
function readJsonStrict(file, fallback) {
    let raw;
    try { raw = fs.readFileSync(file, "utf8"); }
    catch (error) { return error.code === "ENOENT" ? { state: "missing", value: fallback } : { state: "unreadable", value: fallback, error }; }
    try { return { state: "ok", value: JSON.parse(raw) }; }
    catch (_) {
        const aside = `${file}.corrupt-${Date.now()}`;
        try { fs.renameSync(file, aside); } catch (_) { /* leave it where it is */ }
        log("warn", "data_file_corrupt", { file: path.basename(file), movedTo: path.basename(aside) });
        monitorState.notices.push({ code: "data_file_corrupt", file: path.basename(file), at: new Date().toISOString() });
        monitorState.notices = monitorState.notices.slice(-10);
        return { state: "corrupt", value: fallback };
    }
}
const readJson = (file, fallback) => readJsonStrict(file, fallback).value;
const atomicJson = (file, data, options = {}) => writeJsonAtomic(file, data, { mode: options.mode ?? 0o600, fsync: options.fsync, compact: true });

// ---------------------------------------------------------------------------------------------------------------
// Check primitives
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
const normalizedHost = url => url.hostname.toLowerCase().replace(/\.$/, "");

function applyCertificate(result, cert, item, ok) {
    if (!cert || !cert.valid_to) return;
    const expiry = Date.parse(cert.valid_to);
    if (!Number.isFinite(expiry)) return;
    result.tlsExpiresAt = new Date(expiry).toISOString();
    result.tlsDaysRemaining = Math.ceil((expiry - Date.now()) / 86400000);
    if (expiry <= Date.now()) result.state = "offline";
    else if (ok && result.tlsDaysRemaining <= Number(item.tlsWarnDays ?? 30) && result.state === "online") result.state = "warning";
}

// One HTTP request. Resolves { redirect } | { code, body, cert, ... } | { failure }. Never throws, always cleans up.
function requestOnce(url, item, timeoutMs, signal, { wantBody, followRedirects }) {
    return new Promise(resolve => {
        let settled = false;
        let req = null;
        const done = value => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            resolve(value);
        };
        const onAbort = () => { done({ failure: "deadline exceeded" }); try { req?.destroy(); } catch (_) { /* gone */ } };
        if (signal.aborted) return done({ failure: "deadline exceeded" });
        signal.addEventListener("abort", onAbort, { once: true });
        const transport = url.protocol === "https:" ? https : http;
        const insecure = INSECURE_TLS || item.allowSelfSigned === true;
        req = transport.get(url, { timeout: timeoutMs, agent: false, rejectUnauthorized: !insecure, headers: { "User-Agent": "DSdashboard/4.3", "Accept": "*/*", "Connection": "close" } }, response => {
            const code = response.statusCode || 0;
            if (followRedirects && code >= 300 && code < 400 && response.headers.location) {
                response.resume();
                response.destroy();
                return done({ redirect: String(response.headers.location), code });
            }
            const cert = url.protocol === "https:" && response.socket && typeof response.socket.getPeerCertificate === "function" ? response.socket.getPeerCertificate() : null;
            if (!wantBody) { done({ code, cert }); response.destroy(); return; }
            const chunks = [];
            let size = 0;
            response.on("data", chunk => {
                size += chunk.length;
                if (size > MAX_BODY_BYTES) { done({ failure: "response body exceeded size limit", code }); response.destroy(); return; }
                chunks.push(chunk);
            });
            response.on("end", () => done({ code, cert, body: Buffer.concat(chunks, size).toString("utf8") }));
            response.on("close", () => { if (!response.complete) done({ failure: "response closed before completion", code }); });
            response.on("error", err => done({ failure: err.message, code }));
        });
        req.on("timeout", () => req.destroy(new Error("HTTP timeout")));
        req.on("error", err => done({ failure: signal.aborted ? "deadline exceeded" : err.message }));
    });
}

function redirectViolation(from, to, item) {
    if (!["http:", "https:"].includes(to.protocol)) return `redirect to unsupported protocol ${to.protocol}`;
    if (to.username || to.password) return "redirect target contains credentials";
    if (normalizedHost(from) !== normalizedHost(to) && item.redirectCrossHost !== true) return `redirect to another host (${normalizedHost(to)}) is not allowed; enable "Allow redirects to other hosts" for this service`;
    if (from.protocol === "https:" && to.protocol === "http:" && item.redirectDowngrade !== true) return 'redirect from HTTPS to HTTP is not allowed; enable "Allow HTTPS to HTTP redirects" for this service';
    return null;
}

async function httpCheck(item, timeoutMs = TIMEOUT_MS, deadlineMs = DEADLINE_MS) {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deadlineMs);
    const offline = (message, extra = {}) => ({ state: "offline", responseMs: Date.now() - started, message: `HTTP: ${message}`.slice(0, 160), ...extra });
    try {
        let url;
        try {
            url = new URL(item.url);
            if (!["http:", "https:"].includes(url.protocol)) throw new Error("HTTP check needs an http(s) URL");
            if (item.checkPath) {
                const [pathname, ...query] = String(item.checkPath).split("?");
                url.pathname = pathname;
                url.search = query.length ? `?${query.join("?")}` : "";
            }
        } catch (err) { return { state: "unknown", message: err.message }; }
        for (let hop = 0; ; hop++) {
            const res = await requestOnce(url, item, timeoutMs, controller.signal, { wantBody: Boolean(item.expectedText), followRedirects: item.followRedirects === true });
            if (res.redirect !== undefined) {
                if (hop >= MAX_REDIRECTS) return offline(`too many redirects (more than ${MAX_REDIRECTS})`, { statusCode: res.code });
                let next;
                try { next = new URL(res.redirect, url); } catch (_) { return offline("invalid redirect location", { statusCode: res.code }); }
                const violation = redirectViolation(url, next, item);
                if (violation) return offline(violation, { statusCode: res.code });
                url = next;
                continue;
            }
            if (res.failure) return offline(res.failure, res.code ? { statusCode: res.code } : {});
            const duration = Date.now() - started;
            const wanted = Number(item.expectedStatus || 0);
            let ok = wanted ? res.code === wanted : res.code >= 200 && res.code <= 399;
            let message = `HTTP ${res.code}`;
            if (ok && item.expectedText && !String(res.body).includes(item.expectedText)) { ok = false; message = "HTTP: expected text not found"; }
            let state = ok ? "online" : "offline";
            const warnResponseMs = Number(item.warnResponseMs || 0);
            if (ok && warnResponseMs > 0 && duration > warnResponseMs) state = "warning";
            const result = { state, responseMs: duration, statusCode: res.code, message };
            if (url.protocol === "https:") applyCertificate(result, res.cert, item, ok);
            return result;
        }
    } finally { clearTimeout(timer); }
}

function tcpCheck(item, timeoutMs = TIMEOUT_MS, deadlineMs = DEADLINE_MS) {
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
        const deadline = setTimeout(() => finish("offline", `${useTls ? "TLS" : "TCP"}: deadline exceeded`), deadlineMs);
        function finish(state, message, extra = {}) {
            if (finished) return;
            finished = true;
            clearTimeout(deadline);
            socket.removeAllListeners();
            socket.on("error", () => {});
            socket.destroy();
            const responseMs = Date.now() - started;
            resolve({ state: state === "online" && item.warnResponseMs > 0 && responseMs > item.warnResponseMs ? "warning" : state, responseMs, message, ...extra });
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

function icmpCheck(item, timeoutMs = TIMEOUT_MS, deadlineMs = DEADLINE_MS) {
    return new Promise(resolve => {
        const started = Date.now();
        let host;
        try { host = targetHost(item.url); } catch (e) { resolve({ state: "unknown", message: e.message }); return; }
        // execFile avoids shell expansion. '--' prevents option injection via hostnames; the child is killed at the deadline.
        execFile("ping", ["-n", "-c", "1", "-W", String(Math.ceil(timeoutMs / 1000)), "--", host], { timeout: Math.min(deadlineMs, timeoutMs + 1000), killSignal: "SIGKILL" }, (error, stdout, stderr) => {
            const responseMs = Date.now() - started;
            if (error && error.code === "ENOENT") { resolve({ state: "unknown", message: "Ping binary unavailable" }); return; }
            const state = error ? "offline" : (item.warnResponseMs > 0 && responseMs > item.warnResponseMs ? "warning" : "online");
            resolve({ state, responseMs, message: error ? (String(stderr || "").trim() || (error.killed ? "ICMP deadline exceeded" : "ICMP unavailable")).slice(0, 160) : "ICMP reachable" });
        });
    });
}

async function checkItem(item) {
    const checkedAt = new Date().toISOString();
    const checkType = checkerType(item);
    if (item.maintenance) return { state: "maintenance", checkedAt, checkType, message: "Maintenance mode" };
    let backstop;
    try {
        const check = checkType === "http" ? httpCheck : checkType === "tcp" ? tcpCheck : icmpCheck;
        // The checks abort themselves at the deadline; this guard only protects the cycle against a defect.
        const guard = new Promise(resolve => { backstop = setTimeout(() => resolve({ state: "unknown", message: "check did not finish in time" }), DEADLINE_MS + 3000); });
        const result = await Promise.race([check(item), guard]);
        if (item.invertStatus) {
            if (result.state === "online") result.state = "offline";
            else if (result.state === "offline") result.state = "online";
        }
        return { ...result, checkedAt, checkType };
    } catch (error) { return { state: "unknown", checkedAt, checkType, message: String(error.message || error).slice(0, 160) }; }
    finally { clearTimeout(backstop); }
}

// ---------------------------------------------------------------------------------------------------------------
// State machine. raw probe state -> effective state (after failureThreshold) -> incident events.
//
//  raw \ previous effective | none (first check) | online/warning        | offline               | unknown/maintenance
//  online/warning           | baseline, no event | no event              | UP only if incident   | UP only if incident open
//  offline, failures < N    | baseline: offline  | stays previous state  | stays offline         | effective unknown (retry)
//  offline, failures >= N   | baseline: offline  | DOWN (opens incident) | no event (still down) | DOWN unless incident open
//  unknown (config/binary)  | baseline           | effective unknown     | effective unknown     | unknown, no event
//  maintenance              | baseline           | effective maintenance, never an event or notification
//
// The first check of a service only establishes a baseline: no event, no notification. A service that is already
// offline at that moment has no registered incident, so its later recovery does not produce an UP event either
// (an "UP" without a recorded "DOWN" would be misleading). Incident ids are stable so a replay after a crash
// (before status.json was committed) produces the same event ids and is de-duplicated.
const sha1 = text => crypto.createHash("sha1").update(text).digest("hex").slice(0, 20);

function thresholdFor(item) { return Math.max(1, Math.min(10, Number(item.failureThreshold) || DEFAULT_FAILURE_THRESHOLD)); }

// Computes the next detail record. Does not mutate `previous`.
function nextDetail(item, check, previous, checkedAt = check.checkedAt || new Date().toISOString()) {
    const rawState = check.state;
    const detail = { ...check, rawState, checkedAt };
    const prevFailures = Number(previous?.failures) || 0;
    const threshold = thresholdFor(item);
    if (rawState === "offline") detail.failures = prevFailures + 1;
    else if (rawState === "online" || rawState === "warning" || rawState === "maintenance") detail.failures = 0;
    else detail.failures = prevFailures;
    let effective = rawState;
    if (rawState === "offline" && previous && previous.state !== "offline" && detail.failures < threshold) {
        effective = previous.state === "online" || previous.state === "warning" ? previous.state : "unknown";
        detail.message = `${detail.message || "Check failed"} (retry ${detail.failures}/${threshold})`.slice(0, 160);
    }
    detail.state = effective;
    detail.since = previous && previous.state === effective ? (previous.since || previous.checkedAt || checkedAt) : checkedAt;
    // incidentId: undefined (legacy record), null (no open incident) or the id of the DOWN event that opened it.
    let incidentId = previous ? previous.incidentId : null;
    if (previous && incidentId === undefined) incidentId = previous.state === "offline" ? `legacy-${item.id}` : null;
    let event = null;
    if (previous) {
        const up = effective === "online" || effective === "warning";
        if (effective === "offline" && !incidentId) {
            const eventId = sha1(`${item.id}|down|${previous.since || previous.checkedAt || ""}|${previous.state}`);
            event = { eventId, kind: "down", time: checkedAt, id: item.id, name: String(item.name || item.id).slice(0, 100), from: previous.state, to: "offline", message: String(detail.message || "").slice(0, 160), incidentId: eventId };
            incidentId = eventId;
        } else if (up && incidentId) {
            const eventId = sha1(`${incidentId}|up`);
            event = { eventId, kind: "up", time: checkedAt, id: item.id, name: String(item.name || item.id).slice(0, 100), from: previous.state, to: "online", message: String(detail.message || "").slice(0, 160), incidentId };
            incidentId = null;
        }
    }
    detail.incidentId = incidentId ?? null;
    return { detail, event };
}

// Backwards compatible helper (4.3.0 API): applies the failure threshold and returns the detail.
function applyFailureThreshold(item, detail, previous) { return nextDetail(item, detail, previous, detail.checkedAt || new Date().toISOString()).detail; }

// Legacy helper kept for tests/tools: events for a set of item transitions (effective states only).
function transitionEvents(items, details, previousDetails, now) {
    const events = [];
    for (const item of items) {
        const previous = previousDetails?.[item.id];
        const current = details[item.id];
        if (!previous || !current) continue;
        const { event } = nextDetail(item, { ...current, state: current.rawState || current.state }, previous, now);
        if (event) events.push(event);
    }
    return events;
}

// ---------------------------------------------------------------------------------------------------------------
// History (raw observations; unknown/maintenance never count as verified uptime)
function updateHistory(old, details, now = new Date(), activeIds = null) {
    const history = old && typeof old === "object" && old.services && typeof old.services === "object" ? old : { version: 1, services: {} };
    const hour = now.toISOString().slice(0, 13) + ":00:00.000Z";
    const cutoff = new Date(now.getTime() - KEEP_HOURS * 3600000).toISOString();
    for (const [id, value] of Object.entries(details)) {
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
        const list = Array.isArray(history.services[id]) ? history.services[id] : [];
        const row = list.at(-1)?.hour === hour ? list.at(-1) : { hour, total: 0, up: 0, warn: 0, down: 0, responseTotal: 0, responseSamples: 0 };
        if (row !== list.at(-1)) list.push(row);
        const observed = value.rawState || value.state;
        if (["online", "warning", "offline"].includes(observed)) {
            row.total++;
            if (observed === "online") row.up++;
            if (observed === "warning") row.warn++;
            if (observed === "offline") row.down++;
        }
        if (Number.isFinite(value.responseMs) && ["online", "warning", "offline"].includes(observed)) { row.responseTotal += value.responseMs; row.responseSamples++; }
        history.services[id] = list.filter(item => item.hour >= cutoff).slice(-KEEP_HOURS);
    }
    // Drop IDs that are no longer configured (rename/deletion). A service that was merely skipped keeps its history.
    const keep = activeIds || new Set(Object.keys(details));
    for (const id of Object.keys(history.services)) if (!keep.has(id)) delete history.services[id];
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
            const hoursObserved = relevant.filter(r => r.total > 0).length;
            summary[label] = {
                samples: total,
                uptime: total ? Math.round(up / total * 10000) / 100 : null,
                avgResponseMs: responseSamples ? Math.round(responseTotal / responseSamples) : null,
                hoursObserved,
                coverage: Math.round(Math.min(1, hoursObserved / hours) * 1000) / 10   // % of the period that has at least one real sample
            };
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

// ---------------------------------------------------------------------------------------------------------------
// Monitor state, storage and notifier
const bus = new EventEmitter();
const configStore = createConfigStore(CONFIG_PATH);
const monitorState = {
    lastRunAt: 0, lastCheckedCount: 0, running: false, startedAt: Date.now(), intervalMs: 0, owner: "none",
    storage: new Map(), degradedConfig: null, consecutiveFailures: 0, notices: [], lastError: null, ownerLost: false
};
let historyCache = null;
let historyDirty = false;
let lastHistoryFlush = 0;
let notifier = null;
let lock = null;

function getNotifier() {
    if (!notifier) notifier = createNotifier({ file: QUEUE_PATH, env: process.env, log: { warn: line => console.warn(line) } });
    return notifier;
}
const storageOk = code => monitorState.storage.delete(code);
const storageFail = (code, error) => {
    if (!monitorState.storage.has(code)) log("error", "storage_failure", { area: code, error: String(error.code || error.message).slice(0, 80) });
    monitorState.storage.set(code, { since: monitorState.storage.get(code)?.since || new Date().toISOString(), error: String(error.code || error.message).slice(0, 80) });
};

function readHistory() {
    if (!historyCache) {
        const read = readJsonStrict(HISTORY_PATH, { version: 1, services: {} });
        historyCache = read.value && typeof read.value === "object" && read.value.services ? read.value : { version: 1, services: {} };
        if (read.state === "unreadable") storageFail("history", read.error);
    }
    return historyCache;
}
function flushHistory() {
    if (!historyCache) return true;
    try { atomicJson(HISTORY_PATH, historyCache); lastHistoryFlush = Date.now(); historyDirty = false; storageOk("history"); return true; }
    catch (error) { storageFail("history", error); return false; }
}
function readEvents() { const v = readJson(EVENTS_PATH, []); return Array.isArray(v) ? v : []; }
// Idempotent: events whose eventId is already stored are not written again.
function appendEvents(events) {
    if (!events.length) return;
    const existing = readEvents();
    const known = new Set(existing.map(e => e.eventId).filter(Boolean));
    const fresh = events.filter(e => !known.has(e.eventId));
    if (!fresh.length) return;
    atomicJson(EVENTS_PATH, existing.concat(fresh).slice(-MAX_EVENTS));
}

// Item properties that define WHAT is being checked. A cycle result is only valid for an unchanged fingerprint.
const FINGERPRINT_KEYS = ["url", "checkType", "checkPort", "checkPath", "expectedStatus", "expectedText", "followRedirects", "redirectCrossHost", "redirectDowngrade", "allowSelfSigned", "tlsCheck", "invertStatus", "maintenance", "warnResponseMs", "tlsWarnDays", "failureThreshold"];
function fingerprint(item) { return sha1(JSON.stringify(FINGERPRINT_KEYS.map(key => item[key] ?? null))); }
const flattenItems = config => Array.isArray(config?.sections) ? config.sections.flatMap(s => Array.isArray(s.items) ? s.items : []) : [];
const validItem = item => item && /^[A-Za-z0-9_-]{1,64}$/.test(item.id) && item.url;

// One monitor cycle. All publishing happens synchronously at the end, so the configuration cannot change
// between the final revision check and the writes.
async function cycle(options = {}) {
    const monitored = configStore.forMonitor();
    monitorState.degradedConfig = monitored.degraded;
    if (!monitored.config) throw Object.assign(new Error(`Monitoring skipped: ${monitored.degraded?.message || "configuration unavailable"}`), { code: "config_unavailable" });
    const startRevision = monitored.revision;
    const items = flattenItems(monitored.config).filter(validItem);
    const prevRead = readJsonStrict(STATUS_PATH, {});
    const previous = prevRead.value && typeof prevRead.value === "object" ? prevRead.value : {};
    const previousDetails = previous._details && typeof previous._details === "object" ? previous._details : null;
    const checks = new Map();
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(items.length, CHECK_CONCURRENCY) }, async () => {
        while (index < items.length) {
            const item = items[index++];
            checks.set(item.id, { item, fingerprint: fingerprint(item), result: await checkItem(item) });
        }
    }));

    // --- publication (synchronous from here) ---
    const latest = configStore.forMonitor();
    let rerun = false;
    const currentItems = latest.config ? flattenItems(latest.config).filter(validItem) : items;
    const currentById = new Map(currentItems.map(item => [item.id, item]));
    if (latest.revision !== startRevision) {
        // The configuration changed while checks were running: keep only results for unchanged checks.
        for (const [id, entry] of [...checks]) {
            const now = currentById.get(id);
            if (!now || fingerprint(now) !== entry.fingerprint) { checks.delete(id); }
        }
        rerun = true;
    }
    const checkedAt = new Date().toISOString();
    const details = {};
    const events = [];
    for (const [id, entry] of checks) {
        const item = currentById.get(id) || entry.item;       // names may have changed without invalidating the check
        const { detail, event } = nextDetail(item, entry.result, previousDetails?.[id], checkedAt);
        details[id] = detail;
        if (event) events.push(event);
    }
    // Persist incident events BEFORE the new state is committed. If that fails, the affected services keep their
    // previous state and the transition is detected again next cycle (stable event ids prevent duplicates).
    let eventsPersisted = true;
    if (events.length) {
        try { appendEvents(events); storageOk("events"); }
        catch (error) {
            eventsPersisted = false;
            storageFail("events", error);
            for (const event of events) { if (previousDetails?.[event.id]) details[event.id] = previousDetails[event.id]; else delete details[event.id]; }
        }
    }
    const published = eventsPersisted ? events : [];
    if (published.length && !options.skipNotifications) {
        const queued = getNotifier().enqueue(published);
        if (!queued.persisted) storageFail("queue", new Error(getNotifier().stats().storageError || "queue write failed")); else storageOk("queue");
    }
    // History: raw observations of this cycle. A failing flush is retried every cycle and never hides events.
    const activeIds = new Set(currentItems.map(item => item.id));
    historyCache = updateHistory(readHistory(), details, new Date(), activeIds);
    historyDirty = true;
    if (!options.throttleHistory || Date.now() - lastHistoryFlush >= HISTORY_FLUSH_MS || monitorState.storage.has("history")) flushHistory();
    // Status = commit point. Services whose result was discarded keep their previous record.
    const status = { _meta: { checkedAt, version: 3, configRevision: latest.revision }, _details: {} };
    for (const item of currentItems) {
        const detail = details[item.id] || previousDetails?.[item.id];
        if (!detail) continue;
        status._details[item.id] = detail;
        status[item.id] = detail.state === "online" || detail.state === "warning";
    }
    try { atomicJson(STATUS_PATH, status, { mode: 0o644, fsync: false }); storageOk("status"); }
    catch (error) { storageFail("status", error); throw error; }
    monitorState.lastRunAt = Date.now();
    monitorState.lastCheckedCount = Object.keys(details).length;
    monitorState.consecutiveFailures = 0;
    monitorState.lastError = null;
    bus.emit("update", { checkedAt, events: published, configRevision: latest.revision });
    if (rerun) setImmediate(() => requestRun({ reason: "config-changed" }).catch(() => {}));
    return { checkedAt, checked: Object.keys(details).length, events: published, discarded: items.length - checks.size };
}

// ---------------------------------------------------------------------------------------------------------------
// Serialized runner shared by scheduler, manual trigger and tests
let runChain = Promise.resolve();
let queuedRun = null;
function run(options = {}) {
    monitorState.running = true;
    const task = runChain.then(async () => {
        try { return await cycle(options); }
        finally { monitorState.running = false; }
    });
    runChain = task.catch(() => {});
    return task;
}
// Manual/automatic trigger with a bounded queue: at most one run executing and one waiting; further requests coalesce.
function requestRun(options = {}) {
    if (!monitorState.running && !queuedRun) return Promise.resolve({ state: "started", result: run({ throttleHistory: true, ...options }) });
    if (!queuedRun) {
        queuedRun = runChain.then(() => { queuedRun = null; return run({ throttleHistory: true, ...options }); }).catch(error => { queuedRun = null; throw error; });
        queuedRun.catch(() => {});
        return Promise.resolve({ state: "queued", result: queuedRun });
    }
    return Promise.resolve({ state: "already-queued", result: queuedRun });
}

function acquireOwnership(mode) {
    if (!lock) lock = createMonitorLock(LOCK_PATH, { mode });
    const outcome = lock.tryAcquire();
    if (outcome.acquired) { historyCache = null; monitorState.owner = mode; monitorState.ownerLost = false; monitorState.ownerBusy = null; }
    else monitorState.ownerBusy = outcome.owner || { unknown: true };
    return outcome;
}

// In-process scheduler (server). Runs never overlap and only the lock owner executes cycles.
function startMonitor(intervalSeconds = 60) {
    const intervalMs = Math.max(10, Number(intervalSeconds) || 60) * 1000;
    monitorState.intervalMs = intervalMs;
    monitorState.startedAt = Date.now();
    let timer = null;
    let stopped = false;
    let heartbeatStarted = false;
    const schedule = ms => { if (!stopped) { timer = setTimeout(tick, ms); timer.unref?.(); } };
    const tick = async () => {
        if (stopped) return;
        if (!acquireOwnership("builtin").acquired) { schedule(10000); return; }
        if (!heartbeatStarted) {
            heartbeatStarted = true;
            lock.startHeartbeat(() => { heartbeatStarted = false; monitorState.ownerLost = true; monitorState.owner = "none"; log("error", "monitor_ownership_lost"); });
        }
        try { await run({ throttleHistory: true }); }
        catch (error) {
            monitorState.consecutiveFailures++;
            monitorState.lastError = String(error.message).slice(0, 160);
            log("error", "monitor_failed", { error: monitorState.lastError });
        }
        schedule(intervalMs);
    };
    schedule(1000);
    getNotifier().start();
    return {
        stop() {
            stopped = true; clearTimeout(timer);
            try { if (historyDirty || historyCache) flushHistory(); } catch (_) { /* best effort */ }
            try { getNotifier().stop(); } catch (_) { /* best effort */ }
            try { lock?.release(); } catch (_) { /* best effort */ }
        }
    };
}

const isOwner = () => monitorState.owner === "builtin" && !monitorState.ownerLost && Boolean(lock && lock.isHeld());

function monitorHealth(now = Date.now()) {
    const problems = [];
    const notifications = notifier ? notifier.stats() : null;
    const enabled = Boolean(monitorState.intervalMs);
    let ageSeconds = null;
    if (enabled) {
        const maxAgeMs = Math.max(monitorState.intervalMs * 3, 180000);
        const reference = monitorState.lastRunAt || monitorState.startedAt;
        ageSeconds = Math.round((now - reference) / 1000);
        if (now - reference > maxAgeMs) problems.push({ code: "monitor_stale", message: `No completed monitoring cycle for ${ageSeconds} s` });
        if (monitorState.ownerLost) problems.push({ code: "monitor_owner_lost", message: "Another process took over monitoring ownership" });
        else if (monitorState.ownerBusy && monitorState.owner === "none") problems.push({ code: "monitor_owner_busy", message: "Another process owns the monitor lock" });
        if (monitorState.consecutiveFailures >= 3) problems.push({ code: "monitor_failing", message: `Last ${monitorState.consecutiveFailures} cycles failed: ${monitorState.lastError}` });
    }
    if (monitorState.degradedConfig) problems.push({ code: monitorState.degradedConfig.code, message: monitorState.degradedConfig.message });
    for (const [code, info] of monitorState.storage) problems.push({ code: `storage_${code}`, message: `Cannot write ${code} data (${info.error}) since ${info.since}` });
    if (notifications && notifications.storageError && !monitorState.storage.has("queue")) problems.push({ code: "storage_queue", message: `Cannot write notification queue (${notifications.storageError})` });
    return {
        enabled, healthy: problems.length === 0,
        lastRunAt: monitorState.lastRunAt ? new Date(monitorState.lastRunAt).toISOString() : null,
        ageSeconds, intervalSeconds: enabled ? monitorState.intervalMs / 1000 : null, problems, notices: monitorState.notices.slice(-5), notifications
    };
}

// Standalone mode (check-services.sh): refuses to run while the built-in monitor owns the lock.
async function runStandalone() {
    const outcome = acquireOwnership("standalone");
    if (!outcome.acquired) {
        const owner = outcome.owner || {};
        const message = `Monitoring is owned by another process (${owner.mode || "unknown"} pid ${owner.pid || "?"}). ` +
            "Use Edit Mode > \"Run check now\" (POST /api/monitor/run) when the built-in monitor is enabled, or set DASHBOARD_MONITOR=false to use this script.";
        console.error(message);
        return { exitCode: 3, message };
    }
    try {
        const result = await run();
        await getNotifier().drain(15000);
        flushHistory();
        console.log(`Status checked ${result.checked} services at ${result.checkedAt}`);
        return { exitCode: 0 };
    } finally { lock.release(); }
}

if (require.main === module) runStandalone().then(value => { process.exitCode = value.exitCode; }).catch(error => { console.error(error); process.exitCode = 1; });

module.exports = {
    httpCheck, tcpCheck, icmpCheck, checkItem, updateHistory, historySummary, run, requestRun, startMonitor, monitorHealth,
    getHistory: readHistory, readEvents, applyFailureThreshold, transitionEvents, nextDetail, fingerprint, bus, configStore,
    getNotifier, flushHistory, isOwner, runStandalone, monitorState, DEADLINE_MS, TIMEOUT_MS, normalizedHost, redirectViolation
};
