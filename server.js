"use strict";

const http = require("http");
const net = require("node:net");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const { SITE_DIR, DATA_DIR, CONFIG_PATH, STATUS_PATH, HISTORY_PATH, EVENTS_PATH } = require("./runtime-paths");
const monitor = require("./status-checker");
const { historySummary, configStore } = monitor;
const { publicWebUrl, discoverFavicon, FaviconError } = require("./favicon-fetcher");
const { sanitizeConfig, clampNumber } = require("./config-schema");
const { readJsonBody, httpError } = require("./http-body");
const { writeJsonAtomic, writeFileAtomic } = require("./fs-atomic");
const passwords = require("./password");
const { createIconService, IconError } = require("./icon-service");
const { createStreamHub } = require("./sse");
const { renderMetrics } = require("./metrics");

const PORT = Number(process.env.PORT || 3000);
const SAMPLE_DIR = path.join(__dirname, "defaults");
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(__dirname, "public");
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, "backups");
const SECURITY_PATH = process.env.SECURITY_PATH || path.join(DATA_DIR, "security.json");
const ICON_CACHE_DIR = path.join(DATA_DIR, "icon-cache");
const FAVICON_DIR = path.join(DATA_DIR, "favicon-cache");
const FAVICON_INDEX = path.join(FAVICON_DIR, "index.json");
// Enabled by default. Explicit false (or an invalid value) disables outbound favicon fetches.
const FAVICON_ENABLED = String(process.env.DASHBOARD_FAVICONS_ENABLED ?? "true").trim().toLowerCase() === "true";
const FAVICON_PATTERN = /^fav:([a-f0-9]{64})\.(png|ico|webp)$/;
const FAVICON_FILE_PATTERN = /^([a-f0-9]{64})\.(png|ico|webp)$/;
const FAVICON_MAX_FILES = 300;
let activeFaviconFetches = 0;
const faviconInFlight = new Map();
const BACKUP_MAX_FILES = clampNumber(Number(process.env.BACKUP_MAX_FILES || 100), 5, 1000);
// Pinned to an immutable commit of homarr-labs/dashboard-icons (verified: tree.json and svg/ png/ webp/ exist there).
// Override with DASHBOARD_ICON_ORIGIN to follow another tag/commit or a mirror.
const DEFAULT_ICON_COMMIT = "a3b1928ca23eb004d33577c7473474aeb0d58bef";
const DASHBOARD_ICON_ORIGIN = String(process.env.DASHBOARD_ICON_ORIGIN || `https://raw.githubusercontent.com/homarr-labs/dashboard-icons/${DEFAULT_ICON_COMMIT}`).replace(/\/+$/, "");
const ICON_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ICON_FORMATS = new Set(["svg", "png", "webp"]);
// true | false | auto. auto = Secure only when the request really arrived over HTTPS (direct TLS, or a trusted proxy).
const COOKIE_SECURE_MODE = (() => {
    const value = String(process.env.COOKIE_SECURE || "auto").trim().toLowerCase();
    if (["true", "false", "auto"].includes(value)) return value;
    console.warn(JSON.stringify({ level: "warn", event: "cookie_secure_invalid", value: value.slice(0, 20), using: "auto" }));
    return "auto";
})();
const DEFAULT_TIMEOUT_MINUTES = clampNumber(Number(process.env.SESSION_TIMEOUT_MINUTES || 30), 10, 480);
const MIN_PASSWORD_LENGTH = 16;
const SESSION_COOKIE = "dashboard_session";
const APP_VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version || "0.0.0"; } catch (_) { return "0.0.0"; } })();
const STATUS_INTERVAL_SECONDS = Number(process.env.STATUS_INTERVAL ?? 60);
const MONITOR_ENABLED = process.env.DASHBOARD_MONITOR !== "false" && STATUS_INTERVAL_SECONDS > 0;
// Number of trusted reverse-proxy hops in front of the app (0 = none). "true" means 1.
// Forwarded headers are only accepted from explicitly trusted immediate peers (TRUSTED_PROXY_CIDRS).
const TRUSTED_PROXY_CIDRS = String(process.env.TRUSTED_PROXY_CIDRS || "").split(",").map(x => x.trim()).filter(Boolean);
const TRUST_PROXY_HOPS = (() => { const v = String(process.env.TRUST_PROXY || "0").toLowerCase(); if (v === "true") return 1; const n = Number(v); return Number.isInteger(n) && n > 0 && n <= 5 ? n : 0; })();
const METRICS_TOKEN = String(process.env.METRICS_TOKEN || "");
const PUBLIC_STATUS_PAGE = String(process.env.PUBLIC_STATUS_PAGE || "false").toLowerCase() === "true";
const staticCache = new Map();
const staticCompressing = new Map();

const MIME_TYPES = new Map([
    [".html", "text/html; charset=utf-8"],
    [".css", "text/css; charset=utf-8"],
    [".js", "application/javascript; charset=utf-8"],
    [".json", "application/json; charset=utf-8"],
    [".ico", "image/x-icon"],
    [".png", "image/png"],
    [".jpg", "image/jpeg"],
    [".jpeg", "image/jpeg"],
    [".webp", "image/webp"],
    [".svg", "image/svg+xml; charset=utf-8"]
]);

const sessions = new Map();
const streamHub = createStreamHub({ maxStreams: 50, maxPerKey: Number(process.env.SSE_MAX_PER_CLIENT || 5) });
const iconService = createIconService({
    cacheDir: ICON_CACHE_DIR, origin: DASHBOARD_ICON_ORIGIN, concurrency: 4,
    log: (event, detail) => logEvent("icon_" + event, { detail: String(detail).slice(0, 120) })
});

