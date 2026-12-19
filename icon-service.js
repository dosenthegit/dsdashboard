"use strict";
// Dashboard Icons proxy/cache with a strict resource budget.
//  - Only slugs/formats listed in the (size-limited, validated) catalog ever cause an upstream request.
//  - Downloads are streamed and aborted at the byte limit, with an absolute timeout.
//  - Single-flight per icon, global concurrency (default 4) with a bounded waiting queue.
//  - Negative cache for misses/failures (default 5 minutes, bounded).
//  - Atomic cache writes, content validation (PNG/WebP signature, SVG sanity), corrupt cache entries are discarded.
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { writeFileAtomic, writeJsonAtomic } = require("./fs-atomic");

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FORMATS = ["svg", "png", "webp"];

class IconError extends Error {
    constructor(status, message, retryAfter) { super(message); this.status = status; this.retryAfter = retryAfter; }
}

async function readLimited(response, maxBytes, controller) {
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) { controller.abort(); throw new IconError(502, "upstream response too large"); }
    if (!response.body) throw new IconError(502, "empty upstream response");
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes) { controller.abort(); throw new IconError(502, "upstream response too large"); }
            chunks.push(value);
        }
    } finally { try { reader.releaseLock(); } catch (_) { /* already released */ } }
    return Buffer.concat(chunks, size);
}

function validateIcon(bytes, format) {
    if (!bytes.length) return false;
    if (format === "png") return bytes.length > 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (format === "webp") return bytes.length > 20 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    if (format === "svg") {
        let text;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch (_) { return false; }
        const head = text.replace(/^\uFEFF/, "").trimStart().slice(0, 4096).toLowerCase();
        if (!/^(<\?xml|<!--|<!doctype svg|<svg)/.test(head) || !head.includes("<svg")) return false;
        return !/<script|<html|<!doctype html|javascript:/i.test(text);
    }
    return false;
}

