"use strict";
// Single owner of config.json: revision (SHA-256 of the file bytes), optimistic concurrency, serialized
// mutations and corruption handling. The server and the monitor share one instance per process.
const fs = require("node:fs");
const crypto = require("node:crypto");
const { writeJsonAtomic } = require("./fs-atomic");
const { httpError } = require("./http-body");

const sha256 = buffer => crypto.createHash("sha256").update(buffer).digest("hex");
const EMPTY_REVISION = sha256(Buffer.alloc(0)); // revision of a missing file (new installation)

function createConfigStore(configPath, options = {}) {
    const fileMode = options.mode ?? 0o644;
    let chain = Promise.resolve();
    let lastGood = null;            // { config, revision } of the newest successfully parsed file
    let lastSave = { saveId: null, revision: null };
    let statCache = null;
    const listeners = new Set();

    function parse(raw) {
        const config = JSON.parse(raw);
        if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Configuration root must be an object");
        if (config.sections !== undefined && !Array.isArray(config.sections)) throw new Error("Configuration 'sections' must be an array");
        return config;
    }

    // Reads the file fresh. state: ok | missing | corrupt | unreadable. Never turns a damaged file into an empty config.
    function readFresh() {
        let buffer;
        try { buffer = fs.readFileSync(configPath); }
        catch (error) {
            if (error.code === "ENOENT") return { state: "missing", config: { sections: [] }, revision: EMPTY_REVISION, raw: "" };
            return { state: "unreadable", config: null, revision: sha256(Buffer.from(`unreadable:${error.code || error.message}`)), error: `Configuration cannot be read (${error.code || "error"})` };
        }
        const revision = sha256(buffer);
        try {
            const config = parse(buffer.toString("utf8"));
            lastGood = { config, revision };
            return { state: "ok", config, revision, raw: buffer.toString("utf8") };
        } catch (error) {
            return { state: "corrupt", config: null, revision, error: `Configuration file is not valid JSON (${String(error.message).slice(0, 80)})` };
        }
    }

    function read() {
        let stat = null;
        try { stat = fs.statSync(configPath); } catch (_) { /* handled by readFresh */ }
        const key = stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : "none";
        if (statCache && statCache.key === key && statCache.result.state === "ok") return statCache.result;
        const result = readFresh();
        statCache = { key, result };
        return result;
    }

    // Public view used by GET /api/config: always returns something renderable plus an explicit degradation.
    function view() {
        const current = read();
        if (current.state === "ok" || current.state === "missing") return { config: current.config, revision: current.revision, state: current.state, degraded: null, saveId: lastSave.revision === current.revision ? lastSave.saveId : null };
        const fallback = lastGood ? lastGood.config : { sections: [] };
        return {
            config: fallback, revision: current.revision, state: current.state, editable: false,
            degraded: { code: current.state === "corrupt" ? "config_corrupt" : "config_unreadable", message: current.error, usingLastKnownGood: Boolean(lastGood) },
            saveId: null
        };
    }

    // Configuration for the monitor: the last valid configuration is kept while the file is damaged.
    function forMonitor() {
        const current = read();
        if (current.state === "ok" || (current.state === "missing" && !lastGood)) return { config: current.config, revision: current.revision, degraded: null };
        if (lastGood) return { config: lastGood.config, revision: lastGood.revision, degraded: { code: current.state === "missing" ? "config_missing" : (current.state === "corrupt" ? "config_corrupt" : "config_unreadable"), message: current.error || "Configuration file is missing", usingLastKnownGood: true } };
        return { config: null, revision: current.revision, degraded: { code: current.state === "corrupt" ? "config_corrupt" : "config_unreadable", message: current.error, usingLastKnownGood: false } };
    }

    function revision() { const current = read(); return current.revision; }

    function runExclusive(task) {
        const run = chain.then(task, task);
        chain = run.catch(() => {});
        return run;
    }

    // Optimistic-concurrency mutation. `compute(current)` returns the new (already sanitized) configuration;
    // it runs inside the serialized section AFTER the precondition passed, so rejected saves never create
    // backups and never touch the file. `beforeCommit(current)` is where the automatic backup is taken.
    function mutate({ baseRevision, saveId = null, allowCorrupt = false, compute, beforeCommit }) {
        return runExclusive(async () => {
            if (typeof baseRevision !== "string" || !/^[a-f0-9]{64}$/.test(baseRevision)) {
                throw Object.assign(httpError(428, "This request needs the configuration revision it is based on (baseRevision). Reload the configuration first.", "revision_required"), { current: view() });
            }
            const current = readFresh();
            statCache = null;
            if (current.revision !== baseRevision) {
                throw Object.assign(httpError(409, "The configuration was changed by someone else. Nothing was saved; reload the latest configuration.", "revision_conflict"), { current: view() });
            }
            if ((current.state === "corrupt" || current.state === "unreadable") && !allowCorrupt) {
                throw Object.assign(httpError(503, "The configuration file is damaged. Saving is blocked so it is not overwritten; restore a backup or repair the file.", "config_corrupt"), { current: view() });
            }
            const next = await compute(current);
            if (beforeCommit) await beforeCommit(current);
            const result = writeJsonAtomic(configPath, next, { mode: fileMode });
            statCache = null;
            const written = readFresh();
            lastSave = { saveId, revision: written.revision };
            for (const listener of listeners) { try { listener(written.revision); } catch (_) { /* observers must not break saves */ } }
            return { revision: written.revision, config: next, warnings: result.warnings };
        });
    }

    // For the first-start initialization and tests.
    function onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); }
    function invalidate() { statCache = null; }

    return { read, view, forMonitor, revision, mutate, onChange, invalidate, runExclusive, configPath, EMPTY_REVISION };
}

module.exports = { createConfigStore, sha256, EMPTY_REVISION };
