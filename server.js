"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { historySummary } = require("./status-checker");
const { publicWebUrl, discoverFavicon, FaviconError } = require("./favicon-fetcher");

const PORT = Number(process.env.PORT || 3000);
const SITE_DIR = process.env.SITE_DIR || "/site";
const DATA_DIR = process.env.DATA_DIR || "/data";
const SAMPLE_DIR = path.join(__dirname, "defaults");
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(__dirname, "public");
const CONFIG_PATH = process.env.CONFIG_PATH || path.join(SITE_DIR, "config.json");
const STATUS_PATH = process.env.STATUS_PATH || path.join(SITE_DIR, "status.json");
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, "backups");
const SECURITY_PATH = process.env.SECURITY_PATH || path.join(DATA_DIR, "security.json");
const HISTORY_PATH = process.env.HISTORY_PATH || path.join(DATA_DIR, "status-history.json");
const ICON_CACHE_DIR = path.join(DATA_DIR, "icon-cache");
const ICON_INDEX_FILE = path.join(ICON_CACHE_DIR, "catalog.json");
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
const DASHBOARD_ICON_ORIGIN = "https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons@main";
const ICON_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ICON_FORMATS = new Set(["svg", "png", "webp"]);
let iconCatalogInFlight = null;
const COOKIE_SECURE = String(process.env.COOKIE_SECURE || "false").toLowerCase() === "true";
const DEFAULT_TIMEOUT_MINUTES = clampNumber(Number(process.env.SESSION_TIMEOUT_MINUTES || 30), 10, 480);
const MAX_JSON_BYTES = 1024 * 1024;
const SESSION_COOKIE = "dashboard_session";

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
const loginAttempts = new Map();

ensureStartupFiles();
setInterval(cleanExpiredSessions, 60 * 1000).unref();

const server = http.createServer(async (req, res) => {
    try {
        setSecurityHeaders(res);

        const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
        const pathname = decodeURIComponent(parsedUrl.pathname);

        if (pathname.startsWith("/favicons/")) {
            await serveCachedFavicon(req, res, pathname);
            return;
        }
        if (pathname.startsWith("/icons/")) {
            await serveDashboardIcon(req, res, pathname);
            return;
        }
        if (pathname.startsWith("/api/")) {
            await handleApi(req, res, pathname);
            return;
        }

        await serveStatic(req, res, pathname);
    } catch (error) {
        const status = Number(error.status || 500);
        if (status >= 500) {
            console.error(error);
        }
        sendJson(res, status, { error: status >= 500 ? "Internal server error" : error.message });
    }
});

server.listen(PORT, () => {
    console.log(`Dashboard server listening on port ${PORT}`);
    console.log(`Site directory: ${SITE_DIR}`);
    console.log(`Config path: ${CONFIG_PATH}`);
    console.log(`Backup directory: ${BACKUP_DIR}`);
});

