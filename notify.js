"use strict";
// Dependency-free outbound notifications (generic webhook, ntfy, Telegram).
// Configured only through environment variables; failures never break monitoring.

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

function describe(event) {
    const down = event.to === "offline";
    const title = `${down ? "DOWN" : "UP"}: ${event.name}`;
    const text = `${event.name} is now ${event.to}${event.message ? ` (${event.message})` : ""}`;
    return { title, text, down };
}

async function post(url, options) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

async function sendNotifications(events, env = process.env, log = console) {
    const cfg = notifyConfig(env);
    if (!cfg.enabled || !events.length) return { sent: 0 };
    let sent = 0;
    for (const event of events) {
        const { title, text, down } = describe(event);
        const jobs = [];
        if (cfg.webhook) jobs.push(["webhook", () => post(cfg.webhook, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title, text, ...event })
        })]);
        if (cfg.ntfy) jobs.push(["ntfy", () => post(cfg.ntfy, {
            method: "POST",
            headers: {
                // Header values must be latin-1 safe; names are ASCII-folded.
                Title: title.replace(/[^\x20-\x7e]/g, "?"),
                Priority: down ? "high" : "default",
                Tags: down ? "rotating_light" : "white_check_mark",
                ...(cfg.ntfyToken ? { Authorization: `Bearer ${cfg.ntfyToken}` } : {})
            },
            body: text
        })]);
        if (cfg.telegramToken && cfg.telegramChat) jobs.push(["telegram", () => post(
            `https://api.telegram.org/bot${encodeURIComponent(cfg.telegramToken)}/sendMessage`,
            { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: cfg.telegramChat, text: `${title}\n${text}` }) }
        )]);
        for (const [name, job] of jobs) {
            try { await job(); sent++; }
            catch (error) { log.warn(JSON.stringify({ level: "warn", event: "notify_failed", channel: name, error: String(error.message).slice(0, 120) })); }
        }
    }
    return { sent };
}

module.exports = { notifyConfig, sendNotifications, describe };
