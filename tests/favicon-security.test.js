"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    publicWebUrl, publicAddress, pinnedPublicAddress,
    candidateIconUrls, detectSafeImage, discoverFavicon
} = require("../favicon-fetcher");

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WZ9e1QAAAAASUVORK5CYII=", "base64");
const resolvedPublic = async () => [{ address: "93.184.216.34", family: 4 }];
const ok = (body, type = "image/png") => ({ status: 200, headers: { "content-type": type }, body });

test("favicon URLs accept public HTTP(S) domains, reject local DNS, IPs, ports and credentials", () => {
    assert.equal(publicWebUrl("https://www.aftonbladet.se/some/path?utm=hello").origin, "https://www.aftonbladet.se");
    for (const url of [
        "http://localhost/", "http://printer/", "http://router.local/", "https://nas.internal/",
        "https://homeserver.lan/", "http://a.home.arpa/", "http://a.onion/", "http://test.invalid/",
        "http://127.0.0.1/", "http://10.1.2.3/", "http://169.254.169.254/latest/meta-data/",
        "http://2130706433/", "http://0x7f000001/", "http://[::1]/", "http://[::ffff:127.0.0.1]/",
        "https://example.com:8443/", "http://user:password@example.com/", "file:///etc/passwd",
        "javascript:alert(1)", "https://example.com/?a=1\nX-Unsafe: true", "example.com"
    ]) {
        assert.throws(() => publicWebUrl(url), { name: "FaviconError" }, url);
    }
});

test("DNS protection rejects non-global IPv4/IPv6 addresses and mixed DNS responses", async () => {
    for (const ip of ["127.0.0.1", "10.23.1.1", "172.31.254.1", "192.168.0.1", "169.254.169.254",
        "100.100.100.200", "192.0.2.3", "198.18.0.1", "198.51.100.2", "203.0.113.9", "224.0.0.1",
        "::1", "::ffff:192.168.1.1", "fe80::1", "fd12:3456::1", "2001:db8::1", "2002:c0a8:0101::1"])
        assert.equal(publicAddress(ip), false, `${ip} must be blocked`);
    for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111", "2001:4860:4860::8888"])
        assert.equal(publicAddress(ip), true, `${ip} should be public`);
    await assert.rejects(() => pinnedPublicAddress("good.example.net", async () => [
        { address: "93.184.216.34", family: 4 }, { address: "10.0.0.10", family: 4 }
    ]), { status: 422 });
    await assert.rejects(() => pinnedPublicAddress("good.example.net", async () => [
        { address: "fd00::1234", family: 6 }, { address: "8.8.8.8", family: 4 }
    ]), { status: 422 });
    assert.equal((await pinnedPublicAddress("good.example.net", resolvedPublic)).address, "93.184.216.34");
});

test("favicon discovery uses root page, honors declared PNG, keeps URL query tokens out of outbound requests", async () => {
    const contacted = [];
    const result = await discoverFavicon("https://site.example.net/private/dashboard?token=SECRET", {
        lookup: resolvedPublic,
        transport: async (url, maxBytes, pinned) => {
            contacted.push(url.href);
            assert.equal(pinned.address, "93.184.216.34");
            if (url.pathname === "/") return ok(Buffer.from('<html><link href="https://static.example.net/favicon.png" rel="icon" type="image/png"></html>'), "text/html");
            if (url.pathname === "/favicon.png") return ok(png);
            throw Error(`Unexpected ${url}`);
        }
    });
    assert.equal(result.format, "png");
    assert.deepEqual(result.bytes, png);
    assert.deepEqual(contacted, ["https://site.example.net/", "https://static.example.net/favicon.png"]);
    assert.equal(candidateIconUrls('<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="icon" href="/favicon.png">', new URL("https://site.example.net/"))[0], "https://site.example.net/favicon.png");
});

test("unsafe favicon redirect cannot connect to private IP or host, safe same-origin fallback works", async () => {
    const contacted = [];
    const result = await discoverFavicon("https://site.example.net/", {
        lookup: async host => [{ address: host === "cdn.example.net" ? "93.184.216.34" : "93.184.216.33", family: 4 }],
        transport: async url => {
            contacted.push(url.href);
            if (url.pathname === "/") return ok(Buffer.from('<link rel="icon" href="https://cdn.example.net/logo.png">'), "text/html");
            if (url.hostname === "cdn.example.net") return { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" }, body: Buffer.alloc(0) };
            if (url.pathname === "/favicon.ico") return ok(png);
            throw Error(`Unexpected ${url}`);
        }
    });
    assert.equal(result.format, "png");
    assert.equal(contacted.length, 3);
    assert.ok(!contacted.some(url => url.includes("169.254.")));
});

test("HTML link with rebinding/private DNS answer is blocked before HTTP connection", async () => {
    const contacted = [];
    const result = await discoverFavicon("https://site.example.net/", {
        lookup: async host => [{ address: host === "evil.example.net" ? "127.0.0.1" : "93.184.216.33", family: 4 }],
        transport: async url => {
            contacted.push(url.href);
            if (url.pathname === "/") return ok(Buffer.from('<link rel="icon" href="https://evil.example.net/bad.png">'), "text/html");
            if (url.pathname === "/favicon.ico") return ok(png);
            throw Error(`Unsafe request reached transport: ${url}`);
        }
    });
    assert.equal(result.format, "png");
    assert.deepEqual(contacted, ["https://site.example.net/", "https://site.example.net/favicon.ico"]);
});

test("only dimension-bounded PNG, ICO and WebP are accepted; SVG and HTML are not", () => {
    assert.equal(detectSafeImage(png), "png");
    assert.equal(detectSafeImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
    assert.equal(detectSafeImage(Buffer.from('<html>not a favicon</html>')), null);
    assert.equal(detectSafeImage(Buffer.from([0, 0, 1, 0, 1, 0])), null);
    const oversizePng = Buffer.from(png);
    oversizePng.writeUInt32BE(100000, 16);
    assert.equal(detectSafeImage(oversizePng), null);
    assert.equal(detectSafeImage(Buffer.alloc(130 * 1024)), null);
});
