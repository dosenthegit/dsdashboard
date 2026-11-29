"use strict";

// Public-web-only favicon discovery. This intentionally does not support LAN,
// intranet, raw-IP, nonstandard-port or self-signed HTTPS endpoints.
const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");

const MAX_HTML_BYTES = 192 * 1024;
const MAX_FAVICON_BYTES = 128 * 1024;
const MAX_REDIRECTS = 2;
const REQUEST_TIMEOUT_MS = 5000;
const MAX_IMAGE_DIMENSION = 1024;
const BLOCKED_SUFFIXES = [
    ".local", ".localhost", ".lan", ".internal", ".home", ".home.arpa",
    ".arpa", ".test", ".invalid", ".example", ".onion", ".corp",
    ".localdomain", ".docker"
];

class FaviconError extends Error {
    constructor(status, message) {
        super(message);
        this.name = "FaviconError";
        this.status = status;
    }
}

function publicWebUrl(input) {
    if (typeof input !== "string" || input.length > 1200 || /[\u0000-\u001f\u007f]/.test(input)) {
        throw new FaviconError(400, "Enter a valid public website URL.");
    }
    let url;
    try { url = new URL(input); }
    catch (_) { throw new FaviconError(400, "Enter a valid HTTP(S) URL."); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new FaviconError(400, "Only HTTP(S) URLs without credentials are allowed.");
    }
    if (url.port || (url.protocol === "http:" && url.port !== "") || url.hostname.length > 253) {
        throw new FaviconError(400, "Custom ports are not allowed for website icons.");
    }
    const host = url.hostname.toLowerCase();
    if (net.isIP(host.replace(/^\[|\]$/g, ""))) {
        throw new FaviconError(400, "IP addresses are not allowed for website icons.");
    }
    if (!host.includes(".") || host.endsWith(".") || host.startsWith(".") ||
        BLOCKED_SUFFIXES.some(suffix => host === suffix.slice(1) || host.endsWith(suffix)) ||
        host.split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) {
        throw new FaviconError(400, "Only public DNS names are allowed for website icons.");
    }
    return url;
}

function publicIPv4(address) {
    const parts = address.split(".").map(Number);
    if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
    const [a, b, c] = parts;
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && (b === 0 && c === 0 || b === 0 && c === 2 || b === 88 && c === 99 || b === 168)) ||
        (a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) ||
        (a === 203 && b === 0 && c === 113));
}

function publicIPv6(address) {
    // Accept only global unicast; reject IPv4-mapped, transition, documentation,
    // link-local, unique-local and special-purpose IPv6 networks.
    if (address.includes("%")) return false;
    const pieces = address.toLowerCase().split("::");
    if (pieces.length > 2) return false;
    const left = pieces[0] ? pieces[0].split(":") : [];
    const right = pieces.length === 2 && pieces[1] ? pieces[1].split(":") : [];
    const expandIPv4 = chunks => {
        if (!chunks.length || !chunks.at(-1).includes(".")) return chunks;
        const last = chunks.at(-1);
        if (net.isIP(last) !== 4) return null;
        const octets = last.split(".").map(Number);
        return [...chunks.slice(0, -1), (octets[0] * 256 + octets[1]).toString(16), (octets[2] * 256 + octets[3]).toString(16)];
    };
    const l = expandIPv4(left); const r = expandIPv4(right);
    if (!l || !r) return false;
    const missing = 8 - l.length - r.length;
    if ((pieces.length === 1 && missing !== 0) || (pieces.length === 2 && missing < 1)) return false;
    const words = [...l, ...Array(missing).fill("0"), ...r].map(s => parseInt(s, 16));
    if (words.length !== 8 || words.some(n => !Number.isInteger(n) || n < 0 || n > 65535)) return false;
    if (words[0] < 0x2000 || words[0] >= 0x4000) return false;
    if (words[0] === 0x2002) return false; // 6to4: embeds an IPv4 endpoint.
    if (words[0] === 0x2001 && (words[1] < 0x0200 || words[1] === 0x0db8)) return false;
    return true;
}

function publicAddress(address) {
    const family = net.isIP(address);
    return family === 4 ? publicIPv4(address) : family === 6 ? publicIPv6(address) : false;
}

async function pinnedPublicAddress(hostname, lookup = dns.promises.lookup) {
    let addresses;
    let timeout;
    try {
        addresses = await Promise.race([
            lookup(hostname, { all: true, order: "verbatim" }),
            new Promise((_, reject) => {
                timeout = setTimeout(() => reject(new FaviconError(504, "Website DNS lookup timed out.")), 3500);
            })
        ]);
    } catch (error) {
        if (error instanceof FaviconError) throw error;
        throw new FaviconError(422, "Could not resolve this public website.");
    } finally { clearTimeout(timeout); }
    // Reject the entire host if *any* DNS answer is private, reserved or invalid.
    // Never resolve the hostname a second time when opening the socket.
    if (!Array.isArray(addresses) || !addresses.length || addresses.length > 32 ||
        addresses.some(entry => !entry || !publicAddress(entry.address) || ![4, 6].includes(entry.family))) {
        throw new FaviconError(422, "Website DNS returned a private or reserved address.");
    }
    return addresses.find(entry => entry.family === 4) || addresses[0];
}

