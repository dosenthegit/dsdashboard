"use strict";
// Server-Sent Events hub with global and per-client limits and write back-pressure handling.
// A slow receiver never accumulates unbounded data: events are skipped while its socket buffer is full and the
// stream is closed when it stays blocked or its buffer grows beyond the limit. Clients keep polling as fallback.
function createStreamHub(options = {}) {
    const maxStreams = options.maxStreams ?? 50;
    const maxPerKey = options.maxPerKey ?? 5;
    const maxBufferBytes = options.maxBufferBytes ?? 64 * 1024;
    const stallMs = options.stallMs ?? 30000;
    const now = options.now || Date.now;
    const streams = new Set();

    function remove(entry) { streams.delete(entry); }
    function close(entry, reason) {
        if (!streams.has(entry)) return;
        streams.delete(entry);
        try { entry.res.end(); } catch (_) { /* socket gone */ }
        setTimeout(() => { try { if (!entry.res.destroyed) entry.res.destroy(); } catch (_) { /* gone */ } }, 1000).unref?.();
        entry.closedReason = reason;
    }

    // Returns { ok:true } or { ok:false, status, reason }.
    function open(req, res, meta = {}) {
        if (streams.size >= maxStreams) return { ok: false, status: 503, reason: "Too many live connections" };
        const key = meta.key || "anonymous";
        let same = 0;
        for (const entry of streams) if (entry.key === key) same++;
        if (same >= maxPerKey) return { ok: false, status: 429, reason: "Too many live connections for this client" };
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "Connection": "keep-alive", "X-Accel-Buffering": "no" });
        const entry = { res, key, sessionId: meta.sessionId || null, blockedSince: null, closedReason: null };
        res.write("retry: 10000\n\n");
        streams.add(entry);
        res.on("drain", () => { entry.blockedSince = null; });
        const gone = () => remove(entry);
        req.on("close", gone);
        res.on("close", gone);
        res.on("error", gone);
        return { ok: true, entry };
    }

    function send(text) {
        const t = now();
        for (const entry of [...streams]) {
            const { res } = entry;
            if (res.destroyed || res.writableEnded) { streams.delete(entry); continue; }
            if (res.writableLength > maxBufferBytes) { close(entry, "buffer"); continue; }
            if (entry.blockedSince !== null) {
                if (t - entry.blockedSince > stallMs) close(entry, "stalled");
                continue; // skip: the receiver has not drained the previous event yet
            }
            let ok = true;
            try { ok = res.write(text); } catch (_) { close(entry, "error"); continue; }
            if (!ok) entry.blockedSince = t;
        }
    }
    function closeWhere(predicate, reason = "closed") { for (const entry of [...streams]) if (predicate(entry)) close(entry, reason); }
    function closeAll(reason = "shutdown") { closeWhere(() => true, reason); }
    return { open, send, closeWhere, closeAll, count: () => streams.size, _streams: streams };
}
module.exports = { createStreamHub };
