"use strict";
// Dependency-free accessibility checks of the real UI in headless Chromium (F12). Not a replacement for a manual
// screen-reader review, but it fails on the classes of defects that can be detected mechanically:
//  - controls without an accessible name, duplicate ids, missing page language/title/landmarks
//  - keyboard: every control reachable (no positive tabindex), visible focus indicator, modal focus handling + Escape
//  - status is never conveyed by colour alone (text label next to every status dot)
//  - text contrast (WCAG AA 4.5:1, 3:1 for large text) of the real computed colours in dark and light theme
//  - drag & drop has a keyboard alternative ("Section" select in the host editor)
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = async () => { const s = net.createServer(); await new Promise(r => s.listen(0, "127.0.0.1", r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };
async function waitUntil(fn, msg, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (_) { /* not ready */ } await sleep(80); } throw new Error(`Timed out: ${msg}`); }
function chromeBinary() {
    const choices = [process.env.CHROME_PATH, "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/opt/google/chrome/chrome"].filter(Boolean);
    const found = choices.find(p => fs.existsSync(p));
    if (!found) { try { return require("node:child_process").execSync("command -v chrome || command -v google-chrome-for-testing || true", { encoding: "utf8" }).trim() || null; } catch (_) { return null; } }
    return found;
}
class Cdp {
    constructor(ws) { this.ws = ws; this.id = 0; this.inflight = new Map(); }
    async connect() {
        await new Promise((resolve, reject) => { this.ws.addEventListener("open", resolve, { once: true }); this.ws.addEventListener("error", reject, { once: true }); });
        this.ws.addEventListener("message", event => { const m = JSON.parse(event.data); const d = m.id && this.inflight.get(m.id); if (!d) return; this.inflight.delete(m.id); m.error ? d.reject(new Error(JSON.stringify(m.error))) : d.resolve(m.result); });
    }
    call(method, params = {}) { const id = ++this.id; return new Promise((resolve, reject) => { this.inflight.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
    async eval(js) { const r = await this.call("Runtime.evaluate", { expression: js, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(`Browser expression failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`); return r.result.value; }
    async key(key, code, extra = {}) { for (const type of ["keyDown", "keyUp"]) await this.call("Input.dispatchKeyEvent", { type, key, code: code || key, windowsVirtualKeyCode: extra.vk || 0, ...extra }); }
}

// Runs inside the page: returns a list of problems.
const AUDIT = `(() => {
  const problems = [];
  const text = el => (el.textContent || '').trim();
  const name = el => (el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') && [...el.getAttribute('aria-labelledby').split(' ')].map(id => document.getElementById(id)?.textContent || '').join(' ')) || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')?.textContent) || el.closest('label')?.textContent || el.getAttribute('title') || el.getAttribute('placeholder') || text(el) || el.querySelector('img[alt]')?.getAttribute('alt') || '').trim();
  const visible = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [tabindex]').forEach(el => {
    if (!visible(el)) return;
    if (!name(el)) problems.push('No accessible name: ' + el.outerHTML.slice(0, 140));
    const ti = el.getAttribute('tabindex'); if (ti !== null && Number(ti) > 0) problems.push('Positive tabindex: ' + el.outerHTML.slice(0, 100));
  });
  const ids = new Map(); document.querySelectorAll('[id]').forEach(el => ids.set(el.id, (ids.get(el.id) || 0) + 1));
  for (const [id, n] of ids) if (n > 1) problems.push('Duplicate id: ' + id);
  if (!document.documentElement.lang) problems.push('<html lang> missing');
  if (!document.title.trim()) problems.push('Page title missing');
  if (!document.querySelector('main, [role=main]')) problems.push('No main landmark');
  if (![...document.querySelectorAll('h1')].length) problems.push('No h1');
  document.querySelectorAll('img').forEach(img => { if (visible(img) && !img.hasAttribute('alt')) problems.push('img without alt: ' + img.outerHTML.slice(0, 100)); });
  return problems;
})()`;

const CONTRAST = `(() => {
  const parse = c => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(',').map(x => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
  const background = el => { const stack = []; for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; } } let base = { r: 255, g: 255, b: 255, a: 1 }; if (!stack.length || stack[stack.length - 1].a < 1) { const body = parse(getComputedStyle(document.body).backgroundColor); if (body && body.a > 0) base = body; else base = { r: 15, g: 23, b: 42, a: 1 }; } for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base); return base; };
  const results = [];
  const seen = new Set();
  document.querySelectorAll('h1,h2,h3,p,label,button,a,span,small,.card-title,.card-description,.status,.status span,th,td,li,div').forEach(el => {
    if (![...el.childNodes].some(n => n.nodeType === 3 && /[\\p{L}\\p{N}]/u.test(n.textContent) && !/^\\s*\\p{Extended_Pictographic}/u.test(n.textContent))) return;
    if (el.closest('[aria-hidden=true], .search-engine-icon, [class*="-icon"], .card-icon')) return;   // decorative glyphs and brand logos carry no information that is not also in text
    const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return;
    const s = getComputedStyle(el); if (s.visibility === 'hidden' || s.display === 'none' || parseFloat(s.opacity) === 0) return;
    const fg = parse(s.color); if (!fg) return;
    const bg = background(el); const f = over(fg, bg);
    const l1 = lum(f), l2 = lum(bg); const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = parseFloat(s.fontSize); const bold = parseInt(s.fontWeight, 10) >= 700; const large = size >= 24 || (size >= 18.66 && bold);
    const need = large ? 3 : 4.5;
    const key = s.color + '|' + JSON.stringify(bg) + '|' + size; if (seen.has(key)) return; seen.add(key);
    if (ratio < need) results.push({ ratio: Math.round(ratio * 100) / 100, need, text: (el.textContent || '').trim().slice(0, 40), cls: el.className && el.className.toString().slice(0, 40), color: s.color, bg: 'rgb(' + Math.round(bg.r) + ',' + Math.round(bg.g) + ',' + Math.round(bg.b) + ')' });
  });
  return results;
})()`;

async function main() {
    const chromePath = chromeBinary();
    if (!chromePath) { console.log("SKIPPED: no Chrome/Chromium found (set CHROME_PATH). The accessibility check was NOT run."); process.exit(process.env.A11Y_REQUIRED ? 1 : 0); }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsdashboard-a11y-"));
    const site = path.join(tmp, "site"), data = path.join(tmp, "data"), profile = path.join(tmp, "profile");
    fs.mkdirSync(site, { recursive: true });
    const items = [
        { id: "proxmox", name: "Proxmox VE", icon: "🖥️", url: "https://example.com", checkType: "http" },
        { id: "docker", name: "Docker", icon: "🐳", url: "https://example.org" },
        { id: "nas", name: "Synology NAS", icon: "🗄️", url: "192.0.2.10" },
        { id: "slow", name: "Slow", icon: "⏱️", url: "192.0.2.11" },
        { id: "maint", name: "Maintenance", icon: "🛠️", url: "192.0.2.12", maintenance: true }
    ];
    fs.writeFileSync(path.join(site, "config.json"), JSON.stringify({ sections: [{ id: "infra", title: "Infrastructure", icon: "🖥️", color: "blue", items }, { id: "other", title: "Other", icon: "📦", color: "green", items: [] }] }));
    const states = { proxmox: "online", docker: "offline", nas: "unknown", slow: "warning", maint: "maintenance" };
    fs.writeFileSync(path.join(site, "status.json"), JSON.stringify({ _meta: { checkedAt: new Date().toISOString() }, _details: Object.fromEntries(items.map(i => [i.id, { state: states[i.id], responseMs: 40, message: "x", checkedAt: new Date().toISOString() }])) }));
    const appPort = await freePort(), chromePort = await freePort();
    const app = spawn(process.execPath, ["server.js"], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, PORT: String(appPort), DATA_DIR: data, SITE_DIR: site, PUBLIC_DIR: path.resolve(__dirname, "../site"), DASHBOARD_ADMIN_PASSWORD: "integration-test-password-12345", STATUS_INTERVAL: "0", DASHBOARD_SCRYPT_LOG2_N: "14" }, stdio: "ignore" });
    const chrome = spawn(chromePath, ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run", `--user-data-dir=${profile}`, `--remote-debugging-port=${chromePort}`, "--window-size=1280,900", "about:blank"], { stdio: "ignore" });
    let cdp;
    const failures = [];
    const check = (label, problems) => { if (problems.length) { failures.push(label); console.error(`✗ ${label}`); problems.forEach(p => console.error("   - " + (typeof p === "string" ? p : JSON.stringify(p)))); } else console.log(`✓ ${label}`); };
    try {
        const url = `http://127.0.0.1:${appPort}`;
        await waitUntil(async () => (await fetch(url + "/api/health")).ok, "server");
        const page = await waitUntil(async () => (await (await fetch(`http://127.0.0.1:${chromePort}/json/list`)).json()).find(p => p.type === "page" && p.webSocketDebuggerUrl), "devtools");
        cdp = new Cdp(new WebSocket(page.webSocketDebuggerUrl)); await cdp.connect();
        await cdp.call("Runtime.enable"); await cdp.call("Page.enable");
        await cdp.call("Page.navigate", { url });
        await waitUntil(() => cdp.eval(`document.querySelectorAll('.service-card').length === 5`), "render");

        check("Structure, names and ids (view mode)", await cdp.eval(AUDIT));
        // status is not colour-only
        check("Every service card states its status in text", await cdp.eval(`[...document.querySelectorAll('.service-card')].filter(c => !/online|offline|warning|unknown|maintenance|degraded|down|up/i.test(c.querySelector('.status')?.textContent || '')).map(c => 'Card without status text: ' + c.textContent.slice(0, 40))`));
        for (const theme of ["dark", "light"]) {
            await cdp.eval(`document.body.classList.toggle('light-theme', '${theme}' === 'light')`);
            await sleep(150);
            check(`Text contrast, ${theme} theme`, await cdp.eval(CONTRAST));
        }
        // Keyboard: Tab reaches the search field and cards/buttons; focus indicator is visible
        await cdp.eval(`document.body.focus()`);
        const focusIssues = [];
        for (let i = 0; i < 12; i++) {
            await cdp.key("Tab", "Tab", { vk: 9 });
            const f = await cdp.eval(`(() => { const e = document.activeElement; if (!e || e === document.body) return null; const s = getComputedStyle(e); return { tag: e.tagName + (e.id ? '#' + e.id : ''), outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0, shadow: s.boxShadow !== 'none', border: s.borderTopColor }; })()`);
            if (f && !f.outline && !f.shadow) focusIssues.push(`No visible focus indicator on ${f.tag}`);
        }
        check("Visible focus indicator while tabbing", focusIssues);
        // Edit mode, host editor modal
        await cdp.eval(`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:'integration-test-password-12345'})}).then(()=>0)`);
        await cdp.call("Page.reload", { ignoreCache: true });
        await waitUntil(() => cdp.eval(`document.querySelectorAll('.service-card').length === 5`), "render after login");
        await cdp.eval(`(document.querySelector('#editModeButton, [data-action=edit], #editToggle') || [...document.querySelectorAll('button')].find(b => /edit mode|edit/i.test(b.textContent)))?.click()`);
        await waitUntil(() => cdp.eval(`document.body.classList.contains('edit-mode')`), "edit mode");
        check("Structure, names and ids (edit mode)", await cdp.eval(AUDIT));
        const opened = await cdp.eval(`(() => { const b = [...document.querySelectorAll('button')].find(x => /edit host|^✏|edit$/i.test((x.getAttribute('aria-label') || x.textContent).trim()) && x.closest('.service-card')); if (!b) return false; b.click(); return true; })()`);
        check("Host editor can be opened from the keyboard-reachable edit button", opened ? [] : ["No edit button found on a service card"]);
        if (opened) {
            await waitUntil(() => cdp.eval(`!document.querySelector('#modalOverlay').classList.contains('hidden')`), "modal");
            check("Structure, names and ids (host editor)", await cdp.eval(AUDIT));
            check("Drag & drop alternative: host editor has a Section select listing all sections", await cdp.eval(`(() => { const s = document.querySelector('#hostSection'); if (!s) return ['#hostSection missing']; const labels = document.querySelector('label[for=hostSection]'); const out = []; if (!labels) out.push('hostSection has no label'); if (s.options.length < 2) out.push('fewer than 2 sections listed'); return out; })()`));
            check("Modal: focus moves into the dialog", await cdp.eval(`(() => { const o = document.querySelector('#modalOverlay'); return o.contains(document.activeElement) ? [] : ['Focus stayed outside the open modal: ' + String(document.activeElement && document.activeElement.tagName)]; })()`));
            await cdp.key("Escape", "Escape", { vk: 27 });
            await sleep(200);
            check("Modal closes with Escape", await cdp.eval(`document.querySelector('#modalOverlay').classList.contains('hidden') ? [] : ['Escape did not close the modal']`));
        }
        check("Notifications are announced (aria-live region exists)", await cdp.eval(`document.querySelector('[aria-live], [role=status], [role=alert]') ? [] : ['no live region for notifications']`));
    } finally {
        try { cdp?.ws.close(); } catch (_) { /* ignore */ }
        chrome.kill(); app.kill("SIGTERM");
        await sleep(200); fs.rmSync(tmp, { recursive: true, force: true });
    }
    if (failures.length) { console.error(`\nAccessibility check FAILED (${failures.length} group(s)).`); process.exit(1); }
    console.log("\nAccessibility check passed.");
}
main().catch(error => { console.error(error); process.exit(1); });