async function safeRequest(input, maxBytes, options = {}, redirects = 0) {
    const url = publicWebUrl(input);
    const chosen = await pinnedPublicAddress(url.hostname, options.lookup);
    if (options.transport) {
        // Injectable transport is used only by offline tests, never the server.
        const result = await options.transport(url, maxBytes, chosen);
        return followResponse(url, result, maxBytes, options, redirects);
    }
    const lib = url.protocol === "https:" ? https : http;
    const response = await new Promise((resolve, reject) => {
        let settled = false;
        const settle = (error, value) => {
            if (settled) return;
            settled = true;
            if (error) reject(error);
            else resolve(value);
        };
        const request = lib.get(url, {
            agent: false,
            lookup: (_hostname, lookupOpts, cb) => {
                if (lookupOpts && lookupOpts.all) cb(null, [chosen]);
                else cb(null, chosen.address, chosen.family);
            },
            headers: {
                "Accept": maxBytes === MAX_HTML_BYTES ? "text/html,application/xhtml+xml" : "image/png,image/x-icon,image/vnd.microsoft.icon,image/webp,*/*;q=0.2",
                "Accept-Encoding": "identity",
                "User-Agent": "DSdashboard-Favicon/4.2.6",
                "Connection": "close"
            },
            timeout: REQUEST_TIMEOUT_MS,
            signal: AbortSignal.timeout(6500), // Total deadline, including slow trickling bodies.
            rejectUnauthorized: true // Never inherit insecure TLS settings used for status checks.
        }, res => {
            const size = Number(res.headers["content-length"] || 0);
            if (!Number.isFinite(size) || size < 0 || size > maxBytes) {
                res.destroy();
                settle(new FaviconError(422, "Remote response exceeds the icon download limit."));
                return;
            }
            const chunks = [];
            let total = 0;
            res.on("data", chunk => {
                total += chunk.length;
                if (total > maxBytes) {
                    res.destroy();
                    settle(new FaviconError(422, "Remote response exceeds the icon download limit."));
                    return;
                }
                chunks.push(chunk);
            });
            res.on("end", () => settle(null, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
            res.on("error", error => settle(error));
        });
        request.on("timeout", () => request.destroy(new FaviconError(504, "Website icon request timed out.")));
        request.on("error", error => settle(error));
    });
    return followResponse(url, response, maxBytes, options, redirects);
}

function responseHeader(headers, name) {
    const found = headers?.[name] ?? headers?.[name.toLowerCase()];
    return Array.isArray(found) ? found[0] : String(found || "");
}

async function followResponse(url, response, maxBytes, options, redirects) {
    if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (redirects >= MAX_REDIRECTS) throw new FaviconError(422, "Website icon redirected too many times.");
        const location = responseHeader(response.headers, "location");
        if (!location) throw new FaviconError(422, "Website icon redirect has no destination.");
        let destination;
        try { destination = new URL(location, url); }
        catch (_) { throw new FaviconError(422, "Invalid favicon redirect."); }
        // Every redirect is revalidated and resolved, including different hosts.
        // An HTTPS site must not downgrade its icon download to plain HTTP.
        if (url.protocol === "https:" && destination.protocol === "http:") {
            throw new FaviconError(422, "Insecure favicon redirect from HTTPS to HTTP refused.");
        }
        return safeRequest(destination.href, maxBytes, options, redirects + 1);
    }
    return { ...response, url };
}

function attributes(tag) {
    const values = {};
    const re = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    let match;
    while ((match = re.exec(tag))) {
        values[match[1].toLowerCase()] = (match[2] ?? match[3] ?? match[4] ?? "").replace(/&amp;/gi, "&");
    }
    return values;
}

function candidateIconUrls(html, pageUrl) {
    const candidates = [];
    const re = /<link\b[^>]{0,2000}>/gi;
    let match;
    while ((match = re.exec(html)) && candidates.length < 12) {
        const attrs = attributes(match[0]);
        if (!/(^|\s)(shortcut\s+icon|icon|apple-touch-icon)(\s|$)/i.test(attrs.rel || "") || !attrs.href) continue;
        let candidate;
        try { candidate = new URL(attrs.href, pageUrl); }
        catch (_) { continue; }
        if (!["http:", "https:"].includes(candidate.protocol)) continue;
        if (/\.svg(?:$|\?)/i.test(candidate.pathname + candidate.search) || /svg/i.test(attrs.type || "")) continue;
        candidates.push({ url: candidate.href, score: /\.(?:png|ico|webp)(?:$|\?)/i.test(candidate.pathname + candidate.search) ? 2 : 1 });
    }
    return [...new Map(candidates.sort((a,b) => b.score-a.score).map(c => [c.url, c])).values()].map(c => c.url);
}

function detectSafeImage(bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.length > MAX_FAVICON_BYTES) return null;
    if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) &&
        bytes.readUInt32BE(8) === 13 && bytes.toString("ascii", 12, 16) === "IHDR") {
        const width = bytes.readUInt32BE(16); const height = bytes.readUInt32BE(20);
        if (width > 0 && height > 0 && width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION) return "png";
    }
    if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) {
        const count = bytes.readUInt16LE(4);
        if (count >= 1 && count <= 20 && bytes.length >= 6 + count * 16) {
            let valid = true;
            for (let i = 0; i < count; i++) {
                const pos = 6 + 16 * i;
                const length = bytes.readUInt32LE(pos + 8);
                const offset = bytes.readUInt32LE(pos + 12);
                if (!length || offset < 6 + 16 * count || offset + length > bytes.length) valid = false;
                if (length >= 24 && offset + 24 <= bytes.length &&
                    bytes.subarray(offset, offset + 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) &&
                    (bytes.readUInt32BE(offset + 16) > MAX_IMAGE_DIMENSION ||
                     bytes.readUInt32BE(offset + 20) > MAX_IMAGE_DIMENSION)) valid = false;
            }
            if (valid) return "ico";
        }
    }
    if (bytes.length >= 30 && bytes.toString("ascii", 0, 4) === "RIFF" &&
        bytes.toString("ascii", 8, 12) === "WEBP" &&
        bytes.readUInt32LE(4) + 8 === bytes.length &&
        ["VP8X", "VP8 ", "VP8L"].includes(bytes.toString("ascii", 12, 16))) {
        const kind = bytes.toString("ascii", 12, 16);
        let width = 0, height = 0;
        if (kind === "VP8X") {
            width = 1 + bytes.readUIntLE(24, 3);
            height = 1 + bytes.readUIntLE(27, 3);
        } else if (kind === "VP8L" && bytes[20] === 0x2f) {
            width = 1 + (bytes[21] | ((bytes[22] & 0x3f) << 8));
            height = 1 + ((bytes[22] >> 6) | (bytes[23] << 2) | ((bytes[24] & 0x0f) << 10));
        } else if (kind === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
            width = bytes.readUInt16LE(26) & 0x3fff;
            height = bytes.readUInt16LE(28) & 0x3fff;
        }
        if (width > 0 && height > 0 && width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION) return "webp";
    }
    // Deliberately do not persist SVG, HTML, GIF, or unrecognized payloads.
    return null;
}

