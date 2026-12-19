"use strict";
// Configuration schema: validates and normalizes a configuration object. Shared by the API server and the
// monitor so both interpret a stored configuration identically. Unknown fields are dropped.
const { httpError } = require("./http-body");

const CONFIG_SCHEMA_VERSION = 1;
const FAVICON_PATTERN = /^fav:([a-f0-9]{64})\.(png|ico|webp)$/;

function clampNumber(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, Math.round(value)));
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
                tlsWarnDays: cleanInteger(item.tlsWarnDays ?? 30, 0, 365, "tlsWarnDays"),
                failureThreshold: cleanInteger(item.failureThreshold, 0, 10, "failureThreshold"),
                expectedText: cleanExpectedText(item.expectedText),
                followRedirects: Boolean(item.followRedirects),
                // Redirect policy (4.3.1): off by default, per-service opt-in.
                redirectCrossHost: Boolean(item.redirectCrossHost),
                redirectDowngrade: Boolean(item.redirectDowngrade),
                allowSelfSigned: Boolean(item.allowSelfSigned),
                tlsCheck: Boolean(item.tlsCheck)
            };
        });

        return { id, title, icon, color, widthPercent, items: sanitizedItems };
    });

    return { schemaVersion: CONFIG_SCHEMA_VERSION, sections: sanitizedSections };
}

function cleanExpectedText(value) {
    if (value === undefined || value === null || value === "") return "";
    const text = String(value);
    if (text.length > 120 || /[\u0000-\u001f\u007f]/.test(text)) throw httpError(400, "Invalid expected response text");
    return text;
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
    if (!text.startsWith("/") || text.length > 200 || /[\u0000-\u001f\s<>"'#]/u.test(text)) throw httpError(400, "Invalid HTTP check path");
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


module.exports = { sanitizeConfig, isValidTarget, slugify, uniqueId, cleanIcon, clampNumber, CONFIG_SCHEMA_VERSION, FAVICON_PATTERN };
