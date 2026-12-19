"use strict";
// Cross-process ownership of the monitor. Exactly one process may write status/history/events/queue files.
//
// Lock file (DATA_DIR/monitor.lock) = { token, pid, host, startedAt, heartbeatAt, mode }.
// - Acquired atomically (link() of a prepared temp file fails with EEXIST when a lock exists).
// - The owner refreshes heartbeatAt periodically and verifies its own token each time.
// - A lock is stale only when its owner is provably gone: same host and the pid no longer exists, OR the
//   heartbeat is older than staleMs (different host, shared volume, or a reused pid). Age alone is never
//   enough on the same host while the owning process is alive and still heartbeating.
// - Stale takeover moves the stale file away with rename() first, so only one contender can win.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const HEARTBEAT_MS = 5000;
const STALE_MS = 30000;

function readLock(file) {
    try { const value = JSON.parse(fs.readFileSync(file, "utf8")); return value && typeof value === "object" ? value : null; }
    catch (error) {
        if (error.code === "ENOENT") return null;
        let mtimeMs = 0;
        try { mtimeMs = fs.statSync(file).mtimeMs; } catch (_) { return null; }
        return { corrupt: true, heartbeatAt: mtimeMs, host: "unknown", pid: 0 };
    }
}
function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; }
    catch (error) { return error.code === "EPERM"; }
}
function isStale(lock, now = Date.now(), staleMs = STALE_MS) {
    if (!lock) return true;
    const age = now - Number(lock.heartbeatAt || 0);
    if (!lock.corrupt && lock.host === os.hostname() && !pidAlive(lock.pid)) return true;
    return age > staleMs;
}

function createMonitorLock(file, options = {}) {
    const staleMs = options.staleMs ?? STALE_MS;
    const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
    const mode = options.mode || "builtin";
    const token = crypto.randomBytes(12).toString("hex");
    let held = false;
    let timer = null;
    let onLost = null;

    function payload() { return JSON.stringify({ token, pid: process.pid, host: os.hostname(), mode, startedAt: new Date().toISOString(), heartbeatAt: Date.now() }); }

    function writeTemp() {
        const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(5).toString("hex")}`;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(tmp, payload(), { flag: "wx", mode: 0o600 });
        return tmp;
    }

    function tryAcquire() {
        if (held) return { acquired: true };
        const tmp = writeTemp();
        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                try { fs.linkSync(tmp, file); held = true; return { acquired: true }; }
                catch (error) {
                    if (error.code !== "EEXIST") throw error;
                    const current = readLock(file);
                    if (!isStale(current, Date.now(), staleMs)) return { acquired: false, owner: current };
                    // Move the stale lock away atomically; if another contender already did, the rename fails and we re-check.
                    try { fs.renameSync(file, `${file}.stale-${process.pid}-${Date.now()}`); } catch (_) { /* lost the race */ }
                    try { for (const name of fs.readdirSync(path.dirname(file))) if (name.startsWith(`${path.basename(file)}.stale-`)) fs.unlinkSync(path.join(path.dirname(file), name)); } catch (_) { /* best effort */ }
                }
            }
            return { acquired: false, owner: readLock(file) };
        } finally { try { fs.unlinkSync(tmp); } catch (_) { /* already linked/removed */ } }
    }

    function heartbeat() {
        if (!held) return false;
        const current = readLock(file);
        if (!current || current.token !== token) { held = false; if (onLost) onLost(); return false; }
        try {
            const tmp = writeTemp();
            try { fs.renameSync(tmp, file); } catch (error) { try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ } throw error; }
            return true;
        } catch (_) { return true; } // transient write failure: still the owner; the next beat retries (stale limit protects others)
    }

    function startHeartbeat(lostCallback) {
        onLost = lostCallback || null;
        if (timer) clearInterval(timer);
        timer = setInterval(heartbeat, heartbeatMs);
        timer.unref?.();
    }

    function release() {
        if (timer) { clearInterval(timer); timer = null; }
        if (!held) return;
        held = false;
        const current = readLock(file);
        if (current && current.token === token) { try { fs.unlinkSync(file); } catch (_) { /* gone */ } }
    }

    return { tryAcquire, heartbeat, startHeartbeat, release, isHeld: () => held, token, read: () => readLock(file) };
}

module.exports = { createMonitorLock, isStale, readLock, HEARTBEAT_MS, STALE_MS };