async function discoverFavicon(websiteUrl, options = {}) {
    const website = publicWebUrl(websiteUrl);
    const root = `${website.origin}/`; // No URL paths, queries, credentials or fragments sent outward.
    let candidates = [];
    try {
        const page = await safeRequest(root, MAX_HTML_BYTES, options);
        const contentType = responseHeader(page.headers, "content-type");
        if (page.status >= 200 && page.status < 300 &&
            (!contentType || /html|xhtml/i.test(contentType))) {
            candidates = candidateIconUrls(page.body.toString("utf8"), page.url).slice(0, 3);
        }
    } catch (error) {
        if (error instanceof FaviconError && error.status === 422 && /private|reserved/i.test(error.message)) throw error;
        // A site can disallow HTML fetching while still serving /favicon.ico.
    }
    candidates.push(new URL("/favicon.ico", website.origin).href);
    const seen = new Set();
    for (const candidate of candidates) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        try {
            const res = await safeRequest(candidate, MAX_FAVICON_BYTES, options);
            if (res.status < 200 || res.status >= 300) continue;
            const format = detectSafeImage(res.body);
            if (!format) continue;
            return { bytes: res.body, format };
        } catch (error) {
            // Refuse unsafe redirect destinations; never continue from a rejected URL.
            // Other independent candidates may still be safe, e.g. /favicon.ico.
            if (error instanceof FaviconError && error.status === 422 && /private|reserved/i.test(error.message)) continue;
        }
    }
    throw new FaviconError(404, "No supported PNG, ICO or WebP favicon was found.");
}

module.exports = {
    FaviconError, publicWebUrl, publicAddress, pinnedPublicAddress,
    candidateIconUrls, detectSafeImage, discoverFavicon,
    MAX_FAVICON_BYTES
};
