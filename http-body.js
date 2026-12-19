"use strict";
// Request body reader: collects raw Buffers, enforces a byte limit while streaming and decodes UTF-8 exactly
// once after the whole body has been received. Multi-byte characters that straddle a chunk boundary can
// therefore never be damaged, and invalid UTF-8 is rejected instead of being silently replaced.
const MAX_JSON_BYTES = 1024 * 1024;

function httpError(status, message, code) {
    const error = new Error(message);
    error.status = status;
    if (code) error.code = code;
    return error;
}

function readBody(req, limit = MAX_JSON_BYTES) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        let settled = false;
        const declared = Number(req.headers["content-length"]);
        const cleanup = () => { req.off("data", onData); req.off("end", onEnd); req.off("error", onError); req.off("aborted", onAborted); req.off("close", onClose); };
        const fail = error => { if (settled) return; settled = true; cleanup(); reject(error); };
        const onData = chunk => {
            if (settled) return;
            size += chunk.length;
            if (size > limit) {
                // Keep the connection usable: discard the rest of the upload and let the caller send a clean 413.
                chunks.length = 0;
                fail(httpError(413, "Request body is too large.", "body_too_large"));
                req.resume();
                return;
            }
            chunks.push(chunk);
        };
        const onEnd = () => { if (settled) return; settled = true; cleanup(); resolve(Buffer.concat(chunks, size)); };
        const onError = error => fail(httpError(400, `Request aborted: ${error.message}`, "request_aborted"));
        const onAborted = () => fail(httpError(400, "Request aborted.", "request_aborted"));
        const onClose = () => { if (!settled && !req.complete) fail(httpError(400, "Request aborted.", "request_aborted")); };
        if (Number.isFinite(declared) && declared > limit) {
            fail(httpError(413, "Request body is too large.", "body_too_large"));
            req.resume();
            return;
        }
        req.on("data", onData); req.on("end", onEnd); req.on("error", onError); req.on("aborted", onAborted); req.on("close", onClose);
    });
}

function decodeUtf8Strict(buffer) {
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(buffer); }
    catch (_) { throw httpError(400, "Request body is not valid UTF-8.", "invalid_utf8"); }
}

async function readJsonBody(req, limit = MAX_JSON_BYTES) {
    const buffer = await readBody(req, limit);
    if (!buffer.length) return {};
    const text = decodeUtf8Strict(buffer);
    try { return JSON.parse(text); }
    catch (_) { throw httpError(400, "Invalid JSON.", "invalid_json"); }
}

module.exports = { readBody, readJsonBody, decodeUtf8Strict, httpError, MAX_JSON_BYTES };