async function handleApi(req, res, pathname) {
    if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, { healthy: true });
        return;
    }
    if (req.method === "GET" && ["/api/config", "/api/status", "/api/history"].includes(pathname)) {
        if (loadSecurityConfig().privateView && !getSession(req)) {
            sendJson(res, 401, { error: "Private dashboard: sign in to view services." });
            return;
        }
        if (pathname === "/api/config") sendJson(res, 200, { config: readJsonFile(CONFIG_PATH, { sections: [] }) });
        if (pathname === "/api/status") sendJson(res, 200, { status: readJsonFile(STATUS_PATH, {}) });
        if (pathname === "/api/history") sendJson(res, 200, { history: historySummary(readJsonFile(HISTORY_PATH, { services: {} })) });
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
        if (sid) sessions.delete(sid);
        clearSessionCookie(res);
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
        const catalog = await getIconCatalog();
        sendJson(res, 200, catalog);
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
        await handleSecurityUpdate(req, res);
        return;
    }

    if (req.method === "GET" && pathname === "/api/backups") {
        sendJson(res, 200, { backups: listBackups(), retentionLimit: BACKUP_MAX_FILES });
        return;
    }

    if (req.method === "POST" && pathname === "/api/backup") {
        if (!requireCsrf(req, res, session)) return;
        const backup = createBackup();
        sendJson(res, 200, { success: true, ...backup });
        return;
    }

    if (req.method === "POST" && pathname === "/api/save-config") {
        if (!requireCsrf(req, res, session)) return;
        const body = await readJsonBody(req);
        const sanitized = sanitizeConfig(body);
        createBackup();
        writeJsonAtomic(CONFIG_PATH, sanitized, 0o644);
        sendJson(res, 200, { success: true, config: sanitized });
        return;
    }

    if (req.method === "POST" && pathname === "/api/restore") {
        if (!requireCsrf(req, res, session)) return;
        const body = await readJsonBody(req);
        const name = String(body.name || "");
        const file = backupPath(name);
        if (!file || !fs.existsSync(file)) {
            sendJson(res, 404, { error: "Backup not found" });
            return;
        }
        const config = sanitizeConfig(readJsonFile(file, null));
        createBackup();
        writeJsonAtomic(CONFIG_PATH, config, 0o644);
        sendJson(res, 200, { success: true, config });
        return;
    }

    const previewMatch = pathname.match(/^\/api\/backup\/([^/]+)\/preview$/);
    if (req.method === "GET" && previewMatch) {
        const backup = backupPath(previewMatch[1]);
        if (!backup || !fs.existsSync(backup)) { sendJson(res, 404, { error: "Backup not found" }); return; }
        const saved = sanitizeConfig(readJsonFile(backup, null));
        const current = sanitizeConfig(readJsonFile(CONFIG_PATH, { sections: [] }));
        const summarize = config => ({ sections: config.sections.length, services: config.sections.reduce((sum, sec) => sum + sec.items.length, 0) });
        sendJson(res, 200, { backup: summarize(saved), current: summarize(current), valid: true });
        return;
    }

    const backupMatch = pathname.match(/^\/api\/backup\/([^/]+)$/);
    if (backupMatch) {
        const name = decodeURIComponent(backupMatch[1]);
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
            if (!requireCsrf(req, res, session)) return;
            fs.unlinkSync(file);
            sendJson(res, 200, { success: true });
            return;
        }
    }

    sendJson(res, 404, { error: "Not found" });
}

async function handleLogin(req, res) {
    const ip = getClientIp(req);
    if (!allowLoginAttempt(ip)) {
        sendJson(res, 429, { error: "Too many login attempts. Try again later." });
        return;
    }

    const body = await readJsonBody(req);
    const password = String(body.password || "");
    const security = loadSecurityConfig();

    if (!verifyPassword(password, security.password)) {
        registerFailedLogin(ip);
        sendJson(res, 401, { error: "Invalid password" });
        return;
    }

    clearLoginAttempts(ip);
    const sessionTimeoutMinutes = security.sessionTimeoutMinutes || DEFAULT_TIMEOUT_MINUTES;
    const sid = randomToken(32);
    const csrfToken = randomToken(32);
    const expiresAt = Date.now() + sessionTimeoutMinutes * 60 * 1000;
    sessions.set(sid, { csrfToken, expiresAt });
    setSessionCookie(res, sid, sessionTimeoutMinutes);
    sendJson(res, 200, {
        success: true,
        authenticated: true,
        csrfToken,
        expiresAt: new Date(expiresAt).toISOString()
    });
}

