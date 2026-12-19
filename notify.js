"use strict";
// Dependency-free outbound notifications (generic webhook, ntfy, Telegram) with a small persistent queue.
//
// Delivery semantics: AT LEAST ONCE. Every incident event is written to the queue (notify-queue.json) before it
// is considered handled; each destination has its own record with attempts and the next attempt time. After a
// crash or restart pending records are retried, so a notification can be delivered twice (for example when the
// process stops after the receiver accepted the message but before the record was marked as sent), but not
// silently lost. Secrets are never stored in the queue: records only name the destination, the credentials
// are read from the environment at send time.
const fs = require("node:fs");
const { writeJsonAtomic } = require("./fs-atomic");

const DAY = 24 * 3600 * 1000;

function validHttpUrl(value) {
    try { const u = new URL(String(value || "")); return u.protocol === "http:" || u.protocol === "https:"; }
    catch (_) { return false; }
}

function notifyConfig(env = process.env) {
    const cfg = {
        webhook: validHttpUrl(env.NOTIFY_WEBHOOK_URL) ? env.NOTIFY_WEBHOOK_URL : "",
        ntfy: validHttpUrl(env.NOTIFY_NTFY_URL) ? env.NOTIFY_NTFY_URL : "",
        ntfyToken: env.NOTIFY_NTFY_TOKEN || "",
        telegramToken: env.NOTIFY_TELEGRAM_BOT_TOKEN || "",
        telegramChat: env.NOTIFY_TELEGRAM_CHAT_ID || ""
    };
    cfg.enabled = Boolean(cfg.webhook || cfg.ntfy || (cfg.telegramToken && cfg.telegramChat));
    return cfg;
}
function enabledDestinations(env = process.env) {
    const cfg = notifyConfig(env);
    const out = [];
    if (cfg.webhook) out.push("webhook");
    if (cfg.ntfy) out.push("ntfy");
    if (cfg.telegramToken && cfg.telegramChat) out.push("telegram");
    return out;
}

function describe(event) {
    const down = event.to === "offline";
    const title = `${down ? "DOWN" : "UP"}: ${event.name}`;
    const text = `${event.name} is now ${event.to}${event.message ? ` (${event.message})` : ""}`;
    return { title, text, down };
}

// ntfy publishes JSON on the server root: POST <base>/ {"topic": "...", "title": ...}. The configured URL
// (https://host[/prefix]/topic[?query]) is split into base URL and topic so existing settings keep working.
function ntfyTarget(url) {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const topic = decodeURIComponent(segments.pop() || "");
    const base = new URL(parsed.href);
    base.pathname = `/${segments.map(encodeURIComponent).join("/")}${segments.length ? "/" : ""}`;
    return { url: base.href, topic };
}

function buildRequest(dest, event, env) {
    const cfg = notifyConfig(env);
    const { title, text, down } = describe(event);
    if (dest === "webhook" && cfg.webhook) {
        return { url: cfg.webhook, init: { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify({ title, text, ...event }) } };
    }
    if (dest === "ntfy" && cfg.ntfy) {
        const target = ntfyTarget(cfg.ntfy);
        if (!target.topic) throw Object.assign(new Error("ntfy URL has no topic"), { permanent: true });
        return {
            url: target.url,
            init: {
                method: "POST",
                headers: { "Content-Type": "application/json; charset=utf-8", ...(cfg.ntfyToken ? { Authorization: `Bearer ${cfg.ntfyToken}` } : {}) },
                body: JSON.stringify({ topic: target.topic, title, message: text, priority: down ? 4 : 3, tags: [down ? "rotating_light" : "white_check_mark"] })
            }
        };
    }
    if (dest === "telegram" && cfg.telegramToken && cfg.telegramChat) {
        return {
            url: `https://api.telegram.org/bot${encodeURIComponent(cfg.telegramToken)}/sendMessage`,
            init: { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify({ chat_id: cfg.telegramChat, text: `${title}\n${text}` }) }
        };
    }
    throw Object.assign(new Error(`destination ${dest} is no longer configured`), { permanent: true });
}