// Log values are single-line, length-limited and free of control characters (log injection / noise).
function logClean(value) { return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?").slice(0, 200) : value; }
function logEvent(event, fields = {}) {
    const safe = {};
    for (const [key, value] of Object.entries(fields)) safe[key] = logClean(value);
    console.log(JSON.stringify({ time: new Date().toISOString(), event, ...safe }));
}
const writeJson = (file, data, mode) => writeJsonAtomic(file, data, { mode });

// ---------------------------------------------------------------------------------------------------------------
// Request routing
const server = http.createServer(async (req, res) => {
    try {
        setSecurityHeaders(req, res);

        const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
        let pathname;
        try { pathname = decodeURIComponent(parsedUrl.pathname); }
        catch (_) { sendJson(res, 400, { error: "Bad request" }); return; }

        if (pathname === "/metrics") { handleMetrics(req, res); return; }
        if (PUBLIC_STATUS_PAGE && (pathname === "/status" || pathname === "/status/")) { servePublicStatus(req, res); return; }

        if (pathname.startsWith("/favicons/")) { await serveCachedFavicon(req, res, pathname); return; }
        if (pathname.startsWith("/icons/")) { await serveDashboardIcon(req, res, pathname); return; }
        if (pathname.startsWith("/api/")) { await handleApi(req, res, pathname); return; }

        await serveStatic(req, res, pathname);
    } catch (error) {
        // Errors created with httpError() carry an explicit status and a message that is safe to show. Anything else
        // (file system errors, bugs) is logged and reported generically so paths and internals never leak.
        const explicit = Number.isInteger(error.status);
        const status = explicit ? error.status : 500;
        if (!explicit) console.error(error);
        if (res.headersSent) { try { res.end(); } catch (_) { /* gone */ } return; }
        const headers = {};
        if (error.retryAfter) headers["Retry-After"] = String(error.retryAfter);
        // The body reader drains rejected uploads without buffering them.
        const payload = { error: explicit ? error.message : "Internal server error" };
        if (explicit && error.code) payload.code = error.code;
        if (explicit && error.current?.revision) payload.currentRevision = error.current.revision;
        sendJson(res, status, payload, headers);
    }
});

async function handleApi(req, res, pathname) {
    if ((req.method === "GET" || req.method === "HEAD") && pathname === "/api/health") {
        const health = getHealth();
        sendJson(res, health.healthy ? 200 : 503, { healthy: health.healthy, status: health.healthy ? "ok" : "degraded", version: APP_VERSION, monitor: health.monitor, problems: health.problems });
        return;
    }
    if (req.method === "GET" && pathname === "/api/version") {
        sendJson(res, 200, { version: APP_VERSION });
        return;
    }
    if (req.method === "GET" && ["/api/config", "/api/status", "/api/history", "/api/incidents", "/api/stream"].includes(pathname)) {
        const session = getSession(req);
        if (loadSecurityConfig().privateView && !session) {
            sendJson(res, 401, { error: "Private dashboard: sign in to view services." });
            return;
        }
        if (pathname === "/api/config") {
            const view = configStore.view();
            res.setHeader("ETag", `"${view.revision}"`);
            sendJson(res, 200, { config: view.config, revision: view.revision, saveId: view.saveId, editable: view.editable !== false, degraded: view.degraded, state: view.state });
        }
        if (pathname === "/api/status") sendJson(res, 200, { status: readJsonFile(STATUS_PATH, {}), configRevision: configStore.revision() });
        if (pathname === "/api/history") sendJson(res, 200, { history: historySummary(MONITOR_ENABLED ? monitor.getHistory() : readJsonFile(HISTORY_PATH, { services: {} })) });
        if (pathname === "/api/incidents") sendJson(res, 200, { events: readJsonFile(EVENTS_PATH, []).slice(-50).reverse() });
        if (pathname === "/api/stream") openStream(req, res, session);
        return;
    }

    if (req.method === "GET" && pathname === "/api/session") {
        const session = getSession(req);
        if (!session) {
            sendJson(res, 200, { authenticated: false, privateView: loadSecurityConfig().privateView });
            return;
        }
        sendJson(res, 200, {
            authenticated: true,
            csrfToken: session.csrfToken,
            privateView: loadSecurityConfig().privateView,
            expiresAt: new Date(session.expiresAt).toISOString()
        });
        return;
    }

    if (req.method === "POST" && pathname === "/api/login") {
        await handleLogin(req, res);
        return;
    }

    if (req.method === "POST" && pathname === "/api/logout") {
        const sid = getCookie(req, SESSION_COOKIE);
        const session = sid ? getSession(req) : null;
        if (session) {
            // A logout is a state change: it needs the CSRF token so a third-party page cannot sign the user out.
            if (!requireCsrf(req, res, session)) return;
            endSession(sid);
        }
        logEvent("logout", { ip: getClientIp(req) });
        clearSessionCookie(req, res);
        sendJson(res, 200, { success: true });
        return;
    }

    const session = requireAuth(req, res);
    if (!session) return;

    if (req.method === "GET" && pathname === "/api/favicon-settings") {
        sendJson(res, 200, { enabled: FAVICON_ENABLED, publicWebsitesOnly: true, formats: ["png", "ico", "webp"] });
        return;
    }

    if (req.method === "POST" && pathname === "/api/favicon") {
        if (!requireCsrf(req, res, session)) return;
        if (!FAVICON_ENABLED) {
            sendJson(res, 403, { error: "Site favicon fetching is disabled. Set DASHBOARD_FAVICONS_ENABLED=true or remove the override." });
            return;
        }
        await handleFaviconFetch(req, res, session);
        return;
    }

    if (req.method === "GET" && pathname === "/api/icon-catalog") {
        const { icons, formats, cached, stale, unavailable } = await iconService.catalog();
        sendJson(res, 200, { icons, formats, cached, ...(stale ? { stale } : {}), ...(unavailable ? { unavailable } : {}) });
        return;
    }

    if (req.method === "GET" && pathname === "/api/security") {
        const security = loadSecurityConfig();
        sendJson(res, 200, {
            requirePassword: true,
            privateView: Boolean(security.privateView),
            backupMaxFiles: BACKUP_MAX_FILES,
            sessionTimeoutMinutes: security.sessionTimeoutMinutes,
            passwordManaged: true
        });
        return;
    }

    if (req.method === "POST" && pathname === "/api/security") {
        if (!requireCsrf(req, res, session)) return;
        await handleSecurityUpdate(req, res, session);
        return;
    }

    if (req.method === "GET" && pathname === "/api/backups") {
        sendJson(res, 200, { backups: listBackups(), retentionLimit: BACKUP_MAX_FILES });
        return;
    }

    if (req.method === "POST" && pathname === "/api/backup") {
        if (!requireCsrf(req, res, session)) return;
        const backup = await configStore.runExclusive(async () => createBackup({ manual: true }));
        logEvent("backup_created", { ip: getClientIp(req), backup: backup.name });
        sendJson(res, 200, { success: true, ...backup });
        return;
    }

    if (req.method === "POST" && pathname === "/api/monitor/run") {
        if (!requireCsrf(req, res, session)) return;
        if (!MONITOR_ENABLED) { sendJson(res, 409, { error: "Built-in monitoring is disabled (STATUS_INTERVAL=0 or DASHBOARD_MONITOR=false).", code: "monitor_disabled" }); return; }
        if (!monitor.isOwner()) { sendJson(res, 409, { error: "This process does not currently own monitoring (starting up, or another process holds the lock).", code: "monitor_not_owner" }); return; }
        const now = Date.now();
        if (session.lastManualRun && now - session.lastManualRun < 5000) { sendJson(res, 429, { error: "A check was requested a moment ago." }, { "Retry-After": "5" }); return; }
        session.lastManualRun = now;
        const outcome = await monitor.requestRun({ reason: "manual" });
        outcome.result.catch(error => logEvent("manual_run_failed", { error: String(error.message).slice(0, 120) }));
        logEvent("monitor_run_requested", { ip: getClientIp(req), state: outcome.state });
        sendJson(res, 202, { success: true, state: outcome.state });
        return;
    }

    if (req.method === "POST" && pathname === "/api/save-config") {
        if (!requireCsrf(req, res, session)) return;
        const body = await readJsonBody(req);
        const { baseRevision, saveId, config: candidate } = unwrapSave(req, body);
        const done = configStore.view();
        // A retry of a save that already committed (lost response) is acknowledged without a second write.
        if (saveId && done.saveId === saveId) {
            sendJson(res, 200, { success: true, config: done.config, revision: done.revision, saveId, alreadyApplied: true });
            return;
        }
        const sanitized = sanitizeConfig(candidate);
        const result = await configStore.mutate({
            baseRevision, saveId,
            compute: () => sanitized,
            beforeCommit: () => createBackup({ automatic: true })
        });
        logEvent("config_saved", { ip: getClientIp(req), sections: sanitized.sections.length });
        sendJson(res, 200, { success: true, config: result.config, revision: result.revision, saveId: saveId || null, ...(result.warnings.length ? { warnings: result.warnings } : {}) });
        return;
    }

    if (req.method === "POST" && pathname === "/api/restore") {
        if (!requireCsrf(req, res, session)) return;
        const body = await readJsonBody(req);
        const name = String(body.name || "");
        const { baseRevision, saveId } = unwrapSave(req, body, false);
        const file = backupPath(name);
        if (!file || !fs.existsSync(file)) {
            sendJson(res, 404, { error: "Backup not found" });
            return;
        }
        const result = await configStore.mutate({
            baseRevision, saveId, allowCorrupt: true,
            compute: () => sanitizeConfig(readJsonFile(file, null)),
            beforeCommit: () => createBackup({ automatic: true })
        });
        logEvent("config_restored", { ip: getClientIp(req), backup: name });
        sendJson(res, 200, { success: true, config: result.config, revision: result.revision, saveId: saveId || null });
        return;
    }

    const previewMatch = pathname.match(/^\/api\/backup\/([^/]+)\/preview$/);
    if (req.method === "GET" && previewMatch) {
        const backup = backupPath(previewMatch[1]);
        if (!backup || !fs.existsSync(backup)) { sendJson(res, 404, { error: "Backup not found" }); return; }
        const saved = sanitizeConfig(readJsonFile(backup, null));
        const current = sanitizeConfig(configStore.view().config);
        const summarize = config => ({ sections: config.sections.length, services: config.sections.reduce((sum, sec) => sum + sec.items.length, 0) });
        sendJson(res, 200, { backup: summarize(saved), current: summarize(current), valid: true });
        return;
    }

    const backupMatch = pathname.match(/^\/api\/backup\/([^/]+)$/);
    if (backupMatch) {
        const name = backupMatch[1];
        if (req.method === "DELETE" && !requireCsrf(req, res, session)) return; // auth + CSRF before any existence check
        const file = backupPath(name);
        if (!file || !fs.existsSync(file)) {
            sendJson(res, 404, { error: "Backup not found" });
            return;
        }

        if (req.method === "GET") {
            res.writeHead(200, {
                "Content-Type": "application/json; charset=utf-8",
                "Content-Disposition": `attachment; filename="${name}"`,
                "Cache-Control": "no-store"
            });
            fs.createReadStream(file).pipe(res);
            return;
        }

        if (req.method === "DELETE") {
            fs.unlinkSync(file);
            logEvent("backup_deleted", { ip: getClientIp(req), backup: name });
            sendJson(res, 200, { success: true });
            return;
        }
    }

    sendJson(res, 404, { error: "Not found" });
}

// Save/restore envelope. New clients send { config, baseRevision, saveId }; the 4.3.0 shape (configuration at the
// top level) is still accepted, but a revision is mandatory either way (header If-Match is accepted too).
function unwrapSave(req, body, wantConfig = true) {
    const isObject = body && typeof body === "object" && !Array.isArray(body);
    const header = String(req.headers["if-match"] || "").replace(/^W\//, "").replace(/^"|"$/g, "");
    const baseRevision = isObject && typeof body.baseRevision === "string" ? body.baseRevision : (header || undefined);
    const saveId = isObject && typeof body.saveId === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(body.saveId) ? body.saveId : null;
    const config = wantConfig ? (isObject && body.config !== undefined ? body.config : body) : undefined;
    return { baseRevision, saveId, config };
}

function getHealth() {
    const monitorHealth = monitor.monitorHealth();
    const problems = [...(monitorHealth.problems || [])];
    const view = configStore.view();
    if (view.degraded && !problems.some(p => p.code === view.degraded.code)) problems.push({ code: view.degraded.code, message: view.degraded.message });
    return { healthy: problems.length === 0, problems, monitor: { enabled: monitorHealth.enabled, lastRunAt: monitorHealth.lastRunAt || null, ageSeconds: monitorHealth.ageSeconds ?? null, intervalSeconds: monitorHealth.intervalSeconds ?? null }, notifications: monitorHealth.notifications };
}

// ---------------------------------------------------------------------------------------------------------------
// Login, sessions, security settings
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_PER_KEY_LIMIT = 8;
const LOGIN_GLOBAL_LIMIT = 60;
const LOGIN_MAX_KEYS = 5000;
const loginAttempts = new Map();
const pendingLogins = new Map();
let pendingTotal = 0;
let passwordRevision = 0;
const MAX_SESSIONS = 256;
const globalFailures = [];
const knownGoodIps = new Map(); // ip key -> last successful login (these may still log in while the global ceiling is hit)

// IPv4 per address, IPv6 per /64 (one customer network = one bucket, so rotating addresses inside it does not help).
function loginKey(ip) {
    let value = String(ip || "unknown");
    if (value.startsWith("::ffff:") && net.isIP(value.slice(7)) === 4) value = value.slice(7);
    if (net.isIP(value) === 6) {
        const bytes = ipToBytes(value);
        if (bytes) return `v6:${bytes.subarray(0, 8).toString("hex")}`;
    }
    return value;
}
function retryAfterSeconds(times) {
    if (!times.length) return 60;
    return Math.max(1, Math.ceil((times[0] + LOGIN_WINDOW_MS - Date.now()) / 1000));
}
function loginThrottle(key) {
    const now = Date.now();
    const bucket = (loginAttempts.has(key) || pendingLogins.has(key)) ? key : (loginAttempts.size + pendingLogins.size >= LOGIN_MAX_KEYS ? "overflow" : key);
    const attempts = (loginAttempts.get(bucket) || []).filter(timestamp => now - timestamp < LOGIN_WINDOW_MS);
    if (attempts.length) loginAttempts.set(bucket, attempts); else loginAttempts.delete(bucket);
    if (attempts.length + (pendingLogins.get(bucket) || 0) >= LOGIN_PER_KEY_LIMIT) return { limited: true, retryAfter: retryAfterSeconds(attempts) };
    while (globalFailures.length && globalFailures[0] < now - LOGIN_WINDOW_MS) globalFailures.shift();
    if (globalFailures.length + pendingTotal >= LOGIN_GLOBAL_LIMIT && !knownGoodIps.has(key)) return { limited: true, retryAfter: retryAfterSeconds(globalFailures) };
    return { limited: false, bucket };
}
function registerFailedLogin(bucket) {
    const attempts = loginAttempts.get(bucket) || [];
    attempts.push(Date.now());
    loginAttempts.set(bucket, attempts);
    globalFailures.push(Date.now());
    if (globalFailures.length > LOGIN_GLOBAL_LIMIT * 4) globalFailures.splice(0, globalFailures.length - LOGIN_GLOBAL_LIMIT * 4);
}
function cleanLoginState() {
    const now = Date.now();
    for (const [key, attempts] of loginAttempts) {
        const fresh = attempts.filter(timestamp => now - timestamp < LOGIN_WINDOW_MS);
        if (fresh.length) loginAttempts.set(key, fresh); else loginAttempts.delete(key);
    }
    for (const [key, time] of knownGoodIps) if (now - time > 24 * 3600000) knownGoodIps.delete(key);
    if (knownGoodIps.size > 200) for (const key of knownGoodIps.keys()) { knownGoodIps.delete(key); if (knownGoodIps.size <= 150) break; }
}

async function handleLogin(req, res) {
    const ip = getClientIp(req);
    const key = loginKey(ip);
    const gate = loginThrottle(key);
    if (gate.limited) {
        logEvent("login_throttled", { ip });
        sendJson(res, 429, { error: "Too many login attempts. Try again later." }, { "Retry-After": String(gate.retryAfter) });
        return;
    }

    pendingLogins.set(gate.bucket, (pendingLogins.get(gate.bucket) || 0) + 1);
    pendingTotal++;
    try {
        const body = await readJsonBody(req);
        const password = String(body.password || "");
        const revision = passwordRevision;
        const security = loadSecurityConfig();

        if (!await passwords.verifyPassword(password, security.password)) {
            registerFailedLogin(gate.bucket);
            logEvent("login_failed", { ip });
            sendJson(res, 401, { error: "Invalid password" });
            return;
        }

        if (passwords.needsRehash(security.password)) await upgradePasswordHash(password, security.password);
        await withSecurityLock(() => {
            if (revision !== passwordRevision) throw httpError(401, "Password changed; sign in again.");
            loginAttempts.delete(gate.bucket);
            knownGoodIps.set(key, Date.now());
            cleanExpiredSessions();
            while (sessions.size >= MAX_SESSIONS) endSession(sessions.keys().next().value);
            const sessionTimeoutMinutes = loadSecurityConfig().sessionTimeoutMinutes || DEFAULT_TIMEOUT_MINUTES;
            const sid = randomToken(32);
            const csrfToken = randomToken(32);
            const expiresAt = Date.now() + sessionTimeoutMinutes * 60 * 1000;
            sessions.set(sid, { csrfToken, expiresAt });
            setSessionCookie(req, res, sid, sessionTimeoutMinutes);
            logEvent("login_ok", { ip });
            sendJson(res, 200, {
                success: true,
                authenticated: true,
                csrfToken,
                expiresAt: new Date(expiresAt).toISOString()
        });
        });
    } finally {
        pendingTotal--;
        const remaining = pendingLogins.get(gate.bucket) - 1;
        if (remaining) pendingLogins.set(gate.bucket, remaining); else pendingLogins.delete(gate.bucket);
    }
}

// Migrates an old/weak scrypt hash after a successful login. The new hash is computed AND verified before the
// file is touched, and only replaces the hash that was just verified (a concurrent password change wins).
let securityChain = Promise.resolve();
function withSecurityLock(task) { const run = securityChain.then(task, task); securityChain = run.catch(() => {}); return run; }
async function upgradePasswordHash(password, oldHash) {
    try {
        const replacement = await passwords.hashPassword(password);
        if (!await passwords.verifyPassword(password, replacement)) return;
        await withSecurityLock(async () => {
            const current = loadSecurityConfig();
            if (current.password.hash !== oldHash.hash || current.password.salt !== oldHash.salt) return;
            current.password = replacement;
            current.updatedAt = new Date().toISOString();
            writeJson(SECURITY_PATH, current, 0o600);
            logEvent("password_hash_upgraded", { params: `N=${replacement.N}` });
        });
    } catch (error) { logEvent("password_hash_upgrade_failed", { error: String(error.message).slice(0, 100) }); }
}

async function handleSecurityUpdate(req, res, session) {
    const body = await readJsonBody(req);
    const security = loadSecurityConfig();
    const revision = passwordRevision;
    const currentPassword = String(body.currentPassword || "");
    const newPassword = String(body.newPassword || "");
    const timeout = clampNumber(Number(body.sessionTimeoutMinutes || security.sessionTimeoutMinutes || DEFAULT_TIMEOUT_MINUTES), 10, 480);
    if (body.privateView !== undefined && typeof body.privateView !== "boolean") {
        sendJson(res, 400, { error: "privateView must be a boolean" });
        return;
    }
    let newHash = null;
    if (newPassword) {
        if (newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > 200) {
            sendJson(res, 400, { error: `New password must be between ${MIN_PASSWORD_LENGTH} and 200 characters.` });
            return;
        }
        if (!await passwords.verifyPassword(currentPassword, security.password)) {
            sendJson(res, 401, { error: "Current password is incorrect." });
            return;
        }
        newHash = await passwords.hashPassword(newPassword);
    }
    const result = await withSecurityLock(async () => {
        const latest = loadSecurityConfig();
        if (sessions.get(session.sid) !== session || session.expiresAt <= Date.now()) throw httpError(401, "Session ended.");
        if (newHash && revision !== passwordRevision) throw httpError(409, "Password changed; retry.");
        if (newHash) latest.password = newHash;
        latest.privateView = body.privateView === undefined ? Boolean(latest.privateView) : body.privateView;
        latest.sessionTimeoutMinutes = body.sessionTimeoutMinutes === undefined ? latest.sessionTimeoutMinutes : timeout;
        latest.updatedAt = new Date().toISOString();
        writeJson(SECURITY_PATH, latest, 0o600);
        if (newHash) passwordRevision++;
        if (newHash) {
            // A password change signs out every other session and closes their live streams.
            for (const [sid, other] of [...sessions.entries()]) if (other !== session) endSession(sid);
            logEvent("password_changed", { ip: getClientIp(req) });
        }
        // Turning private view on must cut off anonymous live streams that are already open.
        if (latest.privateView) streamHub.closeWhere(entry => !entry.sessionId, "private-view");
        return latest;
    });
    sendJson(res, 200, {
        requirePassword: true,
        privateView: result.privateView,
        backupMaxFiles: BACKUP_MAX_FILES,
        sessionTimeoutMinutes: result.sessionTimeoutMinutes,
        passwordManaged: true
    });
}

function endSession(sid) {
    sessions.delete(sid);
    streamHub.closeWhere(entry => entry.sessionId === sid, "session-ended");
}
function cleanExpiredSessions() {
    const now = Date.now();
    for (const [sid, session] of [...sessions.entries()]) if (session.expiresAt <= now) endSession(sid);
    cleanLoginState();
}

async function serveStatic(req, res, pathname) {
    if (!["GET", "HEAD"].includes(req.method)) {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
    }

    let requested = pathname === "/" ? "/index.html" : pathname;
    if (requested.includes("\0")) {
        sendJson(res, 400, { error: "Bad request" });
        return;
    }

    const filePath = path.normalize(path.join(PUBLIC_DIR, requested));
    const relative = path.relative(PUBLIC_DIR, filePath);

    if (relative.startsWith("..") || path.isAbsolute(relative)) {
        sendJson(res, 403, { error: "Forbidden" });
        return;
    }

    const ext = path.extname(filePath).toLowerCase();
    if (!MIME_TYPES.has(ext)) {
        sendJson(res, 404, { error: "Not found" });
        return;
    }

    let stat;
    try { stat = fs.statSync(filePath); } catch (_) { sendJson(res, 404, { error: "Not found" }); return; }
    if (!stat.isFile()) { sendJson(res, 404, { error: "Not found" }); return; }

    const etagBase = `${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}`;
    const compressible = [".html", ".js", ".css", ".json", ".svg"].includes(ext) && stat.size > 1024;
    const accept = String(req.headers["accept-encoding"] || "");
    const encoding = compressible ? (/\bbr\b/.test(accept) ? "br" : /\bgzip\b/.test(accept) ? "gzip" : "") : "";
    const headers = {
        "Content-Type": MIME_TYPES.get(ext),
        // Revalidate every time (cheap 304 thanks to ETag) so a new image version is never served stale.
        "Cache-Control": [".html", ".js", ".css"].includes(ext) ? "no-cache" : "public, max-age=300",
        "ETag": `"${etagBase}${encoding ? `-${encoding}` : ""}"`,
        "Vary": "Accept-Encoding"
    };
    if (req.headers["if-none-match"] === headers.ETag) {
        res.writeHead(304, headers);
        res.end();
        return;
    }
    if (!encoding) {
        res.writeHead(200, { ...headers, "Content-Length": stat.size });
        if (req.method === "HEAD") { res.end(); return; }
        fs.createReadStream(filePath).pipe(res);
        return;
    }
    // Compressed once per file version, asynchronously (the event loop keeps serving the monitor and API).
    const cacheKey = `${filePath}|${headers.ETag}`;
    let body = staticCache.get(cacheKey);
    if (!body) {
        let pending = staticCompressing.get(cacheKey);
        if (!pending) {
            pending = new Promise((resolve, reject) => {
                fs.readFile(filePath, (readError, raw) => {
                    if (readError) return reject(readError);
                    const done = (error, result) => error ? reject(error) : resolve(result);
                    if (encoding === "br") zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, done);
                    else zlib.gzip(raw, { level: 9 }, done);
                });
            }).finally(() => staticCompressing.delete(cacheKey));
            staticCompressing.set(cacheKey, pending);
        }
        try { body = await pending; } catch (_) { sendJson(res, 500, { error: "Internal server error" }); return; }
        if (staticCache.size >= 40) staticCache.delete(staticCache.keys().next().value);
        staticCache.set(cacheKey, body);
    }
    res.writeHead(200, { ...headers, "Content-Encoding": encoding, "Content-Length": body.length });
    res.end(req.method === "HEAD" ? undefined : body);
}

async function ensureStartupFiles() {
    fs.mkdirSync(SITE_DIR, { recursive: true });
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.mkdirSync(ICON_CACHE_DIR, { recursive: true });
    fs.mkdirSync(FAVICON_DIR, { recursive: true, mode: 0o700 });

    // Only a MISSING configuration is a new installation. An existing but damaged file is never replaced.
    if (!fs.existsSync(CONFIG_PATH)) {
        console.log("Initializing missing runtime configuration...");
        if (fs.existsSync(SAMPLE_DIR) && fs.statSync(SAMPLE_DIR).isDirectory()) {
            const src = path.join(SAMPLE_DIR, "config.json");
            if (fs.existsSync(src)) {
                fs.copyFileSync(src, CONFIG_PATH, fs.constants.COPYFILE_EXCL);
                fs.chmodSync(CONFIG_PATH, 0o644);
            }
        }
    }

    if (!fs.existsSync(STATUS_PATH)) {
        console.log("Initializing site directory with sample status file...");
        writeJsonAtomic(STATUS_PATH, {}, { mode: 0o644, fsync: false });
    }

    if (!fs.existsSync(SECURITY_PATH)) {
        const initialPassword = process.env.DASHBOARD_ADMIN_PASSWORD;
        if (!initialPassword || initialPassword.length < MIN_PASSWORD_LENGTH ||
            initialPassword === "change-me-now" ||
            initialPassword === "REPLACE_WITH_YOUR_OWN_LONG_RANDOM_PASSWORD") {
            throw new Error("Set a unique DASHBOARD_ADMIN_PASSWORD (at least 16 characters) before first start.");
        }
        const security = {
            password: await passwords.hashPassword(initialPassword),
            sessionTimeoutMinutes: DEFAULT_TIMEOUT_MINUTES,
            privateView: String(process.env.DASHBOARD_PRIVATE_VIEW || "false").toLowerCase() === "true",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        writeJson(SECURITY_PATH, security, 0o600);
    }
}

let securityCache = null;
function loadSecurityConfig() {
    let stat;
    try { stat = fs.statSync(SECURITY_PATH); }
    catch (_) { throw new Error(`Security configuration is missing (${SECURITY_PATH}). Delete nothing else and restart with DASHBOARD_ADMIN_PASSWORD set to re-create it.`); }
    const key = `${stat.mtimeMs}:${stat.size}`;
    if (!securityCache || securityCache.key !== key) {
        let security;
        try { security = JSON.parse(fs.readFileSync(SECURITY_PATH, "utf8")); }
        catch (_) { throw new Error(`Security configuration is not valid JSON (${SECURITY_PATH}). Restore it from a backup of ./data.`); }
        if (!security || !security.password || !security.password.hash || !security.password.salt) {
            throw new Error("Security configuration is invalid");
        }
        securityCache = { key, value: security };
    }
    // Return a copy: callers mutate the object before saving it.
    const security = JSON.parse(JSON.stringify(securityCache.value));
    security.sessionTimeoutMinutes = clampNumber(Number(security.sessionTimeoutMinutes || DEFAULT_TIMEOUT_MINUTES), 10, 480);
    security.privateView = Boolean(security.privateView);
    return security;
}
const isPrivateView = () => loadSecurityConfig().privateView;

function safeEqual(a, b) {
    const left = Buffer.from(String(a)); const right = Buffer.from(String(b));
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// ---------------------------------------------------------------------------------------------------------------
// Backups. "-manual" backups are never removed by the automatic retention (BACKUP_MAX_FILES).
const BACKUP_NAME = /^config-\d{8}-\d{6}-\d{3}(-manual)?\.json$/;
const fileHash = file => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// Automatic backups are skipped when the configuration is identical to the newest backup, so a series of
// no-op saves cannot push older, useful versions out of the retention window.
function createBackup(options = {}) {
    if (!fs.existsSync(CONFIG_PATH)) return { name: null, createdAt: null, size: 0 };
    if (options.automatic) {
        const newest = listBackups()[0];
        if (newest) {
            try {
                if (fileHash(path.join(BACKUP_DIR, newest.name)) === fileHash(CONFIG_PATH)) return { ...newest, unchanged: true };
            } catch (_) { /* fall through and create a backup */ }
        }
    }
    const suffix = options.manual ? "-manual" : "";
    let date = new Date();
    let name = `config-${formatDateForFile(date)}${suffix}.json`;
    while (fs.existsSync(path.join(BACKUP_DIR, name))) {
        date = new Date(date.getTime() + 1);
        name = `config-${formatDateForFile(date)}${suffix}.json`;
    }
    const target = path.join(BACKUP_DIR, name);
    writeFileAtomic(target, fs.readFileSync(CONFIG_PATH), { mode: 0o600, fsync: true });
    const stat = fs.statSync(target);
    if (!options.manual) {
        const automatic = listBackups().filter(backup => backup.type === "automatic");
        for (const expired of automatic.slice(BACKUP_MAX_FILES)) fs.unlinkSync(path.join(BACKUP_DIR, expired.name));
    }
    return { name, createdAt: stat.mtime.toISOString(), size: stat.size, type: options.manual ? "manual" : "automatic" };
}

function listBackups() {
    if (!fs.existsSync(BACKUP_DIR)) return [];
    return fs.readdirSync(BACKUP_DIR)
        .filter(name => BACKUP_NAME.test(name))
        .map(name => {
            const stat = fs.statSync(path.join(BACKUP_DIR, name));
            return { name, createdAt: stat.mtime.toISOString(), size: stat.size, type: name.endsWith("-manual.json") ? "manual" : "automatic" };
        })
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt) || (a.name < b.name ? 1 : -1));
}

function backupPath(name) {
    if (!BACKUP_NAME.test(name)) return null;
    const file = path.join(BACKUP_DIR, name);
    const relative = path.relative(BACKUP_DIR, file);
    if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
    return file;
}

function readJsonFile(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
        if (fallback !== null) return fallback;
        throw error;
    }
}

