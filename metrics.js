"use strict";
// Prometheus text exposition (format 0.0.4): one HELP/TYPE header per metric family followed by all samples of
// that family, labels escaped, bounded cardinality.
const MAX_SERIES = 5000;
const clip = (value, max = 100) => String(value).slice(0, max);
function promLabel(value) { return clip(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n"); }
function number(value) { return Number.isFinite(value) ? String(value) : null; }

function renderMetrics({ version, config, status, history, health }) {
    const families = [
        ["dsdashboard_info", "gauge", "Build information.", []],
        ["dsdashboard_service_up", "gauge", "1 when the service is online or in warning state, 0 when offline.", []],
        ["dsdashboard_service_response_ms", "gauge", "Last response time in milliseconds.", []],
        ["dsdashboard_service_tls_days_remaining", "gauge", "Days until TLS certificate expiry.", []],
        ["dsdashboard_service_uptime_ratio_24h", "gauge", "Observed availability over the last 24 hours (0-1), based on probe samples.", []],
        ["dsdashboard_service_uptime_samples_24h", "gauge", "Number of probe samples behind the 24 hour availability ratio.", []],
        ["dsdashboard_last_check_timestamp_seconds", "gauge", "Unix time of the last completed check cycle.", []],
        ["dsdashboard_monitor_healthy", "gauge", "1 when the monitor, storage and configuration are healthy.", []],
        ["dsdashboard_notification_queue_pending", "gauge", "Notifications waiting for delivery.", []],
        ["dsdashboard_notification_queue_failed", "gauge", "Notifications that could not be delivered (permanent or exhausted).", []],
        ["dsdashboard_metrics_truncated", "gauge", "1 when the series limit was reached and services were omitted.", []]
    ];
    const by = Object.fromEntries(families.map(f => [f[0], f[3]]));
    by.dsdashboard_info.push(`dsdashboard_info{version="${promLabel(version)}"} 1`);
    let series = 0, truncated = 0;
    outer: for (const section of config.sections || []) for (const item of section.items || []) {
        const detail = status._details?.[item.id];
        if (!detail) continue;
        if (series >= MAX_SERIES) { truncated = 1; break outer; }
        const labels = `id="${promLabel(item.id)}",name="${promLabel(item.name)}",section="${promLabel(section.title)}"`;
        if (["online", "warning", "offline"].includes(detail.state)) { by.dsdashboard_service_up.push(`dsdashboard_service_up{${labels}} ${detail.state === "offline" ? 0 : 1}`); series++; }
        if (number(detail.responseMs) !== null) { by.dsdashboard_service_response_ms.push(`dsdashboard_service_response_ms{${labels}} ${detail.responseMs}`); series++; }
        if (number(detail.tlsDaysRemaining) !== null) { by.dsdashboard_service_tls_days_remaining.push(`dsdashboard_service_tls_days_remaining{${labels}} ${detail.tlsDaysRemaining}`); series++; }
        const day = history[item.id]?.["24h"];
        if (day && Number.isFinite(day.uptime)) { by.dsdashboard_service_uptime_ratio_24h.push(`dsdashboard_service_uptime_ratio_24h{${labels}} ${day.uptime / 100}`); by.dsdashboard_service_uptime_samples_24h.push(`dsdashboard_service_uptime_samples_24h{${labels}} ${day.samples}`); series += 2; }
    }
    const checkedAt = Date.parse(status._meta?.checkedAt || "");
    by.dsdashboard_last_check_timestamp_seconds.push(`dsdashboard_last_check_timestamp_seconds ${Number.isFinite(checkedAt) ? Math.round(checkedAt / 1000) : 0}`);
    by.dsdashboard_monitor_healthy.push(`dsdashboard_monitor_healthy ${health && health.healthy === false ? 0 : 1}`);
    by.dsdashboard_notification_queue_pending.push(`dsdashboard_notification_queue_pending ${health?.notifications?.pending ?? 0}`);
    by.dsdashboard_notification_queue_failed.push(`dsdashboard_notification_queue_failed ${health?.notifications?.failed ?? 0}`);
    by.dsdashboard_metrics_truncated.push(`dsdashboard_metrics_truncated ${truncated}`);
    const lines = [];
    for (const [name, type, help, samples] of families) {
        if (!samples.length) continue;
        lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples);
    }
    return lines.join("\n") + "\n";
}
module.exports = { renderMetrics, promLabel, MAX_SERIES };
