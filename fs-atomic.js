"use strict";
// Crash-safe file replacement used for every persistent JSON file.
//
// Sequence: unique temp file in the SAME directory (exclusive create, restrictive mode from the start)
// -> write -> fsync(file) -> fchmod(mode) -> rename over the target -> fsync(directory).
// Everything before the rename can fail and is rolled back (the temp file is removed, the target is
// untouched). Errors after the rename (directory fsync) do not undo the commit and are only reported
// through the returned `warnings`, so a save is never reported as failed after it actually happened.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

// Filesystems without POSIX permissions/fsync support (some SMB/CIFS, exFAT, FUSE mounts) report these.
const UNSUPPORTED = new Set(["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EINVAL", "EPERM", "EISDIR"]);

function uniqueTempPath(file) {
    return `${file}.tmp-${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(6).toString("hex")}`;
}

function writeFileAtomic(file, data, options = {}) {
    const mode = options.mode ?? 0o600;
    const fsync = options.fsync !== false;
    const warnings = [];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = uniqueTempPath(file);
    let fd = null;
    let renamed = false;
    try {
        fd = fs.openSync(tmp, "wx", mode);
        const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
        let offset = 0;
        while (offset < buffer.length) offset += fs.writeSync(fd, buffer, offset, buffer.length - offset);
        if (fsync) {
            try { fs.fsyncSync(fd); }
            catch (error) {
                // Only "not supported" is tolerated; EIO/ENOSPC/EDQUOT are real failures and abort the save.
                if (!UNSUPPORTED.has(error.code)) throw error;
                warnings.push(`fsync unsupported (${error.code})`);
            }
        }
        // Permissions are applied BEFORE the commit so a failure can never be reported after the fact.
        try { fs.fchmodSync(fd, mode); }
        catch (error) {
            if (!UNSUPPORTED.has(error.code)) throw error;
            warnings.push(`chmod unsupported (${error.code})`);
        }
        fs.closeSync(fd); fd = null;
        fs.renameSync(tmp, file);
        renamed = true;
    } finally {
        if (fd !== null) { try { fs.closeSync(fd); } catch (_) { /* already failing */ } }
        if (!renamed) { try { fs.unlinkSync(tmp); } catch (_) { /* never created or already gone */ } }
    }
    if (fsync) {
        let dirFd = null;
        try {
            dirFd = fs.openSync(path.dirname(file), "r");
            fs.fsyncSync(dirFd);
        } catch (error) {
            // The commit already happened; a failing directory sync is only a durability warning.
            warnings.push(`directory fsync skipped (${error.code || error.message})`);
        } finally { if (dirFd !== null) { try { fs.closeSync(dirFd); } catch (_) { /* ignore */ } } }
    }
    return { warnings };
}

function writeJsonAtomic(file, value, options = {}) {
    return writeFileAtomic(file, JSON.stringify(value, null, options.compact ? 0 : 2), options);
}

// Remove temp files left behind by an earlier crash (older than one minute, our naming scheme only).
function cleanupStaleTemps(dir, baseNames, maxAgeMs = 60000) {
    let removed = 0;
    let entries;
    try { entries = fs.readdirSync(dir); } catch (_) { return 0; }
    for (const name of entries) {
        if (!baseNames.some(base => name.startsWith(`${base}.tmp-`))) continue;
        try {
            const full = path.join(dir, name);
            if (Date.now() - fs.statSync(full).mtimeMs > maxAgeMs) { fs.unlinkSync(full); removed++; }
        } catch (_) { /* concurrent cleanup */ }
    }
    return removed;
}

module.exports = { writeFileAtomic, writeJsonAtomic, cleanupStaleTemps, uniqueTempPath };
