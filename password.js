"use strict";
// Versioned scrypt password hashing (asynchronous, bounded concurrency).
//
// Stored format (security.json -> password):
//   4.3.0 and older: { algorithm: "scrypt", salt, hash }                       -> N=16384, r=8, p=1, 64 bytes
//   4.3.1:           { algorithm: "scrypt", version: 2, N, r, p, keylen, salt, hash }
// Old hashes keep working and are upgraded after the next successful login (see needsRehash).
const crypto = require("node:crypto");
const { httpError } = require("./http-body");

const LEGACY_PARAMS = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 64 });
function defaultParams(env = process.env) {
    const log2 = Number(env.DASHBOARD_SCRYPT_LOG2_N ?? 17);
    const exponent = Number.isInteger(log2) && log2 >= 14 && log2 <= 18 ? log2 : 17;
    return { N: 2 ** exponent, r: 8, p: 1, keylen: 64 };
}

function validParams(params) {
    const { N, r, p, keylen } = params || {};
    return Number.isInteger(N) && N >= 2 ** 14 && N <= 2 ** 18 && (N & (N - 1)) === 0 &&
        Number.isInteger(r) && r >= 1 && r <= 16 && Number.isInteger(p) && p >= 1 && p <= 4 &&
        Number.isInteger(keylen) && keylen >= 32 && keylen <= 128;
}
function paramsOf(stored) {
    if (!stored || stored.algorithm !== "scrypt" || typeof stored.salt !== "string" || typeof stored.hash !== "string") return null;
    if (stored.version === undefined) return { ...LEGACY_PARAMS };
    if (stored.version !== 2) return null;
    const params = { N: stored.N, r: stored.r, p: stored.p, keylen: stored.keylen };
    return validParams(params) ? params : null;
}

// Only one scrypt runs at a time (128 MiB at the default cost); a short queue avoids an unbounded backlog.
const MAX_WAITING = 8;
let running = false;
const waiting = [];
function schedule(task) {
    return new Promise((resolve, reject) => {
        const start = () => {
            running = true;
            task().then(resolve, reject).finally(() => {
                running = false;
                const next = waiting.shift();
                if (next) next();
            });
        };
        if (!running) start();
        else if (waiting.length >= MAX_WAITING) reject(Object.assign(httpError(503, "Too many password operations in progress. Try again shortly.", "auth_busy"), { retryAfter: 2 }));
        else waiting.push(start);
    });
}

function scrypt(password, salt, params) {
    const maxmem = 128 * params.N * params.r * 2 + 4 * 1024 * 1024;
    return new Promise((resolve, reject) => {
        crypto.scrypt(String(password), salt, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem }, (error, key) => error ? reject(error) : resolve(key));
    });
}

function hashPassword(password, params = defaultParams()) {
    if (!validParams(params)) return Promise.reject(new Error("Invalid scrypt parameters"));
    return schedule(async () => {
        const salt = crypto.randomBytes(16).toString("base64url");
        const key = await scrypt(password, salt, params);
        return { algorithm: "scrypt", version: 2, N: params.N, r: params.r, p: params.p, keylen: params.keylen, salt, hash: key.toString("base64") };
    });
}

async function verifyPassword(password, stored) {
    const params = paramsOf(stored);
    if (!params) return false;
    try {
        const candidate = await schedule(() => scrypt(password, stored.salt, params));
        const expected = Buffer.from(stored.hash, "base64");
        return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
    } catch (error) {
        if (error.status) throw error; // busy
        return false;
    }
}

function needsRehash(stored, target = defaultParams()) {
    const params = paramsOf(stored);
    if (!params) return false;
    return stored.version !== 2 || params.N !== target.N || params.r !== target.r || params.p !== target.p || params.keylen !== target.keylen;
}

module.exports = { hashPassword, verifyPassword, needsRehash, defaultParams, paramsOf, validParams, LEGACY_PARAMS };