function parseRetryAfter(value, now) {
    if (!value) return 0;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(value);
    return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

function createNotifier(options = {}) {
    const env = options.env || process.env;
    const file = options.file || null;                 // null = in-memory only
    const log = options.log || console;
    const now = options.now || Date.now;
    const fetchImpl = options.fetch || ((url, init) => fetch(url, init));
    const num = (key, fallback, min, max) => { const v = Number(options[key] ?? fallback); return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback; };
    const maxAttempts = num("maxAttempts", env.NOTIFY_MAX_ATTEMPTS ?? 8, 1, 50);
    const baseMs = num("backoffBaseMs", Number(env.NOTIFY_RETRY_BASE_SECONDS ?? 30) * 1000, 10, 3600000);
    const capMs = num("backoffCapMs", 15 * 60 * 1000, baseMs, 24 * 3600000);
    const timeoutMs = num("timeoutMs", 8000, 200, 60000);
    const concurrency = num("concurrency", 2, 1, 8);
    const maxQueue = num("maxQueue", env.NOTIFY_QUEUE_MAX ?? 200, 10, 5000);
    const sentRetentionMs = num("sentRetentionMs", DAY, 1000, 30 * DAY);
    const failedRetentionMs = num("failedRetentionMs", 7 * DAY, 1000, 90 * DAY);

    let state = null;
    let active = 0;
    let timer = null;
    let wake = null;
    let stopped = false;
    const inFlight = new Set();
    let storageError = null;

    function load() {
        if (state) return state;
        state = { version: 1, items: [], counters: { dropped: 0, exhausted: 0, permanent: 0 } };
        if (file) {
            try {
                const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
                if (parsed && Array.isArray(parsed.items)) state = { version: 1, items: parsed.items.filter(i => i && i.id && i.dest), counters: { dropped: 0, exhausted: 0, permanent: 0, ...(parsed.counters || {}) } };
            } catch (error) {
                if (error.code !== "ENOENT") {
                    // A damaged queue is moved aside, never silently discarded.
                    try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); log.warn?.(JSON.stringify({ level: "warn", event: "notify_queue_corrupt" })); } catch (_) { /* ignore */ }
                }
            }
        }
        for (const item of state.items) if (item.status === "sending") item.status = "pending"; // interrupted attempt -> retry (at least once)
        prune();
        return state;
    }
    function persist() {
        if (!file) return true;
        try { writeJsonAtomic(file, state, { mode: 0o600, compact: true }); storageError = null; return true; }
        catch (error) { storageError = error.code || error.message; log.warn?.(JSON.stringify({ level: "warn", event: "notify_queue_write_failed", error: String(storageError).slice(0, 80) })); return false; }
    }
    function prune() {
        const t = now();
        state.items = state.items.filter(item => item.status === "pending" || t - Number(item.doneAt || item.createdAt) < (item.status === "sent" ? sentRetentionMs : failedRetentionMs));
    }

    function enqueue(events) {
        load();
        const destinations = enabledDestinations(env);
        let added = 0;
        for (const event of events || []) {
            const eventId = String(event.eventId || event.id);
            for (const dest of destinations) {
                const id = `${eventId}:${dest}`;
                if (state.items.some(item => item.id === id)) continue; // idempotent: a replayed event is never queued twice
                const pending = state.items.filter(item => item.status === "pending");
                if (pending.length >= maxQueue) {
                    const oldest = pending[0];
                    state.items = state.items.filter(item => item !== oldest);
                    state.counters.dropped++;
                    log.warn?.(JSON.stringify({ level: "warn", event: "notify_queue_full", dropped: oldest.id }));
                }
                state.items.push({ id, eventId, dest, event, createdAt: now(), attempts: 0, nextAttemptAt: now(), status: "pending", lastError: null });
                added++;
            }
        }
        if (added) persist();
        if (added) schedule(0);
        return { added, persisted: !storageError };
    }

    async function attempt(item) {
        item.attempts++;
        item.lastAttemptAt = now();
        let outcome;
        try {
            const request = buildRequest(item.dest, item.event, env);
            const response = await fetchImpl(request.url, { ...request.init, signal: AbortSignal.timeout(timeoutMs) });
            try { await response.body?.cancel?.(); } catch (_) { /* body already consumed */ }
            if (response.status >= 200 && response.status < 300) outcome = { ok: true };
            else if (response.status === 429) outcome = { retry: true, error: "HTTP 429", wait: parseRetryAfter(response.headers?.get?.("retry-after"), now()) };
            else if (response.status === 408 || response.status >= 500) outcome = { retry: true, error: `HTTP ${response.status}` };
            else outcome = { permanent: true, error: `HTTP ${response.status}` };
        } catch (error) {
            outcome = error.permanent ? { permanent: true, error: String(error.message).slice(0, 100) }
                : { retry: true, error: error.name === "TimeoutError" || error.name === "AbortError" ? "timeout" : "network error" };
        }
        const t = now();
        if (outcome.ok) { item.status = "sent"; item.doneAt = t; item.lastError = null; }
        else if (outcome.permanent) { item.status = "failed"; item.doneAt = t; item.lastError = outcome.error; state.counters.permanent++; log.warn?.(JSON.stringify({ level: "warn", event: "notify_failed_permanently", dest: item.dest, error: outcome.error })); }
        else if (item.attempts >= maxAttempts) { item.status = "failed"; item.doneAt = t; item.lastError = `${outcome.error} (gave up after ${item.attempts} attempts)`; state.counters.exhausted++; log.warn?.(JSON.stringify({ level: "warn", event: "notify_exhausted", dest: item.dest, attempts: item.attempts })); }
        else {
            const backoff = Math.min(capMs, baseMs * 2 ** (item.attempts - 1));
            item.status = "pending";
            item.nextAttemptAt = t + Math.max(backoff, Math.min(outcome.wait || 0, 3600000));
            item.lastError = outcome.error;
        }
        persist();
    }

    async function pump() {
        load();
        if (stopped) return;
        prune();
        const t = now();
        const due = state.items.filter(item => item.status === "pending" && item.nextAttemptAt <= t && !inFlight.has(item.id));
        for (const item of due) {
            if (active >= concurrency) break;
            active++; inFlight.add(item.id);
            attempt(item).catch(() => {}).finally(() => { active--; inFlight.delete(item.id); schedule(0); if (wake) wake(); });
        }
        const next = state.items.filter(item => item.status === "pending" && !inFlight.has(item.id)).map(item => item.nextAttemptAt);
        if (next.length && !stopped) schedule(Math.max(50, Math.min(...next) - now()));
    }
    function schedule(delay) {
        if (stopped) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { timer = null; pump().catch(() => {}); }, Math.min(delay, 60000));
        timer.unref?.();
    }

    function stats() {
        load();
        const pending = state.items.filter(i => i.status === "pending");
        const failed = state.items.filter(i => i.status === "failed");
        return {
            pending: pending.length, failed: failed.length, sent: state.items.filter(i => i.status === "sent").length,
            dropped: state.counters.dropped, exhausted: state.counters.exhausted, permanent: state.counters.permanent,
            oldestPendingAgeSeconds: pending.length ? Math.round((now() - Math.min(...pending.map(i => i.createdAt))) / 1000) : 0,
            storageError
        };
    }

    // Standalone runs: wait (bounded) until nothing is due or in flight, remaining retries stay persisted.
    async function drain(maxMs = 15000) {
        load();
        const deadline = Date.now() + maxMs;
        while (Date.now() < deadline) {
            await pump();
            const busy = active > 0 || state.items.some(item => item.status === "pending" && item.nextAttemptAt <= now());
            if (!busy) break;
            await new Promise(resolve => { wake = resolve; setTimeout(resolve, 100).unref?.(); });
        }
        wake = null;
    }

    function start() { stopped = false; load(); schedule(0); }
    function stop() { stopped = true; if (timer) clearTimeout(timer); timer = null; }
    return { enqueue, start, stop, drain, stats, pump, _items: () => (load(), state.items) };
}

module.exports = { notifyConfig, enabledDestinations, describe, createNotifier, ntfyTarget, buildRequest };