async function handleSecurityUpdate(req, res) {
    const body = await readJsonBody(req);
    const security = loadSecurityConfig();
    const currentPassword = String(body.currentPassword || "");
    const newPassword = String(body.newPassword || "");
    const timeout = clampNumber(Number(body.sessionTimeoutMinutes || security.sessionTimeoutMinutes || DEFAULT_TIMEOUT_MINUTES), 10, 480);
    if (body.privateView !== undefined && typeof body.privateView !== "boolean") {
        sendJson(res, 400, { error: "privateView must be a boolean" });
        return;
    }

    if (newPassword) {
        if (newPassword.length < 10 || newPassword.length > 200) {
            sendJson(res, 400, { error: "New password must be between 10 and 200 characters." });
            return;
        }
        if (!verifyPassword(currentPassword, security.password)) {
            sendJson(res, 401, { error: "Current password is incorrect." });
            return;
        }
        security.password = hashPassword(newPassword);
    }

    security.privateView = body.privateView === undefined ? Boolean(security.privateView) : body.privateView;
    security.sessionTimeoutMinutes = timeout;
    security.updatedAt = new Date().toISOString();
    writeJsonAtomic(SECURITY_PATH, security, 0o600);
    sendJson(res, 200, {
        requirePassword: true,
        privateView: security.privateView,
        backupMaxFiles: BACKUP_MAX_FILES,
        sessionTimeoutMinutes: timeout,
        passwordManaged: true
    });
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

    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        sendJson(res, 404, { error: "Not found" });
        return;
    }

    res.writeHead(200, {
        "Content-Type": MIME_TYPES.get(ext),
        "Cache-Control": [".html", ".js", ".css"].includes(ext) ? "no-store" : "public, max-age=300"
    });

    if (req.method === "HEAD") {
        res.end();
        return;
    }

    fs.createReadStream(filePath).pipe(res);
}