function createIconService(options) {
    const cacheDir = options.cacheDir;
    const origin = String(options.origin).replace(/\/+$/, "");
    const doFetch = options.fetch || ((url, init) => fetch(url, init));
    const maxIconBytes = options.maxIconBytes ?? 512 * 1024;
    const maxCatalogBytes = options.maxCatalogBytes ?? 2 * 1024 * 1024;
    const timeoutMs = options.timeoutMs ?? 10000;
    const concurrency = options.concurrency ?? 4;
    const maxWaiting = options.maxWaiting ?? 32;
    const waitTimeoutMs = options.waitTimeoutMs ?? 15000;
    const negativeTtlMs = options.negativeTtlMs ?? 5 * 60 * 1000;
    const negativeMax = options.negativeMax ?? 2000;
    const maxFiles = options.maxFiles ?? 800;
    const maxTotalBytes = options.maxTotalBytes ?? 64 * 1024 * 1024;
    const catalogFile = path.join(cacheDir, "catalog.json");
    const log = options.log || (() => {});

    let active = 0;
    const waiters = [];
    const inflight = new Map();
    const negative = new Map();
    let catalogPromise = null;
    let memoryCatalog = null;

    async function slot() {
        if (active < concurrency) { active++; return; }
        if (waiters.length >= maxWaiting) throw new IconError(503, "icon downloads are busy", 2);
        await new Promise((resolve, reject) => {
            const entry = { resolve: () => { clearTimeout(entry.timer); resolve(); } };
            entry.timer = setTimeout(() => { const i = waiters.indexOf(entry); if (i >= 0) waiters.splice(i, 1); reject(new IconError(503, "icon downloads are busy", 2)); }, waitTimeoutMs);
            entry.timer.unref?.();
            waiters.push(entry);
        });
    }
    function release() { const next = waiters.shift(); if (next) next.resolve(); else active--; }

    async function download(url, maxBytes) {
        await slot();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await doFetch(url, { signal: controller.signal, redirect: "follow", headers: { "User-Agent": "DSdashboard-Icons/4.3", "Accept-Encoding": "gzip, br" } });
            if (!response.ok) { try { await response.body?.cancel(); } catch (_) { /* ignore */ } throw new IconError(response.status === 404 ? 404 : 502, `upstream ${response.status}`); }
            return await readLimited(response, maxBytes, controller);
        } catch (error) {
            if (error instanceof IconError) throw error;
            throw new IconError(502, controller.signal.aborted ? "upstream timeout" : "upstream error");
        } finally { clearTimeout(timer); release(); }
    }

    // ---- catalog ------------------------------------------------------------------------------------------
    function parseCatalog(data) {
        const formats = {}, available = {};
        for (const format of ["png", "webp", "svg"]) {
            if (!Array.isArray(data?.[format])) continue;
            for (const name of data[format]) {
                if (typeof name !== "string" || !name.endsWith(`.${format}`)) continue;
                const slug = name.slice(0, -(format.length + 1));
                if (!SLUG.test(slug) || slug.length > 96) continue;
                formats[slug] = format;
                (available[slug] ||= []).push(format);
            }
        }
        const icons = Object.keys(formats).sort();
        if (icons.length < 100 || icons.length > 20000) throw new Error("Incomplete icon index");
        return { icons, formats, available };
    }
    function readCatalogFile() {
        try { const c = JSON.parse(fs.readFileSync(catalogFile, "utf8")); return c && Array.isArray(c.icons) && c.icons.length > 100 ? c : null; }
        catch (_) { return null; }
    }
    async function catalog() {
        if (memoryCatalog && Date.now() - memoryCatalog.loadedAt < 60000) return memoryCatalog.value;
        const cached = readCatalogFile();
        const fresh = cached && Number(cached.fetchedAt || 0) > Date.now() - 24 * 3600000;
        if (fresh) { memoryCatalog = { value: { icons: cached.icons, formats: cached.formats || {}, available: cached.available || null, cached: true }, loadedAt: Date.now() }; return memoryCatalog.value; }
        if (!catalogPromise) {
            catalogPromise = (async () => {
                try {
                    const bytes = await download(`${origin}/tree.json`, maxCatalogBytes);
                    const parsed = parseCatalog(JSON.parse(bytes.toString("utf8")));
                    writeJsonAtomic(catalogFile, { ...parsed, fetchedAt: Date.now() }, { mode: 0o600, fsync: false, compact: true });
                    return { ...parsed, cached: false };
                } catch (error) {
                    log("catalog_failed", error.message);
                    if (cached) return { icons: cached.icons, formats: cached.formats || {}, available: cached.available || null, cached: true, stale: true };
                    return { icons: [], formats: {}, available: null, cached: false, unavailable: true };
                }
            })().finally(() => { catalogPromise = null; });
        }
        const value = await catalogPromise;
        if (!value.unavailable) memoryCatalog = { value, loadedAt: Date.now() };
        return value;
    }

    // ---- icons --------------------------------------------------------------------------------------------
    function remember(key) {
        negative.set(key, Date.now() + negativeTtlMs);
        if (negative.size > negativeMax) for (const k of negative.keys()) { negative.delete(k); if (negative.size <= negativeMax * 0.9) break; }
    }
    function isNegative(key) {
        const until = negative.get(key);
        if (!until) return false;
        if (until > Date.now()) return true;
        negative.delete(key);
        return false;
    }
    async function readCached(file, format) {
        let bytes;
        try { bytes = await fsp.readFile(file); } catch (_) { return null; }
        if (bytes.length <= maxIconBytes && validateIcon(bytes, format)) return bytes;
        try { await fsp.unlink(file); } catch (_) { /* concurrently removed */ }
        log("cache_corrupt", path.basename(file));
        return null;
    }
    async function enforceCacheLimits() {
        let names;
        try { names = (await fsp.readdir(cacheDir)).filter(n => /^[a-z0-9-]+\.(svg|png|webp)$/.test(n)); } catch (_) { return; }
        const stats = [];
        let total = 0;
        for (const name of names) { try { const s = await fsp.stat(path.join(cacheDir, name)); stats.push({ name, mtime: s.mtimeMs, size: s.size }); total += s.size; } catch (_) { /* gone */ } }
        if (stats.length <= maxFiles && total <= maxTotalBytes) return;
        stats.sort((a, b) => a.mtime - b.mtime);
        while (stats.length && (stats.length > maxFiles || total > maxTotalBytes)) {
            const oldest = stats.shift();
            total -= oldest.size;
            try { await fsp.unlink(path.join(cacheDir, oldest.name)); } catch (_) { /* ignore */ }
        }
    }

    // Returns { bytes } or throws IconError (404 unknown/missing, 502 upstream, 503 busy).
    async function get(slug, format) {
        if (!SLUG.test(slug) || !FORMATS.includes(format)) throw new IconError(404, "icon not found");
        const key = `${slug}.${format}`;
        const file = path.join(cacheDir, key);
        const cached = await readCached(file, format);
        if (cached) return { bytes: cached };
        if (isNegative(key)) throw new IconError(404, "icon not available");
        const cat = await catalog();
        if (cat.unavailable) throw new IconError(503, "icon catalog unavailable", 30);
        const formatsForSlug = cat.available ? cat.available[slug] : (cat.formats[slug] ? FORMATS : null);
        if (!formatsForSlug || !formatsForSlug.includes(format)) { remember(key); throw new IconError(404, "icon not found"); }
        let flight = inflight.get(key);
        if (!flight) {
            flight = (async () => {
                try {
                    const bytes = await download(`${origin}/${format}/${slug}.${format}`, maxIconBytes);
                    if (!validateIcon(bytes, format)) throw new IconError(502, "upstream returned unexpected content");
                    writeFileAtomic(file, bytes, { mode: 0o600, fsync: false });
                    enforceCacheLimits().catch(() => {});
                    return { bytes };
                } catch (error) {
                    if (!(error instanceof IconError && error.status === 503)) remember(key);
                    throw error;
                }
            })().finally(() => inflight.delete(key));
            inflight.set(key, flight);
        }
        return flight;
    }

    return { get, catalog, validateIcon, stats: () => ({ active, waiting: waiters.length, inflight: inflight.size, negative: negative.size }), IconError };
}

module.exports = { createIconService, validateIcon, IconError, SLUG, FORMATS };