function requireAuth(req, res) {
    const session = getSession(req);
    if (!session) {
        sendJson(res, 401, { error: "Authentication required" });
        return null;
    }
    return session;
}

function requireCsrf(req, res, session) {
    const token = req.headers["x-csrf-token"];
    if (!token || !safeEqual(String(token), session.csrfToken)) {
        sendJson(res, 403, { error: "Invalid CSRF token" });
        return false;
    }
    return true;
}

function getSession(req) {
    const sid = getCookie(req, SESSION_COOKIE);
    if (!sid) return null;
    const session = sessions.get(sid);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
        endSession(sid);
        return null;
    }
    session.sid = sid;
    return session;
}

// Secure cookie policy. "auto": only when this request really is HTTPS (direct TLS, or a TRUSTED proxy that says so).
function requestIsSecure(req) {
    if (COOKIE_SECURE_MODE === "true") return true;
    if (COOKIE_SECURE_MODE === "false") return false;
    if (req.socket.encrypted) return true;
    if (TRUST_PROXY_HOPS && isTrustedProxy(req.socket.remoteAddress || "")) {
        const forwarded = String(req.headers["x-forwarded-proto"] || "").split(",").map(part => part.trim().toLowerCase()).filter(Boolean);
        return forwarded.length > 0 && forwarded[forwarded.length - 1] === "https";
    }
    return false;
}