function ensureStartupFiles() {
    fs.mkdirSync(SITE_DIR, { recursive: true });
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.mkdirSync(ICON_CACHE_DIR, { recursive: true });
    fs.mkdirSync(FAVICON_DIR, { recursive: true, mode: 0o700 });

    if (!fs.existsSync(CONFIG_PATH)) {
        console.log("Initializing missing runtime configuration...");
        // Initialize only runtime configuration; web assets are served from PUBLIC_DIR.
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
        writeJsonAtomic(STATUS_PATH, {}, 0o644);
    }

    if (!fs.existsSync(SECURITY_PATH)) {
        const initialPassword = process.env.DASHBOARD_ADMIN_PASSWORD;
        if (!initialPassword || initialPassword.length < 16 ||
            initialPassword === "change-me-now" ||
            initialPassword === "REPLACE_WITH_YOUR_OWN_LONG_RANDOM_PASSWORD") {
            throw new Error("Set a unique DASHBOARD_ADMIN_PASSWORD (at least 16 characters) before first start.");
        }
        const security = {
            password: hashPassword(initialPassword),
            sessionTimeoutMinutes: DEFAULT_TIMEOUT_MINUTES,
            privateView: String(process.env.DASHBOARD_PRIVATE_VIEW || "false").toLowerCase() === "true",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        writeJsonAtomic(SECURITY_PATH, security, 0o600);
    }
}

function loadSecurityConfig() {
    const security = readJsonFile(SECURITY_PATH, null);
    if (!security || !security.password || !security.password.hash || !security.password.salt) {
        throw new Error("Security configuration is invalid");
    }
    security.sessionTimeoutMinutes = clampNumber(Number(security.sessionTimeoutMinutes || DEFAULT_TIMEOUT_MINUTES), 10, 480);
    security.privateView = Boolean(security.privateView);
    return security;
}

function sanitizeConfig(config) {
    if (!config || typeof config !== "object" || Array.isArray(config)) {
        throw httpError(400, "Configuration must be an object.");
    }

    const sections = Array.isArray(config.sections) ? config.sections : [];
    if (sections.length > 100) {
        throw httpError(400, "Too many sections. Maximum is 100.");
    }

    const usedSectionIds = new Set();
    const usedHostIds = new Set();

    const sanitizedSections = sections.map((section, sectionIndex) => {
        if (!section || typeof section !== "object" || Array.isArray(section)) {
            throw httpError(400, `Section ${sectionIndex + 1} is invalid.`);
        }

        const title = cleanString(section.title, 1, 80, `Section ${sectionIndex + 1} title`);
        let id = cleanOptionalId(section.id) || slugify(title) || `section-${sectionIndex + 1}`;
        id = uniqueId(id, usedSectionIds);
        usedSectionIds.add(id);

        const icon = cleanIcon(section.icon, "▦");
        const color = ["blue", "green", "purple", "pink", "orange", "red", "slate", "cyan"].includes(section.color) ? section.color : "blue";
        const widthPercent = cleanSectionWidth(section.widthPercent);
        const items = Array.isArray(section.items) ? section.items : [];

        if (items.length > 200) {
            throw httpError(400, `Section ${title} has too many hosts. Maximum is 200.`);
        }

        const sanitizedItems = items.map((item, itemIndex) => {
            if (!item || typeof item !== "object" || Array.isArray(item)) {
                throw httpError(400, `Host ${itemIndex + 1} in ${title} is invalid.`);
            }

            const hostId = cleanString(item.id, 1, 64, `Host ID in ${title}`);
            if (!/^[a-zA-Z0-9_-]{1,64}$/.test(hostId)) {
                throw httpError(400, `Invalid host ID: ${hostId}`);
            }
            if (usedHostIds.has(hostId)) {
                throw httpError(400, `Duplicate host ID: ${hostId}`);
            }
            usedHostIds.add(hostId);

            const name = cleanString(item.name, 1, 100, `Host name for ${hostId}`);
            const description = cleanString(item.description || "", 0, 180, `Host description for ${hostId}`);
            const url = cleanString(item.url, 1, 300, `URL / IP for ${hostId}`);
            if (!isValidTarget(url)) {
                throw httpError(400, `Invalid URL / IP for ${hostId}.`);
            }

            return {
                id: hostId,
                name,
                description,
                url,
                icon: cleanIcon(item.icon, "🌍"),
                invertStatus: Boolean(item.invertStatus),
                maintenance: Boolean(item.maintenance),
                checkType: ["auto", "http", "tcp", "icmp"].includes(item.checkType) ? item.checkType : "auto",
                checkPort: cleanInteger(item.checkPort, 0, 65535, "checkPort"),
                checkPath: cleanCheckPath(item.checkPath),
                expectedStatus: cleanInteger(item.expectedStatus, 0, 599, "expectedStatus"),
                warnResponseMs: cleanInteger(item.warnResponseMs, 0, 60000, "warnResponseMs"),
                tlsWarnDays: cleanInteger(item.tlsWarnDays ?? 30, 0, 365, "tlsWarnDays")
            };
        });

        return { id, title, icon, color, widthPercent, items: sanitizedItems };
    });

    return { sections: sanitizedSections };
}

// A finite numeric percentage prevents untrusted configuration from becoming CSS.
// Missing widths from V4/V4.1 automatically remain full-width.
function cleanSectionWidth(value) {
    if (value === undefined || value === null) return 100;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 5 || value > 100) {
        throw httpError(400, "Invalid section widthPercent (must be 5–100).");
    }
    return Math.round(value * 100) / 100;
}

function cleanInteger(value, min, max, field) {
    if (value === undefined || value === null || value === "") return min;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw httpError(400, `Invalid ${field}`);
    return parsed;
}

function cleanCheckPath(value) {
    if (!value) return "";
    const text = String(value).trim();
    if (!text.startsWith("/") || text.length > 200 || /[\u0000-\u001f<>"']/u.test(text)) throw httpError(400, "Invalid HTTP check path");
    return text;
}

function cleanString(value, min, max, field) {
    const text = String(value ?? "").trim();
    if (text.length < min) {
        throw httpError(400, `${field} is required.`);
    }
    if (text.length > max) {
        throw httpError(400, `${field} is too long.`);
    }
    if (/[\u0000-\u001f\u007f]/.test(text)) {
        throw httpError(400, `${field} contains invalid characters.`);
    }
    return text;
}

function cleanOptionalId(value) {
    const text = String(value || "").trim();
    if (!text) return "";
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(text)) return "";
    return text;
}

function cleanIcon(value, fallback) {
    const text = String(value || fallback).trim();
    if (!text || /[\u0000-\u001f\u007f]/.test(text)) return fallback;
    // Dashboard Icons slugs are often longer than 16 characters.
    if (/^di:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text) && text.length <= 96) return text;
    if (FAVICON_PATTERN.test(text)) return text;
    if (text.length > 16) return fallback;
    return text;
}

