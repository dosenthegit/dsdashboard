"use strict";
// Browser UI test that runs entirely inside a blank Chrome document; useful when
// corporate Chrome policies forbid navigating to 127.0.0.1/localhost.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const { Cdp, chromeBinary, freePort, waitUntil, sleep } = require("./browser-smoke");

async function main() {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "dsdashboard-ui-offline-"));
    const port = await freePort();
    const browser = spawn(chromeBinary(), ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run", `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });
    let cdp;
    try {
        const page = await waitUntil(async () => {
            const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
            return pages.find(p => p.type === "page" && p.webSocketDebuggerUrl);
        }, "offline browser start");
        cdp = new Cdp(new WebSocket(page.webSocketDebuggerUrl));
        await cdp.connect();
        await cdp.call("Runtime.enable");
        await cdp.call("Page.enable");
        const frame = (await cdp.call("Page.getFrameTree")).frameTree.frame.id;
        const root = path.resolve(__dirname, "..");
        let html = fs.readFileSync(path.join(root, "site/index.html"), "utf8");
        html = html.replace('<link rel="stylesheet" href="style.css">', "").replace('<script src="app.js"></script>', "");
        await cdp.call("Page.setDocumentContent", { frameId: frame, html });
        // Include the real stylesheet so flex wrapping and pixel-accurate resizing are tested.
        await cdp.call("Emulation.setDeviceMetricsOverride", { width: 1520, height: 1100, deviceScaleFactor: 1, mobile: false });
        const styleText = fs.readFileSync(path.join(root, "site/style.css"), "utf8");
        await cdp.eval(`(() => { const style = document.createElement('style'); style.textContent = ${JSON.stringify(styleText)}; document.head.appendChild(style); })()`);
        const mock = String.raw`(() => {
            const data = new Map();
            Object.defineProperty(window, 'localStorage', { configurable: true, value: {
                getItem: k => data.get(k) ?? null,
                setItem: (k,v) => { data.set(k,String(v)); },
                removeItem: k => data.delete(k)
            }});
            window.__mockApi = {
                authenticated: false, privateView: false, csrfToken: 'example-csrf',
                config: { sections: [{ id: 'servers', title: 'Servers', icon: '🖥️', color: 'blue', items: [
                    { id:'proxmox', name:'Proxmox VE', url:'https://example.com', icon:'di:proxmox', checkType:'http', tlsWarnDays: 30 },
                    { id:'docker', name:'Docker', url:'https://example.org', icon:'🐳', checkType:'http', tlsWarnDays: 30 }
                ] }] },
                status: { _meta: {checkedAt:new Date().toISOString()}, _details: {
                    proxmox: {state:'online',responseMs:52,message:'HTTP 200'},
                    docker: {state:'offline',responseMs:81,message:'HTTP 503'}
                } },
                history: {proxmox: {'24h':{samples:4,uptime:100,avgResponseMs:52},'7d':{samples:4,uptime:100,avgResponseMs:52},'30d':{samples:4,uptime:100,avgResponseMs:52},hourly:[]}}
            };
            window.fetch = async (url, opts = {}) => {
                const m = window.__mockApi;
                const pathname = String(url).split('?')[0];
                let body = {}; let status = 200;
                if (pathname === '/api/session') body = {authenticated:m.authenticated,privateView:m.privateView,csrfToken:m.authenticated?m.csrfToken:null};
                else if (pathname === '/api/config') body = {config:m.config};
                else if (pathname === '/api/status') body = {status:m.status};
                else if (pathname === '/api/history') body = {history:m.history};
                else if (pathname === '/api/security' && opts.method === 'POST') {
                    m.privateView=JSON.parse(opts.body).privateView; body={privateView:m.privateView,sessionTimeoutMinutes:30};
                } else if (pathname === '/api/security') body={privateView:m.privateView,sessionTimeoutMinutes:30};
                else if (pathname === '/api/backups') body={backups:[],retentionLimit:100};
                else if (pathname === '/api/login') {m.authenticated=true;body={csrfToken:m.csrfToken,authenticated:true};}
                else if (pathname === '/api/logout') {m.authenticated=false;body={success:true};}
                else if (pathname === '/api/save-config') {m.config=JSON.parse(opts.body);body={config:m.config,success:true};}
                else if (pathname === '/api/icon-catalog') body={icons:Array.from({length:130},(_,i)=>'icon-'+i),formats:{}};
                else {body={error:'Unknown mock route '+pathname};status=404;}
                return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
            };
        })();`;
        await cdp.eval(mock);
        const appScript = fs.readFileSync(path.join(root, "site/app.js"), "utf8");
        await cdp.call("Runtime.evaluate", { expression: appScript, awaitPromise: false });
        await cdp.eval(`document.dispatchEvent(new Event('DOMContentLoaded'))`);
        await waitUntil(async () => cdp.eval(`document.querySelector('#servicesCount')?.textContent === '2' && document.querySelectorAll('.service-card').length === 2`), "offline initial rendering");
        await cdp.eval(`document.querySelector('#serviceSearch').value='docker';document.querySelector('#serviceSearch').dispatchEvent(new Event('input'))`);
        assert.equal(await cdp.eval(`document.querySelectorAll('.service-card').length`),1);
        await cdp.eval(`document.querySelector('#serviceSearch').value='';document.querySelector('#serviceSearch').dispatchEvent(new Event('input'))`);
        await cdp.eval(`document.querySelector('.service-card-actions button[title="Health history"]').click()`);
        assert.equal(await cdp.eval(`document.querySelector('.history-modal')?.textContent.includes('24h:')`),true);
        await cdp.eval(`document.querySelector('.history-modal button').click()`);
        // Capture the actual view-mode layout before entering Edit Mode.
        const initialViewLayout = await cdp.eval(`(() => {
            const r = document.querySelector('#dashboard').getBoundingClientRect();
            return {left:r.left, width:r.width};
        })()`);
        await cdp.eval(`document.querySelector('#editModeButton').click()`);
        await waitUntil(async () => cdp.eval(`!!document.querySelector('#loginForm')`), "offline login form");
        await cdp.eval(`document.querySelector('#adminPassword').value='dummy';document.querySelector('#loginForm').requestSubmit()`);
        await waitUntil(async () => cdp.eval(`document.body.classList.contains('edit-mode') && !!document.querySelector('#newHostCheckPort')`), "offline edit mode");
        // The editor must NOT reserve a side column or resize the dashboard.
        const initialEditLayout = await cdp.eval(`(() => {
            const dashboard = document.querySelector('#dashboard').getBoundingClientRect();
            const sidebar = document.querySelector('#editSidebar');
            const panel = sidebar.getBoundingClientRect();
            return {left:dashboard.left,width:dashboard.width,position:getComputedStyle(sidebar).position,
                panelRight:panel.right,viewport:innerWidth, panelVisible:panel.width>0};
        })()`);
        assert.ok(Math.abs(initialViewLayout.width-initialEditLayout.width)<0.5, JSON.stringify({initialViewLayout,initialEditLayout}));
        assert.ok(Math.abs(initialViewLayout.left-initialEditLayout.left)<0.5);
        assert.equal(initialEditLayout.position,'fixed');
        assert.equal(initialEditLayout.panelVisible,false);
        await cdp.eval(`document.querySelector('#editSidebarToggle').click()`);
        const centeredPanel = await cdp.eval(`(() => { const r=document.querySelector('#editSidebar').getBoundingClientRect(); return {cx:(r.left+r.right)/2,cy:(r.top+r.bottom)/2,w:r.width,h:r.height,screenX:document.documentElement.clientWidth/2,screenY:innerHeight/2,backdrop:!document.querySelector('#editorBackdrop').classList.contains('hidden')};})()`);
        assert.ok(Math.abs(centeredPanel.cx-centeredPanel.screenX)<1 && Math.abs(centeredPanel.cy-centeredPanel.screenY)<1, JSON.stringify(centeredPanel));
        assert.equal(centeredPanel.backdrop,true);
        if (process.env.DASHBOARD_DIALOG_SCREENSHOT) {
            const shot=await cdp.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
            fs.writeFileSync(process.env.DASHBOARD_DIALOG_SCREENSHOT,Buffer.from(shot.data,'base64'));
        }
        assert.equal(await cdp.eval(`document.querySelector('[data-editor-tab=host]').getAttribute('aria-selected')`),'true');
        assert.ok(initialEditLayout.panelRight<=initialEditLayout.viewport);
        // A drawer may be hidden/reopened without shrinking the dashboard or losing input.
        await cdp.eval(`document.querySelector('#newHostName').value='Draft service'; document.querySelector('.editor-drawer-header button').click()`);
        assert.equal(await cdp.eval(`document.querySelector('#editSidebar').classList.contains('hidden')`),true);
        assert.equal(await cdp.eval(`document.querySelector('#editSidebarToggle').classList.contains('hidden')`),false);
        await cdp.eval(`document.querySelector('#editSidebarToggle').click()`);
        assert.equal(await cdp.eval(`document.querySelector('#newHostName').value`),'Draft service');
        // Editor tabs switch panels without losing drafts, and backdrop closes it.
        await cdp.eval(`document.querySelector('[data-editor-tab=new-section]').click()`);
        assert.equal(await cdp.eval(`document.querySelector('#editorPanel-new-section').classList.contains('hidden')`),false);
        assert.equal(await cdp.eval(`document.querySelector('#editorPanel-host').classList.contains('hidden')`),true);
        await cdp.eval(`document.querySelector('[data-editor-tab=host]').click()`);
        assert.equal(await cdp.eval(`document.querySelector('#newHostName').value`),'Draft service');
        await cdp.eval(`document.querySelector('#editorBackdrop').click()`);
        assert.equal(await cdp.eval(`document.querySelector('#editSidebar').classList.contains('hidden')`),true);
        await cdp.eval(`document.querySelector('.card-top-tools button[title="Edit host"]').click()`);
        await waitUntil(async () => cdp.eval(`!!document.querySelector('#editHostForm') && !!document.querySelector('.icon-browser-grid')`), "offline edit modal");
        await cdp.eval(`document.querySelector('#hostCheckType').value='tcp';document.querySelector('#hostCheckPort').value='8443';document.querySelector('#editHostForm').requestSubmit()`);
        await waitUntil(async () => cdp.eval(`document.querySelector('#modalOverlay').classList.contains('hidden')`), "offline save form");
        assert.equal(await cdp.eval(`window.__mockApi.config.sections[0].items[0].checkPort`),8443);
        // Bookmark drag/drop must be unavailable in view mode and only active after login.
        await cdp.eval(`document.querySelector('#toolbarExitButton').click()`);
        assert.equal(await cdp.eval(`document.querySelector('.bookmark-drop-zone') === null`), true);
        await cdp.eval(`document.querySelector('#editModeButton').click()`);
        await waitUntil(async () => cdp.eval(`document.body.classList.contains('edit-mode')`), "return to edit mode");
        assert.equal(await cdp.eval(`document.querySelectorAll('.bookmark-drop-zone').length`), 1);

        // Chrome/Edge: URI list + HTML link title, dropped on a card (bubbles to section).
        await cdp.eval(String.raw`(() => {
            const transfer = new DataTransfer();
            transfer.setData('text/uri-list', 'https://admin.example.net/ui');
            transfer.setData('text/html', '<a href="https://admin.example.net/ui">My Router</a>');
            const card = document.querySelector('.service-card');
            card.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
            card.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        })()`);
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkHostForm #bookmarkHostName')?.value`), 'My Router');
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkHostForm #bookmarkHostUrl')?.value`), 'https://admin.example.net/ui');
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkSectionIndex')?.value`), '0');
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkDuplicateWarning') === null`), true);
        await cdp.eval(`document.querySelector('#bookmarkHostForm').requestSubmit()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[0].items.length === 3 && document.querySelector('#modalOverlay').classList.contains('hidden')`), "bookmark saved");
        assert.equal(await cdp.eval(`window.__mockApi.config.sections[0].items[2].url`), 'https://admin.example.net/ui');

        // Firefox: text/x-moz-url, including its bookmark title. Duplicates require opt-in.
        await cdp.eval(String.raw`(() => {
            const transfer = new DataTransfer();
            transfer.setData('text/x-moz-url', 'https://admin.example.net/ui\nSecond Router');
            document.querySelector('.dashboard-section').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        })()`);
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkHostForm #bookmarkHostName')?.value`), 'Second Router');
        assert.equal(await cdp.eval(`document.querySelector('.bookmark-duplicate-warning')?.hidden`), false);
        await cdp.eval(`document.querySelector('#bookmarkHostForm').requestSubmit()`);
        assert.equal(await cdp.eval(`window.__mockApi.config.sections[0].items.length`), 3);
        await cdp.eval(`document.querySelector('#bookmarkAllowDuplicate').checked=true; document.querySelector('#bookmarkHostForm').requestSubmit()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[0].items.length === 4 && document.querySelector('#modalOverlay').classList.contains('hidden')`), "confirmed duplicate saved");

        // Bad schemes and embedded credentials are rejected without opening an import modal.
        for (const href of ['javascript:alert(1)', 'https://user:secret@example.net/']) {
            await cdp.eval(`(() => {
                const transfer = new DataTransfer();
                transfer.setData('text/uri-list', ${JSON.stringify(href)});
                document.querySelector('.dashboard-section').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
            })()`);
            assert.equal(await cdp.eval(`document.querySelector('#bookmarkHostForm') === null`), true);
            assert.equal(await cdp.eval(`window.__mockApi.config.sections[0].items.length`), 4);
        }

        // Internal host move must continue to work and must not open bookmark import.
        await cdp.eval(String.raw`(() => {
            const transfer = new DataTransfer();
            const handle = document.querySelector('.service-card[data-item-index="0"] .card-drag-handle');
            handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }));
            document.querySelector('.services-grid').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
            handle.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        })()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[0].items[3].id === 'proxmox'`), "internal host reorder");
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkHostForm') === null`), true);

        // Explicit section targeting and plain-text links without supplied titles.
        await cdp.eval(`(() => {
            const field = document.querySelector('#sideNewSectionTitle');
            field.value = 'Network';
            field.closest('form').requestSubmit();
        })()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections.length === 2 && document.querySelectorAll('.bookmark-drop-zone').length === 2`), "second section created");
        await cdp.eval(String.raw`(() => {
            const transfer = new DataTransfer();
            transfer.setData('text/plain', 'https://network.example.net/console');
            const second = document.querySelectorAll('.dashboard-section')[1];
            second.dispatchEvent(new DragEvent('dragover', {bubbles:true,cancelable:true,dataTransfer:transfer}));
            second.dispatchEvent(new DragEvent('drop', {bubbles:true,cancelable:true,dataTransfer:transfer}));
        })()`);
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkSectionIndex')?.value`), '1');
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkHostName')?.value`), 'Network');
        await cdp.eval(`document.querySelector('#bookmarkHostForm').requestSubmit()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[1].items.length === 1 && document.querySelector('#modalOverlay').classList.contains('hidden')`), "bookmark saved to targeted section");
        assert.equal(await cdp.eval(`window.__mockApi.config.sections[1].items[0].url`), 'https://network.example.net/console');

        // Existing section reordering must still use the internal drag type.
        await cdp.eval(String.raw`(() => {
            const transfer = new DataTransfer();
            const sections = document.querySelectorAll('.dashboard-section');
            const handle = sections[1].querySelector('.section-heading .drag-handle');
            handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }));
            sections[0].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
            handle.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        })()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[0].title === 'Network'`), "internal section reorder");
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkHostForm') === null`), true);

        // Resize regression: old configs start at 100% and handles exist only in Edit Mode.
        assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('#dashboard')).display`), 'flex');
        assert.equal(await cdp.eval(`document.querySelectorAll('.section-resize-handle').length`), 2);
        assert.deepEqual(await cdp.eval(`Array.from(document.querySelectorAll('.dashboard-section')).map(section => Number(section.querySelector('.section-resize-handle').getAttribute('aria-valuenow')))`), [100,100]);

        // Precise custom widths in section editor must share a row without preset grid steps.
        await cdp.eval(`document.querySelector('.dashboard-section .section-actions button').click()`);
        assert.equal(await cdp.eval(`document.querySelector('#sectionWidthPercent')?.value`), '100');
        await cdp.eval(`document.querySelector('#sectionWidthPercent').value='49.37'; document.querySelector('#sectionForm').requestSubmit()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[0].widthPercent === 49.37`), 'fractional width of first section saved');
        await cdp.eval(`document.querySelectorAll('.dashboard-section')[1].querySelector('.section-actions button').click()`);
        await cdp.eval(`document.querySelector('#sectionWidthPercent').value='50.63'; document.querySelector('#sectionForm').requestSubmit()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[1].widthPercent === 50.63`), 'fractional width of second section saved');
        // Clicking Add Host opens the centered editor, already focused on that section.
        await cdp.eval(`document.querySelectorAll('.dashboard-section')[1].querySelectorAll('.section-actions button')[1].click()`);
        const centerAfterAddHost = await cdp.eval(`(() => { const r=document.querySelector('#editSidebar').getBoundingClientRect(); return {dx:Math.abs((r.left+r.right)/2-document.documentElement.clientWidth/2),dy:Math.abs((r.top+r.bottom)/2-innerHeight/2)};})()`);
        assert.ok(centerAfterAddHost.dx<1 && centerAfterAddHost.dy<1,JSON.stringify(centerAfterAddHost));
        assert.equal(await cdp.eval(`document.querySelector('#newHostSection').value`),'1');
        assert.equal(await cdp.eval(`document.querySelector('#editSidebar').classList.contains('hidden')`),false);
        await cdp.eval(`document.querySelector('.editor-drawer-header button').click()`);
        const twoColumnLayout = await cdp.eval(`(() => { const [a,b] = [...document.querySelectorAll('.dashboard-section')].map(s=>s.getBoundingClientRect()); return {sameRow: Math.abs(a.top-b.top) < 2, aWidth:a.width, bWidth:b.width, gap:b.left-a.right, dashboardWidth:document.querySelector('#dashboard').getBoundingClientRect().width};})()`);
        assert.equal(twoColumnLayout.sameRow, true, JSON.stringify(twoColumnLayout));
        assert.ok(Math.abs(twoColumnLayout.aWidth + twoColumnLayout.bWidth + twoColumnLayout.gap - twoColumnLayout.dashboardWidth) < 2, JSON.stringify(twoColumnLayout));

        // A real pointer drag resizes live, without saving until mouse release.
        const grip = await cdp.eval(`(() => { const r=document.querySelector('.section-resize-handle').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
        await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:grip.x,y:grip.y});
        await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',x:grip.x,y:grip.y,button:'left',clickCount:1});
        await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:grip.x+73.25,y:grip.y,button:'left',buttons:1});
        const liveWidth = await cdp.eval(`Number(document.querySelector('.section-resize-handle').getAttribute('aria-valuenow'))`);
        assert.ok(liveWidth > 49.37, `Width should update during drag, got ${liveWidth}`);
        assert.equal(await cdp.eval(`window.__mockApi.config.sections[0].widthPercent`),49.37,'no save until pointer up');
        await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:grip.x+73.25,y:grip.y,button:'left',clickCount:1});
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[0].widthPercent > 49.37`), 'pointer-resized section width persisted');
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkHostForm') === null`),true);

        // Three non-standard widths also fit on the same row (no 25/50/75% presets).
        await cdp.eval(`(() => { const field=document.querySelector('#sideNewSectionTitle'); field.value='Storage'; field.closest('form').requestSubmit(); })()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections.length === 3 && document.querySelectorAll('.dashboard-section').length === 3`), 'third section created');
        for (const [index, width] of [[0,31.67],[1,32.13],[2,36.20]]) {
            await cdp.eval(`document.querySelectorAll('.dashboard-section')[${index}].querySelector('.section-actions button').click()`);
            await cdp.eval(`document.querySelector('#sectionWidthPercent').value=${JSON.stringify(String(width))}; document.querySelector('#sectionForm').requestSubmit()`);
            await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[${index}].widthPercent === ${width} && document.querySelectorAll('.dashboard-section').length === 3`), 'three-column width saved');
        }
        const threeColumnLayout = await cdp.eval(`(() => { const r=[...document.querySelectorAll('.dashboard-section')].map(s=>s.getBoundingClientRect()); return {tops:r.map(x=>x.top),widths:r.map(x=>x.width),sum:r.reduce((sum,x)=>sum+x.width,0),dashboardWidth:document.querySelector('#dashboard').getBoundingClientRect().width};})()`);
        assert.ok(threeColumnLayout.tops.every(y=>Math.abs(y-threeColumnLayout.tops[0])<2),JSON.stringify(threeColumnLayout));
        assert.ok(Math.abs(threeColumnLayout.sum+2*18-threeColumnLayout.dashboardWidth)<2,JSON.stringify(threeColumnLayout));
        // Section borders align even when the service counts differ.
        const rowBottoms = await cdp.eval(`[...document.querySelectorAll('.dashboard-section')].map(s=>s.getBoundingClientRect().bottom)`);
        assert.ok(rowBottoms.every(y=>Math.abs(y-rowBottoms[0])<2),JSON.stringify(rowBottoms));
        // A wrapped heading gets the same header baseline in neighboring sections.
        await cdp.eval(`(() => {document.querySelectorAll('.section-title')[1].textContent='A very long service section title that wraps across several lines in this narrow section';window.dispatchEvent(new Event('resize'));})()`);
        await waitUntil(async () => cdp.eval(`(() => { const h=[...document.querySelectorAll('.dashboard-section')].map(s=>s.querySelector('.section-header').getBoundingClientRect().height);return h.length>1 && h.every(x=>Math.abs(x-h[0])<2);})()`),'row heading synchronization');
        const headerHeights = await cdp.eval(`[...document.querySelectorAll('.dashboard-section')].map(s=>s.querySelector('.section-header').getBoundingClientRect().height)`);
        assert.ok(headerHeights.every(h=>Math.abs(h-headerHeights[0])<2),JSON.stringify(headerHeights));
        const iconSizes = await cdp.eval(`[...document.querySelectorAll('.service-card .card-icon')].map(i=>{const r=i.getBoundingClientRect();return [r.width,r.height]})`);
        assert.ok(iconSizes.length>1 && iconSizes.every(([w,h])=>Math.abs(w-42)<1 && Math.abs(h-42)<1),JSON.stringify(iconSizes));
        const imageSizes = await cdp.eval(`[...document.querySelectorAll('.service-card .card-icon img')].map(i=>{const r=i.getBoundingClientRect();return [r.width,r.height]})`);
        assert.ok(imageSizes.every(([w,h])=>Math.abs(w-42)<1 && Math.abs(h-42)<1),JSON.stringify(imageSizes));
        if (process.env.DASHBOARD_SCREENSHOT) {
            const shot=await cdp.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
            fs.writeFileSync(process.env.DASHBOARD_SCREENSHOT,Buffer.from(shot.data,'base64'));
        }

        // Internal section reorder still works when sections share a row, with widths tied to section IDs.
        const originalOrder = await cdp.eval(`window.__mockApi.config.sections.map(s=>({id:s.id,width:s.widthPercent}))`);
        await cdp.eval(String.raw`(() => {
            const transfer = new DataTransfer();
            const sections = document.querySelectorAll('.dashboard-section');
            const drag = sections[0].querySelector('.section-heading .drag-handle');
            drag.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:transfer}));
            sections[2].dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
            drag.dispatchEvent(new DragEvent('dragend',{bubbles:true,cancelable:true,dataTransfer:transfer}));
        })()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[0].id === ${JSON.stringify('servers')}`), 'narrow section reorder');
        assert.deepEqual(await cdp.eval(`window.__mockApi.config.sections.map(s=>({id:s.id,width:s.widthPercent}))`),[originalOrder[1],originalOrder[0],originalOrder[2]]);
        await cdp.eval(String.raw`(() => {
            const transfer = new DataTransfer();
            const sections = document.querySelectorAll('.dashboard-section');
            const drag = sections[1].querySelector('.section-heading .drag-handle');
            drag.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:transfer}));
            sections[0].dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
            drag.dispatchEvent(new DragEvent('dragend',{bubbles:true,cancelable:true,dataTransfer:transfer}));
        })()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[0].id === ${JSON.stringify('network')}`), 'restore section order');

        // Accessible keyboard control adjusts percentage without needing the mouse.
        await cdp.eval(`(() => {
            const handle = document.querySelectorAll('.section-resize-handle')[2];
            handle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}));
            handle.dispatchEvent(new KeyboardEvent('keyup',{key:'ArrowLeft',bubbles:true,cancelable:true}));
        })()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[2].widthPercent === 35.2`), 'keyboard section width saved');

        // Measure actual section positions in Edit Mode before switching modes.
        // Widths and row grouping must be pixel-identical after exiting.
        const beforeExitLayout = await cdp.eval(`(() => {
            const dash=document.querySelector('#dashboard').getBoundingClientRect();
            return {width:dash.width,left:dash.left,sections:[...document.querySelectorAll('.dashboard-section')].map(s=>{
                const r=s.getBoundingClientRect();return {left:r.left,width:r.width,top:r.top};})};
        })()`);
        // Reset to full width and keep saved dimensions when leaving Edit Mode.
        await cdp.eval(`document.querySelector('.dashboard-section .section-reset-width').click()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[0].widthPercent === 100`), 'reset to full width');
        const finalEditLayout = await cdp.eval(`(() => {
            const dash=document.querySelector('#dashboard').getBoundingClientRect();
            return {width:dash.width,left:dash.left,sections:[...document.querySelectorAll('.dashboard-section')].map(s=>{
                const r=s.getBoundingClientRect();return {left:r.left,width:r.width,top:r.top};})};
        })()`);
        await cdp.eval(`document.querySelector('#toolbarExitButton').click()`);
        assert.equal(await cdp.eval(`document.querySelector('.section-resize-handle') === null`),true);
        assert.equal(await cdp.eval(`document.querySelectorAll('.dashboard-section').length`),3);
        assert.equal(await cdp.eval(`document.querySelectorAll('.dashboard-section')[1].style.flexBasis.includes('32.13%')`),true);

        const finalViewLayout = await cdp.eval(`(() => {
            const dash=document.querySelector('#dashboard').getBoundingClientRect();
            return {width:dash.width,left:dash.left,sections:[...document.querySelectorAll('.dashboard-section')].map(s=>{
                const r=s.getBoundingClientRect();return {left:r.left,width:r.width,top:r.top};})};
        })()`);
        assert.ok(Math.abs(finalEditLayout.width-finalViewLayout.width)<0.5,JSON.stringify({finalEditLayout,finalViewLayout}));
        for (let i=0; i<finalEditLayout.sections.length; i++) {
            const a=finalEditLayout.sections[i], b=finalViewLayout.sections[i];
            assert.ok(Math.abs(a.left-b.left)<0.5 && Math.abs(a.width-b.width)<0.5,
                `section ${i} moved after Edit Mode: ${JSON.stringify({a,b})}`);
        }
        assert.ok(beforeExitLayout.width>0 && beforeExitLayout.width===finalEditLayout.width);
        // On narrow screens, saved widths are ignored visually (but not discarded).
        await cdp.call('Emulation.setDeviceMetricsOverride',{width:600,height:960,deviceScaleFactor:1,mobile:false});
        const mobileWidths = await cdp.eval(`(() => { const main=document.querySelector('#dashboard').getBoundingClientRect(); return Array.from(document.querySelectorAll('.dashboard-section'),s=>({width:s.getBoundingClientRect().width,main:main.width}));})()`);
        assert.ok(mobileWidths.every(s=>Math.abs(s.width-s.main)<2),JSON.stringify(mobileWidths));
        assert.equal(await cdp.eval(`window.__mockApi.config.sections[1].widthPercent`),32.13);

        // On mobile the editor remains a bounded centered popup.
        await cdp.eval(`document.querySelector('#editModeButton').click()`);
        await waitUntil(async () => cdp.eval(`document.body.classList.contains('edit-mode')`),'reopen edit on mobile');
        await cdp.eval(`if (document.querySelector('#editSidebar').classList.contains('hidden')) document.querySelector('#editSidebarToggle').click()`);
        const mobileDrawer = await cdp.eval(`(() => {
            const rect=document.querySelector('#editSidebar').getBoundingClientRect();
            const dash=document.querySelector('#dashboard').getBoundingClientRect();
            return {left:rect.left,right:rect.right,bottom:rect.bottom,height:rect.height,
                screenWidth:innerWidth,screenHeight:innerHeight,dashWidth:dash.width};
        })()`);
        assert.ok(mobileDrawer.left>=0 && mobileDrawer.right<=mobileDrawer.screenWidth &&
            mobileDrawer.bottom<=mobileDrawer.screenHeight && mobileDrawer.height<=mobileDrawer.screenHeight*0.93,
            JSON.stringify(mobileDrawer));
        assert.ok(mobileDrawer.dashWidth>0);
        assert.deepEqual(cdp.exceptions, []);
        console.log("Offline Chromium UI test passed: edit/view layout parity, centered responsive modal, equal row heights, uniform icon sizes, bookmarks, internal reorder, pointer resize, persistence, reset, and mobile wrap.");
    } finally {
        if (cdp) cdp.close();
        browser.kill('SIGTERM');
        await sleep(200);
        if (browser.exitCode === null) browser.kill('SIGKILL');
        fs.rmSync(profile, {recursive:true,force:true,maxRetries:3});
    }
}
main().catch(error => { console.error(error.stack || error); process.exitCode=1; });