function setSessionCookie(req, res, sid, minutes) {
    const parts = [`${SESSION_COOKIE}=${sid}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${Math.floor(minutes * 60)}`];
    if (requestIsSecure(req)) parts.push("Secure");
    res.setHeader("Set-Cookie", parts.join("; "));
}

function clearSessionCookie(req, res) {
    res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${requestIsSecure(req) ? "; Secure" : ""}`);
}

function getCookie(req, name) {
    const header = req.headers.cookie || "";
    const cookies = header.split(";").map((entry) => entry.trim());
    for (const cookie of cookies) {
        const index = cookie.indexOf("=");
        if (index === -1) continue;
        const key = cookie.slice(0, index);
        const value = cookie.slice(index + 1);
        if (key === name) return value;
    }
    return "";
}

function ipToBytes(ip) {
    if (ip.startsWith("::ffff:") && net.isIP(ip.slice(7)) === 4) ip = ip.slice(7);
    // Node's URL parser normalizes IPv6, including compressed addresses.
    if (net.isIP(ip) === 4) return Buffer.from(ip.split(".").map(Number));
    if (net.isIP(ip) !== 6) return null;
    const normalized = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
    const [left, right] = normalized.split("::");
    const expand = part => part ? part.split(":").map(x => parseInt(x, 16)) : [];
    const l = expand(left), r = expand(right);
    const words = right === undefined ? l : [...l, ...Array(8 - l.length - r.length).fill(0), ...r];
    if (words.length !== 8 || words.some(n => !Number.isInteger(n) || n < 0 || n > 65535)) return null;
    const out = Buffer.alloc(16);
    words.forEach((n, i) => out.writeUInt16BE(n, i * 2));
    return out;
}
function isTrustedProxy(ip) {
    const addr = ipToBytes(ip);
    if (!addr) return false;
    return TRUSTED_PROXY_CIDRS.some(entry => {
        const [base, prefixText, ...extra] = entry.split("/");
        if (extra.length) return false;
        const network = ipToBytes(base);
        if (!network || network.length !== addr.length) return false;
        const prefix = prefixText === undefined ? addr.length * 8 : Number(prefixText);
        if (!Number.isInteger(prefix) || prefix < 0 || prefix > addr.length * 8) return false;
        const full = Math.floor(prefix / 8), remaining = prefix % 8;
        for (let i = 0; i < full; i++) if (addr[i] !== network[i]) return false;
        return !remaining || (addr[full] & (255 << (8 - remaining))) === (network[full] & (255 << (8 - remaining)));
    });
}
function getClientIp(req) {
    const direct = req.socket.remoteAddress || "unknown";
    if (!TRUST_PROXY_HOPS || !isTrustedProxy(direct)) return direct;
    const chain = String(req.headers["x-forwarded-for"] || "").split(",").map(part => part.trim()).filter(Boolean);
    // Walk right-to-left, only through trusted proxy peers. A client-controlled
    // earlier header cannot override the first untrusted address.
    let current = direct;
    let hops = 0;
    for (let i = chain.length - 1; i >= 0 && hops < TRUST_PROXY_HOPS; i--) {
        if (!isTrustedProxy(current) || !net.isIP(chain[i])) break;
        current = chain[i];
        hops++;
    }
    return current;
}

// Site favicon files are content-addressed, never executable and never
// fetched from the public image GET endpoint. Retrieval is strictly read-only.
async function serveCachedFavicon(req, res, pathname) {
    if (!["GET", "HEAD"].includes(req.method)) return sendJson(res, 405, { error: "Method not allowed" });
    if (isPrivateView() && !getSession(req)) return sendJson(res, 401, { error: "Authentication required" });
    const match = /^\/favicons\/([a-f0-9]{64}\.(?:png|ico|webp))$/.exec(pathname);
    if (!match) return sendJson(res, 404, { error: "Icon not found" });
    const filepath = path.join(FAVICON_DIR, match[1]);
    let stat;
    try { stat = fs.lstatSync(filepath); }
    catch (_) { return sendJson(res, 404, { error: "Icon not found" }); }
    if (!stat.isFile() || stat.size > 128 * 1024) return sendJson(res, 404, { error: "Icon not found" });
    const ext = path.extname(filepath);
    res.writeHead(200, {
        "Content-Type": MIME_TYPES.get(ext),
        "Content-Length": stat.size,
        "Cache-Control": iconCacheControl(604800, true),
        "Content-Security-Policy": "default-src 'none'; sandbox"
    });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(filepath).pipe(res);
}

function cachedFavicon(origin) {
    const index = readJsonFile(FAVICON_INDEX, { origins: {} });
    const entry = index?.origins?.[origin];
    if (!entry || !FAVICON_PATTERN.test(entry.icon || "")) return null;
    const match = entry.icon.match(FAVICON_PATTERN);
    const filename = `${match[1]}.${match[2]}`;
    try {
        const stat = fs.lstatSync(path.join(FAVICON_DIR, filename));
        if (stat.isFile() && stat.size <= 128 * 1024) return entry.icon;
    } catch (_) { /* stale index */ }
    return null;
}

function cacheFavicon(origin, result) {
    const hash = crypto.createHash("sha256").update(result.bytes).digest("hex");
    const filename = `${hash}.${result.format}`;
    const icon = `fav:${filename}`;
    const filepath = path.join(FAVICON_DIR, filename);
    if (!fs.existsSync(filepath)) writeFileAtomic(filepath, result.bytes, { mode: 0o600, fsync: false });
    const index = readJsonFile(FAVICON_INDEX, { origins: {} });
    if (!index || typeof index !== "object" || !index.origins || typeof index.origins !== "object") {
        throw new Error("Invalid favicon cache index");
    }
    index.origins[origin] = { icon, fetchedAt: Date.now() };
    // Limit metadata size; keep the most recently accessed sites.
    const entries = Object.entries(index.origins).sort((a, b) => (b[1]?.fetchedAt || 0) - (a[1]?.fetchedAt || 0));
    index.origins = Object.fromEntries(entries.slice(0, 500));
    writeJson(FAVICON_INDEX, index, 0o600);
    pruneFaviconCache();
    return icon;
}

// Icons of a private dashboard must not be stored by shared caches or kept in the browser after sign-out.
function iconCacheControl(maxAge, immutable) {
    if (isPrivateView()) return "private, no-store";
    return `public, max-age=${maxAge}${immutable ? ", immutable" : ""}`;
}

async function serveDashboardIcon(req, res, pathname) {
    if (!["GET", "HEAD"].includes(req.method)) return sendJson(res, 405, { error: "Method not allowed" });
    // Authorization comes first: in private view an anonymous request never reaches the cache or the upstream.
    if (isPrivateView() && !getSession(req)) return sendJson(res, 401, { error: "Authentication required" });
    const match = /^\/icons\/([a-z0-9]+(?:-[a-z0-9]+)*)\.(svg|png|webp)$/.exec(pathname);
    if (!match || !ICON_SLUG_PATTERN.test(match[1]) || !ICON_FORMATS.has(match[2])) return sendJson(res, 404, { error: "Icon not found" });
    const [, slug, format] = match;
    let bytes;
    try { ({ bytes } = await iconService.get(slug, format)); }
    catch (error) {
        if (error instanceof IconError) return sendJson(res, error.status, { error: error.status === 404 ? "Icon not available" : "Icon unavailable" }, error.retryAfter ? { "Retry-After": String(error.retryAfter) } : {});
        throw error;
    }
    res.setHeader("Content-Type", MIME_TYPES.get(`.${format}`));
    res.setHeader("Cache-Control", iconCacheControl(86400, false));
    // SVG is image-only, and must never run scripts even when navigated to directly.
    if (format === "svg") res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.writeHead(200, { "Content-Length": bytes.length });
    res.end(req.method === "HEAD" ? undefined : bytes);
}

function openStream(req, res, session) {
    const key = session ? `s:${session.sid}` : `ip:${loginKey(getClientIp(req))}`;
    const opened = streamHub.open(req, res, { key, sessionId: session ? session.sid : null });
    if (!opened.ok) sendJson(res, opened.status, { error: opened.reason }, opened.status === 429 || opened.status === 503 ? { "Retry-After": "10" } : {});
}

// Prometheus text exposition. Disabled unless METRICS_TOKEN is set; always requires the bearer token.
function handleMetrics(req, res) {
    if (!METRICS_TOKEN) { sendJson(res, 404, { error: "Not found" }); return; }
    const auth = String(req.headers.authorization || "");
    if (!auth.startsWith("Bearer ") || !safeEqual(auth.slice(7), METRICS_TOKEN)) {
        res.setHeader("WWW-Authenticate", "Bearer");
        sendJson(res, 401, { error: "Unauthorized" });
        return;
    }
    const health = getHealth();
    const body = renderMetrics({
        version: APP_VERSION,
        config: configStore.view().config,
        status: readJsonFile(STATUS_PATH, {}),
        history: historySummary(MONITOR_ENABLED ? monitor.getHistory() : readJsonFile(HISTORY_PATH, { services: {} })),
        health: { healthy: health.healthy, notifications: health.notifications }
    });
    res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : body);
}

function pruneFaviconCache() {
    const config = configStore.view().config;
    const referenced = new Set();
    for (const section of config.sections || []) {
        for (const host of section.items || []) {
            const match = String(host.icon || "").match(FAVICON_PATTERN);
            if (match) referenced.add(`${match[1]}.${match[2]}`);
        }
    }
    const index = readJsonFile(FAVICON_INDEX, { origins: {} });
    for (const entry of Object.values(index.origins || {})) {
        const match = String(entry?.icon || "").match(FAVICON_PATTERN);
        if (match) referenced.add(`${match[1]}.${match[2]}`);
    }
    const files = fs.readdirSync(FAVICON_DIR).filter(name => FAVICON_FILE_PATTERN.test(name));
    if (files.length <= FAVICON_MAX_FILES) return;
    const unused = files.filter(name => !referenced.has(name))
        .map(name => ({ name, time: fs.statSync(path.join(FAVICON_DIR, name)).mtimeMs }))
        .sort((a, b) => a.time - b.time);
    for (const file of unused.slice(0, Math.max(0, files.length - FAVICON_MAX_FILES))) {
        fs.unlinkSync(path.join(FAVICON_DIR, file.name));
    }
}

async function handleFaviconFetch(req, res, session) {
    const now = Date.now();
    const times = (session.faviconFetchTimes || []).filter(time => now - time < 10 * 60 * 1000);
    if (times.length >= 20) return sendJson(res, 429, { error: "Favicon request limit reached. Try again later." });
    times.push(now);
    session.faviconFetchTimes = times;
    const body = await readJsonBody(req);
    const website = publicWebUrl(body.url);
    if (body.refresh !== undefined && typeof body.refresh !== "boolean") throw new FaviconError(400, "Invalid refresh option.");
    const origin = website.origin;
    if (!body.refresh) {
        const existing = cachedFavicon(origin);
        if (existing) return sendJson(res, 200, { icon: existing, cached: true });
    }
    if (activeFaviconFetches >= 3 && !faviconInFlight.has(origin)) {
        return sendJson(res, 429, { error: "Too many favicon downloads running. Try again." });
    }
    let request = faviconInFlight.get(origin);
    if (!request) {
        activeFaviconFetches += 1;
        request = discoverFavicon(origin).then(result => cacheFavicon(origin, result))
            .finally(() => { activeFaviconFetches -= 1; faviconInFlight.delete(origin); });
        faviconInFlight.set(origin, request);
    }
    try {
        const icon = await request;
        sendJson(res, 200, { icon, cached: false });
    } catch (error) {
        if (error instanceof FaviconError) return sendJson(res, error.status, { error: error.message });
        console.warn("Favicon lookup failed:", error.message);
        sendJson(res, 502, { error: "Unable to download this website icon." });
    }
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

// Optional read-only status page (PUBLIC_STATUS_PAGE=true). Shows names and states only: no URLs, hosts or
// descriptions. Unavailable while "private view" is enabled.
function servePublicStatus(req, res) {
    if (loadSecurityConfig().privateView) { sendJson(res, 404, { error: "Not found" }); return; }
    const config = configStore.view().config;
    const status = readJsonFile(STATUS_PATH, {});
    const labels = { online: "Operational", warning: "Degraded", offline: "Outage", maintenance: "Maintenance", unknown: "Unknown" };
    let worst = "online";
    const rank = { online: 0, maintenance: 1, unknown: 2, warning: 3, offline: 4 };
    const sections = (config.sections || []).map(section => {
        const rows = (section.items || []).map(item => {
            const state = status._details?.[item.id]?.state || "unknown";
            if ((rank[state] ?? 2) > rank[worst]) worst = state;
            return `<li class="s-${escapeHtml(state)}"><span>${escapeHtml(item.name)}</span><b>${escapeHtml(labels[state] || "Unknown")}</b></li>`;
        }).join("");
        return `<section><h2>${escapeHtml(section.title)}</h2><ul>${rows}</ul></section>`;
    }).join("");
    const events = readJsonFile(EVENTS_PATH, []).slice(-10).reverse()
        .map(e => `<li>${escapeHtml(e.time)} — ${escapeHtml(e.name)} ${e.to === "offline" ? "went down" : "recovered"}</li>`).join("");
    const banner = worst === "online" ? "All systems operational" : worst === "offline" ? "Some systems are down" : "Some systems need attention";
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60"><title>Status</title>
<style>body{font-family:system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;background:#0f172a;color:#e2e8f0}h1{font-size:1.5rem}h2{font-size:1.05rem;margin:1.5rem 0 .5rem;color:#94a3b8}ul{list-style:none;padding:0;margin:0}li{display:flex;justify-content:space-between;padding:.5rem .75rem;border-bottom:1px solid #1e293b}.banner{padding:1rem;border-radius:.5rem;background:#1e293b;border-left:6px solid #22c55e}.b-warning,.b-maintenance,.b-unknown{border-color:#f59e0b}.b-offline{border-color:#ef4444}.s-online b{color:#22c55e}.s-warning b,.s-maintenance b,.s-unknown b{color:#f59e0b}.s-offline b{color:#ef4444}small{color:#94a3b8}@media(prefers-color-scheme:light){body{background:#f8fafc;color:#0f172a}.banner{background:#e2e8f0}li{border-color:#e2e8f0}}</style></head><body>
<h1>Service status</h1><div class="banner b-${escapeHtml(worst)}">${escapeHtml(banner)}</div>${sections}${events ? `<h2>Recent changes</h2><ul>${events}</ul>` : ""}
<p><small>Last checked: ${escapeHtml(status._meta?.checkedAt || "never")}</small></p></body></html>`;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
    res.end(req.method === "HEAD" ? undefined : html);
}