function isValidTarget(target) {
    const value = String(target || "").trim();
    if (!value || value.length > 300 || /[\u0000-\u001f<>"']/.test(value)) return false;
    if (/^https?:\/\//i.test(value)) {
        try {
            const parsed = new URL(value);
            return parsed.protocol === "http:" || parsed.protocol === "https:";
        } catch (_) {
            return false;
        }
    }
    return /^[a-zA-Z0-9_.-]+$/.test(value);
}

function createBackup() {
    if (!fs.existsSync(CONFIG_PATH)) {
        return { name: null, createdAt: null, size: 0 };
    }
    let date = new Date();
    let name = `config-${formatDateForFile(date)}.json`;
    while (fs.existsSync(path.join(BACKUP_DIR, name))) {
        date = new Date(date.getTime() + 1);
        name = `config-${formatDateForFile(date)}.json`;
    }
    const target = path.join(BACKUP_DIR, name);
    fs.copyFileSync(CONFIG_PATH, target);
    const stat = fs.statSync(target);
    const backups = listBackups();
    for (const expired of backups.slice(BACKUP_MAX_FILES)) {
        fs.unlinkSync(path.join(BACKUP_DIR, expired.name));
    }
    return { name, createdAt: stat.mtime.toISOString(), size: stat.size };
}

function listBackups() {
    if (!fs.existsSync(BACKUP_DIR)) return [];
    return fs.readdirSync(BACKUP_DIR)
        .filter((name) => /^config-\d{8}-\d{6}-\d{3}\.json$/.test(name))
        .map((name) => {
            const file = path.join(BACKUP_DIR, name);
            const stat = fs.statSync(file);
            return { name, createdAt: stat.mtime.toISOString(), size: stat.size };
        })
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function backupPath(name) {
    if (!/^config-\d{8}-\d{6}-\d{3}\.json$/.test(name)) return null;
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

function writeJsonAtomic(file, data, mode) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode });
    fs.renameSync(tmp, file);
    fs.chmodSync(file, mode);
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let body = "";
        req.on("data", (chunk) => {
            body += chunk;
            if (Buffer.byteLength(body) > MAX_JSON_BYTES) {
                req.destroy();
                reject(httpError(413, "Request body is too large."));
            }
        });
        req.on("end", () => {
            try {
                resolve(body ? JSON.parse(body) : {});
            } catch (_) {
                reject(httpError(400, "Invalid JSON."));
            }
        });
        req.on("error", reject);
    });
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
    if (!token || token !== session.csrfToken) {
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
        sessions.delete(sid);
        return null;
    }
    return session;
}