function setSecurityHeaders(req, res) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), interest-cohort=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (requestIsSecure(req)) res.setHeader("Strict-Transport-Security", "max-age=31536000");
    res.setHeader("Content-Security-Policy", [
        "default-src 'self'",
        "img-src 'self' data:",
        "style-src 'self' 'unsafe-inline'",
        "script-src 'self'",
        "worker-src 'self'",
        "manifest-src 'self'",
        "connect-src 'self'",
        "form-action 'self' https://www.google.com",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'"
    ].join("; "));
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
    if (payload instanceof Error) payload = { error: payload.message };
    res.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...extraHeaders
    });
    res.end(JSON.stringify(payload));
}

function randomToken(bytes) {
    return crypto.randomBytes(bytes).toString("base64url");
}

function formatDateForFile(date) {
    const pad = (number, length = 2) => String(number).padStart(length, "0");
    return [
        date.getFullYear(),
        pad(date.getMonth() + 1),
        pad(date.getDate()),
        "-",
        pad(date.getHours()),
        pad(date.getMinutes()),
        pad(date.getSeconds()),
        "-",
        pad(date.getMilliseconds(), 3)
    ].join("");
}

// ---------------------------------------------------------------------------------------------------------------
// Startup / shutdown
let monitorHandle = null;
let shuttingDown = false;
function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logEvent("shutdown", { signal });
    try { monitorHandle?.stop(); } catch (_) { /* best effort */ }
    streamHub.closeAll("shutdown");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
}

async function start() {
    await ensureStartupFiles();
    setInterval(cleanExpiredSessions, 60 * 1000).unref();
    monitorHandle = MONITOR_ENABLED ? monitor.startMonitor(STATUS_INTERVAL_SECONDS) : null;
    monitor.bus.on("update", payload => streamHub.send(`event: status\ndata: ${JSON.stringify({ checkedAt: payload.checkedAt })}\n\n`));
    setInterval(() => streamHub.send(": keep-alive\n\n"), 25000).unref();
    server.listen(PORT, () => {
        console.log(`Dashboard server ${APP_VERSION} listening on port ${PORT}`);
        if (TRUST_PROXY_HOPS) console.log(`Proxy IP handling: ${TRUST_PROXY_HOPS} hop(s), ${TRUSTED_PROXY_CIDRS.length} trusted CIDR(s)`);
        console.log(`Site directory: ${SITE_DIR}`);
        console.log(`Config path: ${CONFIG_PATH}`);
        console.log(`Backup directory: ${BACKUP_DIR}`);
        console.log(`Cookie Secure mode: ${COOKIE_SECURE_MODE}`);
    });
}
start().catch(error => { console.error(error.message); process.exit(1); });
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