function setSessionCookie(res, sid, minutes) {
    const parts = [
        `${SESSION_COOKIE}=${sid}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Strict",
        `Max-Age=${Math.floor(minutes * 60)}`
    ];
    if (COOKIE_SECURE) parts.push("Secure");
    res.setHeader("Set-Cookie", parts.join("; "));
}

function clearSessionCookie(res) {
    res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${COOKIE_SECURE ? "; Secure" : ""}`);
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

function hashPassword(password) {
    const salt = randomToken(16);
    const hash = crypto.scryptSync(password, salt, 64).toString("base64");
    return { algorithm: "scrypt", salt, hash };
}

function verifyPassword(password, stored) {
    try {
        const candidate = crypto.scryptSync(String(password), stored.salt, 64);
        const expected = Buffer.from(stored.hash, "base64");
        return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
    } catch (_) {
        return false;
    }
}

function allowLoginAttempt(ip) {
    const now = Date.now();
    const windowMs = 10 * 60 * 1000;
    const attempts = (loginAttempts.get(ip) || []).filter((timestamp) => now - timestamp < windowMs);
    loginAttempts.set(ip, attempts);
    return attempts.length < 8;
}

function registerFailedLogin(ip) {
    const attempts = loginAttempts.get(ip) || [];
    attempts.push(Date.now());
    loginAttempts.set(ip, attempts);
}

function clearLoginAttempts(ip) {
    loginAttempts.delete(ip);
}

function cleanExpiredSessions() {
    const now = Date.now();
    for (const [sid, session] of sessions.entries()) {
        if (session.expiresAt <= now) sessions.delete(sid);
    }
}

function getClientIp(req) {
    // Never trust client-supplied X-Forwarded-For headers for login throttling.
    return req.socket.remoteAddress || "unknown";
}

async function getIconCatalog() {
    const cached = readJsonFile(ICON_INDEX_FILE, null);
    const valid = cached && Array.isArray(cached.icons) && cached.icons.length > 100;
    const fresh = valid && Number(cached.fetchedAt || 0) > Date.now() - 24 * 3600000;
    if (fresh) return { icons: cached.icons, formats: cached.formats || {}, cached: true };
    if (iconCatalogInFlight) return iconCatalogInFlight;
    iconCatalogInFlight = (async () => {
        try {
            const response = await fetch(`${DASHBOARD_ICON_ORIGIN}/tree.json`, { signal: AbortSignal.timeout(12000) });
            if (!response.ok) throw new Error(`Catalog ${response.status}`);
            const data = await response.json();
            const formats = {};
            for (const format of ["png", "webp", "svg"]) {
                if (!Array.isArray(data[format])) continue;
                for (const name of data[format]) {
                    if (typeof name !== "string" || !name.endsWith(`.${format}`)) continue;
                    const slug = name.slice(0, -(format.length + 1));
                    if (ICON_SLUG_PATTERN.test(slug)) formats[slug] = format;
                }
            }
            const icons = Object.keys(formats).sort();
            if (icons.length < 100) throw new Error("Incomplete icon index");
            writeJsonAtomic(ICON_INDEX_FILE, { icons, formats, fetchedAt: Date.now() }, 0o600);
            return { icons, formats, cached: false };
        } catch (error) {
            if (valid) return { icons: cached.icons, formats: cached.formats || {}, cached: true, stale: true };
            return { icons: [], formats: {}, cached: false, unavailable: true };
        }
    })();
    try { return await iconCatalogInFlight; } finally { iconCatalogInFlight = null; }
}

// Site favicon files are content-addressed, never executable and never
// fetched from the public image GET endpoint. Retrieval is strictly read-only.
async function serveCachedFavicon(req, res, pathname) {
    if (!["GET", "HEAD"].includes(req.method)) return sendJson(res, 405, { error: "Method not allowed" });
    if (loadSecurityConfig().privateView && !getSession(req)) return sendJson(res, 401, { error: "Authentication required" });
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
        "Cache-Control": "public, max-age=604800, immutable",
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
    if (!fs.existsSync(filepath)) {
        const temp = path.join(FAVICON_DIR, `.favicon-${process.pid}-${crypto.randomBytes(8).toString("hex")}`);
        try {
            fs.writeFileSync(temp, result.bytes, { flag: "wx", mode: 0o600 });
            fs.renameSync(temp, filepath);
        } finally {
            if (fs.existsSync(temp)) fs.unlinkSync(temp);
        }
    }
    const index = readJsonFile(FAVICON_INDEX, { origins: {} });
    if (!index || typeof index !== "object" || !index.origins || typeof index.origins !== "object") {
        throw new Error("Invalid favicon cache index");
    }
    index.origins[origin] = { icon, fetchedAt: Date.now() };
    // Limit metadata size; keep the most recently accessed sites.
    const entries = Object.entries(index.origins).sort((a, b) => (b[1]?.fetchedAt || 0) - (a[1]?.fetchedAt || 0));
    index.origins = Object.fromEntries(entries.slice(0, 500));
    writeJsonAtomic(FAVICON_INDEX, index, 0o600);
    pruneFaviconCache();
    return icon;
}

function pruneFaviconCache() {
    const config = readJsonFile(CONFIG_PATH, { sections: [] });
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

async function serveDashboardIcon(req, res, pathname) {
    if (!["GET", "HEAD"].includes(req.method)) return sendJson(res, 405, { error: "Method not allowed" });
    const match = /^\/icons\/([a-z0-9]+(?:-[a-z0-9]+)*)\.(svg|png|webp)$/.exec(pathname);
    if (!match || !ICON_SLUG_PATTERN.test(match[1]) || !ICON_FORMATS.has(match[2])) return sendJson(res, 404, { error: "Icon not found" });
    const [, slug, format] = match;
    const cachedPath = path.join(ICON_CACHE_DIR, `${slug}.${format}`);
    let bytes;
    try {
        if (fs.existsSync(cachedPath)) bytes = fs.readFileSync(cachedPath);
        else {
            const response = await fetch(`${DASHBOARD_ICON_ORIGIN}/${format}/${slug}.${format}`, { signal: AbortSignal.timeout(10000) });
            if (!response.ok) return sendJson(res, 404, { error: "Icon not available" });
            const contentLength = Number(response.headers.get("content-length") || 0);
            if (contentLength > 512 * 1024) throw new Error("Icon too large");
            const body = await response.arrayBuffer();
            if (body.byteLength > 512 * 1024) throw new Error("Icon too large");
            bytes = Buffer.from(body);
            fs.writeFileSync(cachedPath, bytes, { flag: "wx", mode: 0o600 });
            // Keep only 800 cached icon files; remove oldest when over the limit.
            const files = fs.readdirSync(ICON_CACHE_DIR).filter(n => /\.(svg|png|webp)$/.test(n));
            if (files.length > 800) {
                const stale = files.map(n => ({ n, mtime: fs.statSync(path.join(ICON_CACHE_DIR, n)).mtimeMs })).sort((a, b) => a.mtime - b.mtime);
                for (const file of stale.slice(0, files.length - 800)) fs.unlinkSync(path.join(ICON_CACHE_DIR, file.n));
            }
        }
    } catch (error) {
        if (error.code === "EEXIST") bytes = fs.readFileSync(cachedPath);
        else return sendJson(res, 502, { error: "Icon unavailable" });
    }
    res.setHeader("Content-Type", MIME_TYPES.get(`.${format}`));
    res.setHeader("Cache-Control", "public, max-age=86400");
    // SVG is image-only, and must never run scripts even when navigated to directly.
    if (format === "svg") res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.writeHead(200);
    res.end(req.method === "HEAD" ? undefined : bytes);
}

function setSecurityHeaders(res) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), interest-cohort=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", [
        "default-src 'self'",
        "img-src 'self' data:",
        "style-src 'self' 'unsafe-inline'",
        "script-src 'self'",
        "connect-src 'self'",
        "form-action 'self' https://www.google.com",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'"
    ].join("; "));
}

function sendJson(res, statusCode, payload) {
    if (payload instanceof Error) payload = { error: payload.message };
    res.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
    });
    res.end(JSON.stringify(payload));
}

function httpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function randomToken(bytes) {
    return crypto.randomBytes(bytes).toString("base64url");
}

function clampNumber(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, Math.round(value)));
}

function slugify(value) {
    return String(value || "item")
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "item";
}

function uniqueId(base, used) {
    let candidate = base;
    let index = 2;
    while (used.has(candidate)) {
        candidate = `${base}-${index}`;
        index += 1;
    }
    return candidate;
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
