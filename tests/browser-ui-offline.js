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
            const data = new Map([['dashboard-layout', 'large']]);
            Object.defineProperty(window, 'localStorage', { configurable: true, value: {
                getItem: k => data.get(k) ?? null,
                setItem: (k,v) => { data.set(k,String(v)); },
                removeItem: k => data.delete(k)
            }});
            window.__mockApi = {
                authenticated: false, privateView: false, csrfToken: 'example-csrf', faviconRequests: [],
                config: { sections: [{ id: 'servers', title: 'Servers', icon: '🖥️', color: 'blue', items: [
                    { id:'proxmox', name:'Proxmox VE', url:'https://example.com', icon:'di:proxmox', checkType:'http', tlsWarnDays: 30 },
                    { id:'docker', name:'Docker', url:'https://example.org', icon:'🐳', checkType:'http', tlsWarnDays: 30 }
                ] }] },
                status: { _meta: {checkedAt:new Date().toISOString()}, _details: {
                    proxmox: {state:'online',responseMs:52,tlsDaysRemaining:89,message:'HTTP 200'},
                    docker: {state:'offline',responseMs:81,message:'HTTP 503'}
                } },
                history: {proxmox: {'24h':{samples:4,uptime:100,avgResponseMs:52},'7d':{samples:4,uptime:100,avgResponseMs:52},'30d':{samples:4,uptime:100,avgResponseMs:52},hourly:[]}}
            };
            window.fetch = async (url, opts = {}) => {
                const m = window.__mockApi;
                const pathname = String(url).split('?')[0];
                let body = {}; let status = 200;
                if (pathname === '/api/session') body = {authenticated:m.authenticated,privateView:m.privateView,csrfToken:m.authenticated?m.csrfToken:null};
                else if (pathname === '/api/config') body = {config:m.config,revision:'a'.repeat(64),saveId:null,degraded:null};
                else if (pathname === '/api/status') body = {status:m.status};
                else if (pathname === '/api/history') body = {history:m.history};
                else if (pathname === '/api/security' && opts.method === 'POST') {
                    m.privateView=JSON.parse(opts.body).privateView; body={privateView:m.privateView,sessionTimeoutMinutes:30};
                } else if (pathname === '/api/security') body={privateView:m.privateView,sessionTimeoutMinutes:30};
                else if (pathname === '/api/backups') body={backups:[],retentionLimit:100};
                else if (pathname === '/api/login') {m.authenticated=true;body={csrfToken:m.csrfToken,authenticated:true};}
                else if (pathname === '/api/logout') {m.authenticated=false;body={success:true};}
                else if (pathname === '/api/save-config') {const sent=JSON.parse(opts.body);m.config=sent.config;m.lastSave=sent;body={config:m.config,success:true,revision:'a'.repeat(64),saveId:sent.saveId};}
                else if (pathname === '/api/icon-catalog') body={icons:Array.from({length:130},(_,i)=>'icon-'+i),formats:{}};
                else if (pathname === '/api/favicon-settings') body={enabled:true,publicWebsitesOnly:true,formats:['png','ico','webp']};
                else if (pathname === '/api/favicon') {
                    const requested = JSON.parse(opts.body);
                    m.faviconRequests.push(requested);
                    if (requested.url.includes('localhost')) {status=400;body={error:'Only public DNS names are allowed'};}
                    else body={icon:'fav:'+'a'.repeat(64)+'.png',cached:true};
                }
                else {body={error:'Unknown mock route '+pathname};status=404;}
                return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
            };
        })();`;
        await cdp.eval(mock);
        const appScript = fs.readFileSync(path.join(root, "site/app.js"), "utf8");
        await cdp.call("Runtime.evaluate", { expression: appScript, awaitPromise: false });
        await cdp.eval(`document.dispatchEvent(new Event('DOMContentLoaded'))`);
        await waitUntil(async () => cdp.eval(`document.querySelector('#servicesCount')?.textContent === '2' && document.querySelectorAll('.service-card').length === 2`), "offline initial rendering");
        // Search engine selection: eight safe, fixed providers; immediate form
        // destination and query-name updates, keyboard support and local persistence.
        const searchInitial = await cdp.eval(`(() => ({
            action:document.querySelector('#webSearchForm').action,
            param:document.querySelector('#searchInput').name,
            provider:document.querySelector('#searchEngineButton').getAttribute('aria-label'),
            options:document.querySelectorAll('#searchEngineMenu [data-engine]').length,
            tip:document.querySelector('#searchEngineHint').classList.contains('hidden'),
            footer:document.querySelector('footer'),
            lastCheck:document.querySelector('#updatedAt')?.textContent,
            summary:document.querySelector('#summaryText')?.textContent,
            summaryParent:document.querySelector('#updatedAt')?.parentElement.id
        }))()`);
        assert.equal(searchInitial.action, 'https://www.google.com/search');
        assert.equal(searchInitial.param, 'q');
        assert.match(searchInitial.provider, /Google/);
        assert.equal(searchInitial.options, 8);
        assert.equal(searchInitial.tip, true, 'search switch hint is edit-mode only');
        assert.equal(searchInitial.footer, null, 'the old Dashboard footer must be removed');
        assert.equal(searchInitial.summaryParent, 'summaryNote');
        assert.match(searchInitial.lastCheck, /^Last check: /);
        assert.match(searchInitial.summary, /Warning:.*Unknown:.*Maintenance:.*Uptime:/);
        const expectedEngines = [
            ['google','Google','https://www.google.com/search','q'],
            ['bing','Bing','https://www.bing.com/search','q'],
            ['duckduckgo','DuckDuckGo','https://duckduckgo.com/','q'],
            ['yahoo','Yahoo','https://search.yahoo.com/search','p'],
            ['brave','Brave Search','https://search.brave.com/search','q'],
            ['ecosia','Ecosia','https://www.ecosia.org/search','q'],
            ['startpage','Startpage','https://www.startpage.com/sp/search','query'],
            ['qwant','Qwant','https://www.qwant.com/','q']
        ];
        await cdp.eval(`document.querySelector('#searchInput').value = 'proxmox backup'`);
        for (const [id,name,url,param] of expectedEngines) {
            await cdp.eval(`document.querySelector('#searchEngineButton').click()`);
            assert.equal(await cdp.eval(`document.querySelector('#searchEngineButton').getAttribute('aria-expanded')`),'true');
            if (id === 'google' && process.env.DASHBOARD_SEARCH_MENU_SCREENSHOT) {
                const shot=await cdp.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
                fs.writeFileSync(process.env.DASHBOARD_SEARCH_MENU_SCREENSHOT,Buffer.from(shot.data,'base64'));
            }
            await cdp.eval(`document.querySelector('#searchEngineMenu [data-engine="${id}"]').click()`);
            const current = await cdp.eval(`(() => ({
                action:document.querySelector('#webSearchForm').action,
                param:document.querySelector('#searchInput').name,
                placeholder:document.querySelector('#searchInput').placeholder,
                text:document.querySelector('#searchInput').value,
                selected:document.querySelector('#searchEngineMenu [aria-checked="true"]').dataset.engine,
                stored:localStorage.getItem('dashboard-search-engine'),
                menuHidden:document.querySelector('#searchEngineMenu').classList.contains('hidden'),
                target:document.querySelector('#webSearchForm').target,
                rel:document.querySelector('#webSearchForm').rel
            }))()`);
            assert.equal(current.action,url, `${id} must use its trusted HTTPS action`);
            assert.equal(current.param,param, `${id} must use the right query parameter`);
            assert.ok(current.placeholder.includes(name));
            assert.equal(current.text,'proxmox backup', 'switching provider must preserve query text');
            assert.equal(current.selected,id);
            assert.equal(current.stored,id);
            assert.equal(current.menuHidden,true);
            assert.equal(current.target,'_blank');
            assert.match(current.rel,/noopener/);
        }
        await cdp.eval(`document.querySelector('#searchEngineButton').click()`);
        assert.equal(await cdp.eval(`document.querySelector('#searchEngineMenu').classList.contains('hidden')`),false);
        await cdp.eval(`document.querySelector('#searchEngineMenu').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
        assert.equal(await cdp.eval(`document.querySelector('#searchEngineMenu').classList.contains('hidden')`),true);
        assert.equal(await cdp.eval(`document.activeElement?.id`),'searchEngineButton');
        await cdp.eval(`document.querySelector('#searchEngineButton').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))`);
        assert.equal(await cdp.eval(`document.querySelector('#searchEngineButton').getAttribute('aria-expanded')`),'true');
        await cdp.eval(`document.querySelector('#searchEngineMenu').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
        await cdp.eval(`document.querySelector('#searchEngineButton').click()`);
        await cdp.eval(`document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`);
        assert.equal(await cdp.eval(`document.querySelector('#searchEngineMenu').classList.contains('hidden')`),true);
        await cdp.eval(`document.querySelector('#searchEngineButton').click()`);
        await cdp.eval(`document.querySelector('#searchEngineMenu [aria-checked="true"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true}))`);
        assert.equal(await cdp.eval(`document.querySelector('#searchEngineMenu').classList.contains('hidden')`),true,
            'Tab must close the popup and permit normal keyboard navigation');
        // Intercept real form submit events in Chromium. They must open fully
        // encoded results URLs; merely checking the selected form action missed
        // the issue where a provider showed its homepage and needed another Enter.
        const searchSubmissions = await cdp.eval(`(() => {
            const form = document.querySelector('#webSearchForm');
            const input = document.querySelector('#searchInput');
            const originalOpen = window.open;
            const launches = [];
            window.open = (url, target, features) => {
                launches.push({url, target, features});
                return null;
            };
            try {
                input.value = '   ';
                const blank = new Event('submit', {bubbles:true,cancelable:true});
                form.dispatchEvent(blank);
                const blankPrevented = blank.defaultPrevented;
                const values = ['  Proxmox backup & TLS 89d / Malm\u00f6?  ', ' "quoted phrase" '];
                for (const id of ['google','bing','duckduckgo','yahoo','brave','ecosia','startpage','qwant']) {
                    document.querySelector('#searchEngineButton').click();
                    document.querySelector('#searchEngineMenu [data-engine="' + id + '"]').click();
                    input.value = values[0];
                    const submit = new Event('submit', {bubbles:true,cancelable:true});
                    form.dispatchEvent(submit);
                    launches[launches.length - 1].id = id;
                    launches[launches.length - 1].prevented = submit.defaultPrevented;
                }
                input.value = values[1];
                const quoted = new Event('submit', {bubbles:true,cancelable:true});
                form.dispatchEvent(quoted);
                return {blankPrevented, launches, quotedPrevented: quoted.defaultPrevented};
            } finally {
                window.open = originalOpen;
            }
        })()`);
        assert.equal(searchSubmissions.blankPrevented, true, 'empty searches must not open a tab');
        assert.equal(searchSubmissions.launches.length, 9, 'one complete results URL per nonempty submission');
        const expectedQuery = 'Proxmox backup & TLS 89d / Malm\u00f6?';
        for (const [index, [id, name, url, param]] of expectedEngines.entries()) {
            const opened = searchSubmissions.launches[index];
            const destination = new URL(opened.url);
            assert.equal(opened.id, id);
            assert.equal(opened.target, '_blank');
            assert.match(opened.features, /noopener/);
            assert.match(opened.features, /noreferrer/);
            assert.equal(opened.prevented, true, 'native unparameterized form submit must be prevented');
            assert.equal(destination.origin + destination.pathname, url, `${id} must use a results endpoint`);
            assert.equal(destination.searchParams.get(param), expectedQuery, `${id} must include the complete decoded search term`);
            assert.equal([...destination.searchParams.keys()].filter(key => key === param).length, 1, 'query must not be duplicated');
            if (id === 'duckduckgo') assert.equal(destination.searchParams.get('ia'), 'web');
            if (id === 'qwant') assert.equal(destination.searchParams.get('t'), 'web');
        }
        assert.equal(searchSubmissions.quotedPrevented, true);
        assert.equal(new URL(searchSubmissions.launches[8].url).searchParams.get('q'), '"quoted phrase"');
        // Also exercise a real keyboard Enter in the search input through CDP.
        await cdp.eval(`(() => {
            window.__searchKeyboardOpens = [];
            window.__searchKeyboardOriginalOpen = window.open;
            window.open = (url, target, features) => {
                window.__searchKeyboardOpens.push({url, target, features});
                return null;
            };
            const input = document.querySelector('#searchInput');
            input.value = 'keyboard enter verification';
            input.focus();
        })()`);
        await cdp.call('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',text:'\r',unmodifiedText:'\r',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13});
        await cdp.call('Input.dispatchKeyEvent', {type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
        const keyboardSubmissions = await cdp.eval(`(() => {
            const submitted = window.__searchKeyboardOpens;
            window.open = window.__searchKeyboardOriginalOpen;
            delete window.__searchKeyboardOriginalOpen;
            delete window.__searchKeyboardOpens;
            return submitted;
        })()`);
        assert.equal(keyboardSubmissions.length,1, 'pressing Enter must launch exactly one direct result URL');
        assert.equal(new URL(keyboardSubmissions[0].url).searchParams.get('q'), 'keyboard enter verification');
        assert.equal(new URL(keyboardSubmissions[0].url).searchParams.get('t'), 'web');
        console.log('Search submissions open the full results URL for all eight engines with URL-safe Unicode, special characters and Enter-key interaction');
        console.log('✓ Switchable web search, fixed engine destinations, persisted choice, keyboard menu and consolidated Last check');
        // Old localStorage layouts migrate without changing config.json. A
        // current slider value must then persist independently of old presets.
        assert.equal(await cdp.eval(`document.querySelector('#layoutScale').value`), '135');
        assert.equal(await cdp.eval(`document.querySelector('#layoutScaleValue').textContent`), '135%');
        assert.equal(await cdp.eval(`document.querySelector('#hostnameFontSize').value`), '130', 'hostname initially inherits the previous font size');
        assert.equal(await cdp.eval(`document.querySelector('#hostnameFontSizeValue').textContent`), '130%');
        assert.equal(await cdp.eval(`Number(getComputedStyle(document.body).getPropertyValue('--hostname-font-scale'))`), 1.3);
        assert.equal(await cdp.eval(`localStorage.getItem('dashboard-hostname-font-size')`), null, 'the new hostname preference is not written until needed');
        assert.equal(await cdp.eval(`document.querySelector('#cardFontSize').value`), '130', 'new installs default to larger text');
        assert.equal(await cdp.eval(`document.querySelector('#cardFontSizeValue').textContent`), '130%');
        assert.equal(await cdp.eval(`Number(getComputedStyle(document.body).getPropertyValue('--card-font-scale'))`), 1.3);
        assert.equal(await cdp.eval(`localStorage.getItem('dashboard-card-font-size')`), null, 'initial font setting should be a default, not a forced write');
        await cdp.eval(`(() => {const e=document.querySelector('#layoutScale');e.value='100';e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
        assert.equal(await cdp.eval(`localStorage.getItem('dashboard-layout-scale')`), '100');
        const liveScaleMeasurements=[];
        for (const scale of [25, 30, 40, 50, 75, 84, 100, 117, 150]) {
            await cdp.eval(`(() => {const e=document.querySelector('#layoutScale');e.value=${scale};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
            await cdp.eval(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
            const measurement=await cdp.eval(`(() => ({
                scale:Number(document.querySelector('#layoutScale').value),
                label:document.querySelector('#layoutScaleValue').textContent,
                aria:document.querySelector('#layoutScale').getAttribute('aria-valuetext'),
                storage:localStorage.getItem('dashboard-layout-scale'),
                css:Number(getComputedStyle(document.body).getPropertyValue('--layout-scale')),
                title:parseFloat(getComputedStyle(document.querySelector('.card-title')).fontSize),
                icon:document.querySelector('.service-card .card-icon').getBoundingClientRect().width,
                minHeight:parseFloat(getComputedStyle(document.querySelector('.service-card')).minHeight)
            }))()`);
            assert.equal(measurement.scale,scale);
            assert.equal(measurement.label,scale+'%');
            assert.equal(measurement.aria,scale+' percent');
            assert.equal(measurement.storage,String(scale));
            assert.equal(measurement.css,scale/100);
            liveScaleMeasurements.push(measurement);
        }
        for (let i=1;i<liveScaleMeasurements.length;i++) {
            const a=liveScaleMeasurements[i-1],b=liveScaleMeasurements[i];
            assert.ok(b.icon>a.icon && b.minHeight>a.minHeight && Math.abs(b.title-a.title)<0.02,
                'layout slider must change card dimensions and icons, without overriding font choice: '+JSON.stringify(liveScaleMeasurements));
        }
        // The new minimum must be materially smaller than legacy Compact (75%).
        const minimum = liveScaleMeasurements[0], previousMinimum = liveScaleMeasurements[3], legacyCompact = liveScaleMeasurements[4];
        assert.equal(minimum.scale, 25);
        assert.equal(previousMinimum.scale, 50);
        assert.equal(legacyCompact.scale, 75);
        assert.ok(minimum.minHeight < previousMinimum.minHeight - 20 &&
                  minimum.icon < previousMinimum.icon - 8 &&
                  minimum.minHeight < legacyCompact.minHeight - 35,
            '25% must really make cards/icons smaller than 50% and former Compact: '+JSON.stringify(liveScaleMeasurements));
        assert.equal(await cdp.eval(`document.querySelector('#layoutScale').min`), '25');
        await cdp.eval(`(() => {const e=document.querySelector('#layoutScale');e.value='100';e.dispatchEvent(new Event('input'));})()`);

        // Layout, hostname and status/info must remain independent at all scales.
        const defaultFonts=await cdp.eval(`(() => ({
            title:parseFloat(getComputedStyle(document.querySelector('.card-title')).fontSize),
            description:parseFloat(getComputedStyle(document.querySelector('.card-description')).fontSize),
            metrics:parseFloat(getComputedStyle(document.querySelector('.service-metrics')).fontSize),
            status:parseFloat(getComputedStyle(document.querySelector('.card-footer .status')).fontSize)
        }))()`);
        assert.ok(defaultFonts.title>18 && defaultFonts.description>15 && defaultFonts.metrics>14 && defaultFonts.status>15,
            'both default font sizes should retain V4.2.10 readability: '+JSON.stringify(defaultFonts));

        // The old Font size setting remains the new Status/info preference.
        // Its first change snapshots the original hostname size for persistence.
        const infoSizes=[];
        for (const fontSize of [80,95,115,130,155,180]) {
            await cdp.eval(`(() => {const e=document.querySelector('#cardFontSize');e.value=${fontSize};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
            await cdp.eval(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
            const item=await cdp.eval(`(() => ({
                value:Number(document.querySelector('#cardFontSize').value),
                label:document.querySelector('#cardFontSizeValue').textContent,
                aria:document.querySelector('#cardFontSize').getAttribute('aria-valuetext'),
                stored:localStorage.getItem('dashboard-card-font-size'),
                css:Number(getComputedStyle(document.body).getPropertyValue('--card-font-scale')),
                title:parseFloat(getComputedStyle(document.querySelector('.card-title')).fontSize),
                description:parseFloat(getComputedStyle(document.querySelector('.card-description')).fontSize),
                metrics:parseFloat(getComputedStyle(document.querySelector('.service-metrics')).fontSize),
                status:parseFloat(getComputedStyle(document.querySelector('.card-footer .status')).fontSize),
                icon:document.querySelector('.service-card .card-icon').getBoundingClientRect().width,
                minHeight:parseFloat(getComputedStyle(document.querySelector('.service-card')).minHeight),
                hostname:document.querySelector('#hostnameFontSize').value,
                layout:document.querySelector('#layoutScale').value
            }))()`);
            assert.equal(item.value,fontSize);
            assert.equal(item.label,fontSize+'%');
            assert.equal(item.aria,fontSize+' percent');
            assert.equal(item.stored,String(fontSize));
            assert.equal(item.css,fontSize/100);
            assert.equal(item.hostname,'130');
            assert.equal(item.layout,'100');
            infoSizes.push(item);
        }
        assert.equal(await cdp.eval(`localStorage.getItem('dashboard-hostname-font-size')`),'130',
            'changing status/info must snapshot the former hostname size');
        for (let i=1;i<infoSizes.length;i++) {
            const a=infoSizes[i-1],b=infoSizes[i];
            for (const type of ['description','metrics','status']) {
                assert.ok(b[type]>a[type]+0.1,`status/info slider must grow ${type}: ${JSON.stringify(infoSizes)}`);
            }
            assert.ok(Math.abs(a.title-b.title)<0.05 && Math.abs(a.icon-b.icon)<0.1 && Math.abs(a.minHeight-b.minHeight)<0.1,
                'status/info slider must not change hostname, icon or card min-height: '+JSON.stringify(infoSizes));
        }

        // A distinct hostname slider changes *only* card titles, not info,
        // icons, spacing, layout scale, summary labels or section headings.
        const hostnameSizes=[];
        for (const fontSize of [80,95,115,130,155,180]) {
            await cdp.eval(`(() => {const e=document.querySelector('#hostnameFontSize');e.value=${fontSize};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
            await cdp.eval(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
            const item=await cdp.eval(`(() => ({
                value:Number(document.querySelector('#hostnameFontSize').value),
                label:document.querySelector('#hostnameFontSizeValue').textContent,
                aria:document.querySelector('#hostnameFontSize').getAttribute('aria-valuetext'),
                stored:localStorage.getItem('dashboard-hostname-font-size'),
                css:Number(getComputedStyle(document.body).getPropertyValue('--hostname-font-scale')),
                title:parseFloat(getComputedStyle(document.querySelector('.card-title')).fontSize),
                description:parseFloat(getComputedStyle(document.querySelector('.card-description')).fontSize),
                metrics:parseFloat(getComputedStyle(document.querySelector('.service-metrics')).fontSize),
                status:parseFloat(getComputedStyle(document.querySelector('.card-footer .status')).fontSize),
                icon:document.querySelector('.service-card .card-icon').getBoundingClientRect().width,
                minHeight:parseFloat(getComputedStyle(document.querySelector('.service-card')).minHeight),
                info:document.querySelector('#cardFontSize').value,
                layout:document.querySelector('#layoutScale').value
            }))()`);
            assert.equal(item.value,fontSize);
            assert.equal(item.label,fontSize+'%');
            assert.equal(item.aria,fontSize+' percent');
            assert.equal(item.stored,String(fontSize));
            assert.equal(item.css,fontSize/100);
            assert.equal(item.info,'180');
            assert.equal(item.layout,'100');
            hostnameSizes.push(item);
        }
        for (let i=1;i<hostnameSizes.length;i++) {
            const a=hostnameSizes[i-1],b=hostnameSizes[i];
            assert.ok(b.title>a.title+0.1,`hostname slider must grow service title: ${JSON.stringify(hostnameSizes)}`);
            for (const type of ['description','metrics','status','icon','minHeight']) {
                assert.ok(Math.abs(b[type]-a[type])<0.1,
                    `hostname slider must not change ${type}: ${JSON.stringify(hostnameSizes)}`);
            }
        }

        // At even the smallest layout scale, both typography choices survive.
        await cdp.eval(`(() => {
            let e=document.querySelector('#hostnameFontSize');e.value='105';e.dispatchEvent(new Event('input'));
            e=document.querySelector('#cardFontSize');e.value='155';e.dispatchEvent(new Event('input'));
        })()`);
        const independent=[];
        for (const layout of [25,50,100,150]) {
            await cdp.eval(`(() => {const e=document.querySelector('#layoutScale');e.value=${layout};e.dispatchEvent(new Event('input'));})()`);
            independent.push(await cdp.eval(`(() => ({
                title:parseFloat(getComputedStyle(document.querySelector('.card-title')).fontSize),
                metrics:parseFloat(getComputedStyle(document.querySelector('.service-metrics')).fontSize),
                icon:document.querySelector('.service-card .card-icon').getBoundingClientRect().width,
                layout:document.querySelector('#layoutScale').value,
                hostname:document.querySelector('#hostnameFontSize').value,
                info:document.querySelector('#cardFontSize').value
            }))()`));
        }
        assert.ok(independent.every(x => x.hostname==='105' && x.info==='155') && independent[0].icon<independent[2].icon,
            'layout scale must preserve both typography controls: '+JSON.stringify(independent));
        assert.ok(independent.every(x => Math.abs(x.title-independent[0].title)<0.05 && Math.abs(x.metrics-independent[0].metrics)<0.05),
            'layout scale must not change independently chosen text sizes: '+JSON.stringify(independent));
        await cdp.eval(`(() => {
            let e=document.querySelector('#layoutScale');e.value='100';e.dispatchEvent(new Event('input'));
            e=document.querySelector('#hostnameFontSize');e.value='130';e.dispatchEvent(new Event('input'));
            e=document.querySelector('#cardFontSize');e.value='130';e.dispatchEvent(new Event('input'));
        })()`);
        assert.equal(await cdp.eval(`localStorage.getItem('dashboard-card-font-size')`),'130');
        assert.equal(await cdp.eval(`localStorage.getItem('dashboard-hostname-font-size')`),'130');
        // Hide status means hide current state AND response time, TLS expiry and uptime.
        const baselineStatus = await cdp.eval(`(() => ({
            metrics:document.querySelector('.service-metrics')?.textContent,
            status:document.querySelector('.card-footer .status')?.textContent,
            arrow:document.querySelector('.card-footer .card-arrow')?.textContent
        }))()`);
        assert.equal(baselineStatus.metrics, '52ms · TLS 89d · 100.0%',
            'test fixture must include response, TLS and uptime: '+JSON.stringify(baselineStatus));
        assert.ok(baselineStatus.status.includes('Online'));
        // The dashboard-wide uptime period and detailed history remain 24h.
        assert.equal(await cdp.eval(`document.querySelector('#uptimePercent')?.nextElementSibling?.textContent.includes('Uptime (24h)')`), true);
        assert.equal(await cdp.eval(`document.querySelector('#summaryText')?.textContent.includes('last 24h of recorded checks')`), true);
        await cdp.eval(`(() => {const cb=document.querySelector('#hideServiceStatus');cb.checked=true;cb.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        // The card border-color has a short CSS transition; test its final state.
        await sleep(220);
        const hiddenStatus = await cdp.eval(`(() => ({
            checked:document.querySelector('#hideServiceStatus').checked,
            saved:localStorage.getItem('dashboard-hide-status'),
            metrics:[...document.querySelectorAll('.service-card .service-metrics')].map(e=>getComputedStyle(e).display),
            labels:[...document.querySelectorAll('.service-card .card-footer .status')].map(e=>getComputedStyle(e).display),
            arrows:[...document.querySelectorAll('.service-card .card-footer .card-arrow')].map(e=>getComputedStyle(e).display),
            cardBorder:getComputedStyle(document.querySelector('.offline-card')).borderTopColor,
            regularBorder:getComputedStyle(document.querySelector('.service-card')).borderTopColor,
            summary:document.querySelector('#onlineCount').textContent
        }))()`);
        assert.equal(hiddenStatus.checked, true);
        assert.equal(hiddenStatus.saved, 'true');
        assert.ok(hiddenStatus.metrics.length && hiddenStatus.metrics.every(d=>d==='none'), JSON.stringify(hiddenStatus));
        assert.ok(hiddenStatus.labels.length && hiddenStatus.labels.every(d=>d==='none'), JSON.stringify(hiddenStatus));
        assert.ok(hiddenStatus.arrows.every(d=>d!=='none'));
        assert.equal(hiddenStatus.cardBorder, hiddenStatus.regularBorder, 'hidden state must not leak via card border');
        assert.equal(hiddenStatus.summary, '1', 'overview totals should remain visible');
        // Rerender must not expose the metrics while the preference remains enabled.
        await cdp.eval(`document.querySelector('#serviceSearch').value='proxmox';document.querySelector('#serviceSearch').dispatchEvent(new Event('input'))`);
        assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.service-card .service-metrics')).display`), 'none');
        await cdp.eval(`document.querySelector('#serviceSearch').value='';document.querySelector('#serviceSearch').dispatchEvent(new Event('input'))`);
        await cdp.eval(`(() => {const cb=document.querySelector('#hideServiceStatus');cb.checked=false;cb.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.service-card .service-metrics')).display`),'block');
        assert.ok(['flex','inline-flex'].includes(await cdp.eval(`getComputedStyle(document.querySelector('.card-footer .status')).display`)));
        assert.equal(await cdp.eval(`localStorage.getItem('dashboard-hide-status')`),'false');
        // V4.2.4: a real full-width section with only two services must use
        // *all* available horizontal space, in view mode as well as Edit Mode.
        const initialTwoCardFill = await cdp.eval(String.raw`(() => {
            const grid=document.querySelector('.dashboard-section .services-grid');
            const cards=[...grid.children].map(c=>c.getBoundingClientRect());
            const area=grid.getBoundingClientRect();
            return {gridWidth:area.width, leftGap:cards[0].left-area.left,
                rightGap:area.right-cards[cards.length-1].right,
                cardWidths:cards.map(c=>c.width)};
        })()`);
        assert.ok(initialTwoCardFill.gridWidth > 750, JSON.stringify(initialTwoCardFill));
        assert.ok(initialTwoCardFill.cardWidths.every(w=>w > initialTwoCardFill.gridWidth*0.40),
            `Two sparse cards should split the section width: ${JSON.stringify(initialTwoCardFill)}`);
        assert.ok(Math.abs(initialTwoCardFill.leftGap) < 2 && Math.abs(initialTwoCardFill.rightGap) < 2,
            `Sparse cards leave unused columns: ${JSON.stringify(initialTwoCardFill)}`);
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
        assert.equal(await cdp.eval(`document.querySelector('#searchEngineHint').classList.contains('hidden')`),false,
            'Show discreet search engine hint in Edit Mode');
        const desktopHintLayout = await cdp.eval(`(() => {
            const hint=document.querySelector('#searchEngineHint').getBoundingClientRect();
            const input=document.querySelector('#webSearchForm').getBoundingClientRect();
            const menu=document.querySelector('#searchEngineMenu').parentElement.getBoundingClientRect();
            return {right:hint.right, left:input.left, vCenter:Math.abs((hint.top+hint.bottom)/2-(input.top+input.bottom)/2),
                menuLeft:menu.left, inputWidth:input.width, docWidth:document.documentElement.scrollWidth, viewport:innerWidth};
        })()`);
        assert.ok(desktopHintLayout.right + 4 <= desktopHintLayout.left,
            `Edit Mode tip should be left of the search field: ${JSON.stringify(desktopHintLayout)}`);
        assert.ok(desktopHintLayout.vCenter < 8, `Edit Mode hint should be vertically centered: ${JSON.stringify(desktopHintLayout)}`);
        assert.ok(desktopHintLayout.inputWidth >= 350, `Search field must remain usable: ${JSON.stringify(desktopHintLayout)}`);
        assert.ok(desktopHintLayout.docWidth <= desktopHintLayout.viewport + 1,
            `Tip must not cause horizontal overflow: ${JSON.stringify(desktopHintLayout)}`);
        console.log('Edit Mode search hint is aligned left of the search input on desktop');
        if (process.env.DASHBOARD_SEARCH_HINT_SCREENSHOT) {
            const shot=await cdp.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
            fs.writeFileSync(process.env.DASHBOARD_SEARCH_HINT_SCREENSHOT,Buffer.from(shot.data,'base64'));
        }
        // Edit Mode phone preview must reflect Hide status as well.
        assert.ok(await cdp.eval(`document.querySelectorAll('.phone-service > small').length > 0`));
        await cdp.eval(`(() => {const e=document.querySelector('#hideServiceStatus');e.checked=true;e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.phone-service > small')).display`), 'none');
        await cdp.eval(`(() => {const e=document.querySelector('#hideServiceStatus');e.checked=false;e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        assert.notEqual(await cdp.eval(`getComputedStyle(document.querySelector('.phone-service > small')).display`), 'none');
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
        // V4.2.5: a bookmark automatically obtains a safely cached local favicon.
        await waitUntil(async () => cdp.eval(`document.querySelector('#bookmarkHostIcon')?.value === 'fav:'+'a'.repeat(64)+'.png'`), "bookmark favicon selected");
        // In this about:blank test browser, image URLs cannot load. The icon
        // selection is persisted; the real /favicons/ endpoint is API-tested.
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkDuplicateWarning') === null`), true);
        await cdp.eval(`document.querySelector('#bookmarkHostForm').requestSubmit()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[0].items.length === 3 && document.querySelector('#modalOverlay').classList.contains('hidden')`), "bookmark saved");
        assert.equal(await cdp.eval(`window.__mockApi.config.sections[0].items[2].url`), 'https://admin.example.net/ui');
        assert.equal(await cdp.eval(`window.__mockApi.config.sections[0].items[2].icon`), 'fav:'+'a'.repeat(64)+'.png');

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
        // Manual Add Host: favicon is proposed on URL change, but a user's
        // subsequent explicit icon selection must not be overwritten.
        await cdp.eval(`document.querySelector('#newHostUrl').value='https://news.example.net/page'; document.querySelector('#newHostUrl').dispatchEvent(new Event('change',{bubbles:true}));`);
        await waitUntil(async () => cdp.eval(`document.querySelector('#newHostIcon').value === 'fav:'+'a'.repeat(64)+'.png'`), 'manual host favicon selected');
        await cdp.eval(`document.querySelector('#newHostIcon').value='🌍';document.querySelector('#newHostIcon').dispatchEvent(new Event('change',{bubbles:true}));`);
        await cdp.eval(`document.querySelector('#newHostUrl').value='https://different.example.net/';document.querySelector('#newHostUrl').dispatchEvent(new Event('change',{bubbles:true}));`);
        assert.equal(await cdp.eval(`document.querySelector('#newHostIcon').value`), '🌍');
        await cdp.eval(`document.querySelector('.editor-drawer-header button').click()`);
        const twoColumnLayout = await cdp.eval(`(() => { const [a,b] = [...document.querySelectorAll('.dashboard-section')].map(s=>s.getBoundingClientRect()); return {sameRow: Math.abs(a.top-b.top) < 2, aWidth:a.width, bWidth:b.width, gap:b.left-a.right, dashboardWidth:document.querySelector('#dashboard').getBoundingClientRect().width,gap:parseFloat(getComputedStyle(document.querySelector('#dashboard')).columnGap)};})()`);
        assert.equal(twoColumnLayout.sameRow, true, JSON.stringify(twoColumnLayout));
        assert.ok(Math.abs(twoColumnLayout.aWidth + twoColumnLayout.bWidth + twoColumnLayout.gap - twoColumnLayout.dashboardWidth) < 2, JSON.stringify(twoColumnLayout));
        // V4.2.4 regression: responsive service grids MUST fill free horizontal
        // space instead of reserving invisible auto-fill columns. Verify all
        // continuous slider scales with one, two and seven cards, and a very narrow section.
        const fluidCardWidths = await cdp.eval(String.raw`(() => {
            const section=document.createElement('section');
            section.className='dashboard-section';
            section.style.width='800px';
            const grid=document.createElement('div'); grid.className='services-grid';
            section.append(grid); document.body.append(section);
            const original=document.querySelector('#dashboard .service-card');
            const rows=[];
            for (const scale of [25,35,50,75,100,150]) {
                const input=document.querySelector('#layoutScale');
                input.value=String(scale);
                input.dispatchEvent(new Event('input'));
                grid.replaceChildren(original.cloneNode(true));
                const available=grid.getBoundingClientRect().width;
                const one=grid.firstChild.getBoundingClientRect().width;
                grid.append(original.cloneNode(true));
                const two=[...grid.children].map(c=>c.getBoundingClientRect().width);
                for (let i=2;i<7;i++) grid.append(original.cloneNode(true));
                const crowded=grid.firstChild.getBoundingClientRect().width;
                section.style.width='280px';
                const narrowAvailable=grid.getBoundingClientRect().width;
                const narrowCards=[...grid.children].map(c=>c.getBoundingClientRect());
                const narrowOverflow=narrowCards.some(rect=>rect.width>narrowAvailable+1 ||
                    rect.right>grid.getBoundingClientRect().right+1);
                rows.push({scale, available, one, two, crowded, narrowAvailable, narrowOverflow});
                section.style.width='800px';
            }
            const input=document.querySelector('#layoutScale');
            input.value='100';input.dispatchEvent(new Event('input'));
            section.remove();
            return rows;
        })()`);
        for (const sample of fluidCardWidths) {
            assert.ok(Math.abs(sample.one-sample.available) < 2,
                `Single card must fill its whole section (${sample.scale}): ${JSON.stringify(sample)}`);
            assert.ok(sample.two.every(width=>width>sample.available*0.43) &&
                Math.abs(sample.two[0]-sample.two[1])<2,
                `Two cards must divide the available width (${sample.scale}): ${JSON.stringify(sample)}`);
            assert.ok(sample.crowded>0 && sample.crowded<=sample.available && !sample.narrowOverflow,
                `Crowded/narrow layout must not overflow (${sample.scale}): ${JSON.stringify(sample)}`);
        }

        const ultraCardWidth = fluidCardWidths.find(row=>row.scale===25);
        const formerMinimumCardWidth = fluidCardWidths.find(row=>row.scale===50);
        assert.ok(ultraCardWidth.crowded < formerMinimumCardWidth.crowded - 15,
            '25% layout must actually allow significantly narrower service cards than 50%: '+JSON.stringify(fluidCardWidths));

        // V4.2.3 regression: two side-by-side sections with 6 versus 7 cards
        // must give every card an equal height and align corresponding rows.
        // Different-length descriptions force unequal natural card heights.
        const originalGridCounts = await cdp.eval(String.raw`(() => {
            const grids = [...document.querySelectorAll('.dashboard-section .services-grid')].slice(0, 2);
            const counts = grids.map(grid => grid.children.length);
            for (const [index, grid] of grids.entries()) {
                const first = grid.querySelector('.service-card');
                while (grid.children.length < (index === 0 ? 6 : 7)) {
                    const clone = first.cloneNode(true);
                    clone.classList.add('fixture-service');
                    clone.querySelector('.card-title').textContent = 'Extra card ' + grid.children.length;
                    clone.querySelector('.card-description').textContent = index === 1 && grid.children.length === 6
                        ? 'A much longer description deliberately wraps over several lines to give this card a taller intrinsic height, without any fixed height assumptions.'
                        : 'Short service';
                    grid.append(clone);
                }
            }
            window.dispatchEvent(new Event('resize'));
            return counts;
        })()`);
        const rowParity = async () => await cdp.eval(String.raw`(() => {
            const grids = [...document.querySelectorAll('.dashboard-section .services-grid')].slice(0, 2);
            const cardRows = grids.map(grid => {
                const cards = [...grid.children];
                const cols = getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length;
                return {cols, heights:cards.map(card => card.getBoundingClientRect().height),
                    rowTops: cards.filter((_, i) => i % cols === 0).map(card => card.getBoundingClientRect().top),
                    trackHeight:grid.style.gridAutoRows};
            });
            return {counts: grids.map(g=>g.children.length), cardRows};
        })()`);
        await waitUntil(async () => {
            const p = await rowParity();
            return p.counts.join(',') === '6,7' && p.cardRows.every(g=>g.trackHeight.endsWith('px'));
        }, 'six versus seven service rows aligned');
        for (const scale of [25,35,50,75,100,150]) {
            await cdp.eval(`(() => {
                const control=document.querySelector('#layoutScale');
                control.value=${scale};
                control.dispatchEvent(new Event('input'));
            })()`);
            await waitUntil(async () => {
                const p = await rowParity();
                return p.cardRows.every(g => g.trackHeight.endsWith('px'));
            }, `synchronized ${scale}% service rows`);
            const parity = await rowParity();
            if (scale === 25 && process.env.DASHBOARD_LAYOUT_25_SCREENSHOT) {
                await cdp.eval(`(() => {const e=document.querySelector('#cardFontSize');e.value='80';e.dispatchEvent(new Event('input'));})()`);
                await cdp.eval('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
                const shot=await cdp.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
                fs.writeFileSync(process.env.DASHBOARD_LAYOUT_25_SCREENSHOT,Buffer.from(shot.data,'base64'));
                await cdp.eval(`(() => {const e=document.querySelector('#cardFontSize');e.value='130';e.dispatchEvent(new Event('input'));})()`);
            }
            if (scale === 100 && process.env.DASHBOARD_CARD_ROWS_SCREENSHOT) {
                const shot = await cdp.call('Page.captureScreenshot', {format:'png', captureBeyondViewport:true});
                fs.writeFileSync(process.env.DASHBOARD_CARD_ROWS_SCREENSHOT, Buffer.from(shot.data, 'base64'));
            }
            const allHeights = parity.cardRows.flatMap(g => g.heights);
            assert.ok(allHeights.every(h => Math.abs(h-allHeights[0]) < 1.5),
                `${scale}%: heights differ: ${JSON.stringify(parity)}`);
            assert.ok(parity.cardRows.every(g=>g.cols >= 1), JSON.stringify(parity));
            const overlapRows = Math.min(...parity.cardRows.map(g=>g.rowTops.length));
            for (let index=0; index<overlapRows; index++) {
                assert.ok(Math.abs(parity.cardRows[0].rowTops[index]-parity.cardRows[1].rowTops[index]) < 2,
                    `${scale}%: card row ${index} does not line up: ${JSON.stringify(parity)}`);
            }
        }
        await cdp.eval(`(() => {
            document.querySelector('#layoutScale').value='100';
            document.querySelector('#layoutScale').dispatchEvent(new Event('input'));
            for (const fixture of document.querySelectorAll('.fixture-service')) fixture.remove();
            window.dispatchEvent(new Event('resize'));
        })()`);
        await waitUntil(async () => {
            const p=await rowParity();
            return p.counts.join(',') === originalGridCounts.join(',');
        }, 'temporary 6-vs-7 fixtures removed');
        // Let the card alignment animation frame settle before pointer hit-testing.
        await cdp.eval('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');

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
        // Regression: move an existing host into a newly created EMPTY section.
        const emptyDropTarget = await cdp.eval(`(() => { const section = document.querySelectorAll('.dashboard-section')[2]; const grid = section.querySelector('.services-grid'); const s = section.getBoundingClientRect(); const g = grid.getBoundingClientRect(); return {items:window.__mockApi.config.sections[2].items.length, sectionHeight:s.height,gridHeight:g.height}; })()`);
        assert.equal(emptyDropTarget.items, 0, 'new section must start empty');
        console.log('Empty target geometry:', JSON.stringify(emptyDropTarget));
        await cdp.eval(String.raw`(() => {
            const transfer = new DataTransfer();
            const handle = document.querySelector('.service-card[data-section-index="0"] .card-drag-handle');
            handle.dispatchEvent(new DragEvent('dragstart', { bubbles:true, cancelable:true, dataTransfer:transfer }));
            const emptySection = document.querySelectorAll('.dashboard-section')[2];
            const accepted = emptySection.dispatchEvent(new DragEvent('dragover', { bubbles:true, cancelable:true, dataTransfer:transfer }));
            window.__emptySectionDragoverAccepted = !accepted;
            emptySection.dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, dataTransfer:transfer }));
            handle.dispatchEvent(new DragEvent('dragend', { bubbles:true, cancelable:true, dataTransfer:transfer }));
        })()`);
        assert.equal(await cdp.eval(`window.__emptySectionDragoverAccepted`), true, 'empty section must accept host dragover');
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[2].items.length === 1`), 'host dropped into empty section');
        // Move it back so all existing UI regression assertions keep their original fixtures.
        await cdp.eval(String.raw`(() => {
            const transfer=new DataTransfer();
            const handle=document.querySelector('.service-card[data-section-index="2"] .card-drag-handle');
            handle.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:transfer}));
            document.querySelectorAll('.dashboard-section')[0].dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
            handle.dispatchEvent(new DragEvent('dragend',{bubbles:true,cancelable:true,dataTransfer:transfer}));
        })()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[2].items.length === 0`), 'host moved back to original section');
        // The placeholder grid itself must also accept the internal drag, not just section whitespace.
        await cdp.eval(String.raw`(() => {
            const transfer = new DataTransfer();
            const handle = document.querySelector('.service-card[data-section-index="0"] .card-drag-handle');
            handle.dispatchEvent(new DragEvent('dragstart', { bubbles:true, cancelable:true, dataTransfer:transfer }));
            const grid = document.querySelectorAll('.dashboard-section')[2].querySelector('.services-grid');
            window.__emptyGridDragoverAccepted = !grid.dispatchEvent(new DragEvent('dragover', { bubbles:true, cancelable:true, dataTransfer:transfer }));
            grid.dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, dataTransfer:transfer }));
            handle.dispatchEvent(new DragEvent('dragend', { bubbles:true, cancelable:true, dataTransfer:transfer }));
        })()`);
        assert.equal(await cdp.eval(`window.__emptyGridDragoverAccepted`), true, 'empty grid must accept host dragover');
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[2].items.length === 1`), 'host dropped on empty grid');
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkHostForm') === null`), true, 'internal drop must not trigger bookmark import');
        await cdp.eval(String.raw`(() => {
            const transfer=new DataTransfer();
            const handle=document.querySelector('.service-card[data-section-index="2"] .card-drag-handle');
            handle.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:transfer}));
            document.querySelectorAll('.dashboard-section')[0].querySelector('.services-grid').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
            handle.dispatchEvent(new DragEvent('dragend',{bubbles:true,cancelable:true,dataTransfer:transfer}));
        })()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[2].items.length === 0`), 'host restored from empty grid');
        assert.equal(await cdp.eval(`document.querySelector('#bookmarkHostForm') === null`), true, 'reorder drop must not invoke bookmark import');
        for (const [index, width] of [[0,31.67],[1,32.13],[2,36.20]]) {
            await cdp.eval(`document.querySelectorAll('.dashboard-section')[${index}].querySelector('.section-actions button').click()`);
            await cdp.eval(`document.querySelector('#sectionWidthPercent').value=${JSON.stringify(String(width))}; document.querySelector('#sectionForm').requestSubmit()`);
            await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[${index}].widthPercent === ${width} && document.querySelectorAll('.dashboard-section').length === 3`), 'three-column width saved');
        }
        const threeColumnLayout = await cdp.eval(`(() => { const r=[...document.querySelectorAll('.dashboard-section')].map(s=>s.getBoundingClientRect()); return {tops:r.map(x=>x.top),widths:r.map(x=>x.width),sum:r.reduce((sum,x)=>sum+x.width,0),dashboardWidth:document.querySelector('#dashboard').getBoundingClientRect().width,gap:parseFloat(getComputedStyle(document.querySelector('#dashboard')).columnGap)};})()`);
        assert.ok(threeColumnLayout.tops.every(y=>Math.abs(y-threeColumnLayout.tops[0])<2),JSON.stringify(threeColumnLayout));
        assert.ok(Math.abs(threeColumnLayout.sum+2*threeColumnLayout.gap-threeColumnLayout.dashboardWidth)<2,JSON.stringify(threeColumnLayout));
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
        // Recheck the wrapper-based view mode, not just Edit Mode's article cards.
        const viewGridCounts = await cdp.eval(String.raw`(() => {
            const grids=[...document.querySelectorAll('.dashboard-section .services-grid')].slice(1,3);
            const original=grids.map(g=>g.children.length);
            grids.forEach((grid,index) => {
                const base=grid.querySelector('.service-card-shell') || document.querySelector('.service-card-shell');
                while (grid.children.length < (index === 0 ? 6 : 7)) {
                    const clone=base.cloneNode(true);
                    clone.classList.add('fixture-view-service');
                    clone.querySelector('.card-description').textContent = index === 1 && grid.children.length === 6
                        ? 'Long service details wrap to several lines in one card, while all other cards keep short descriptions.'
                        : 'Short text';
                    grid.append(clone);
                }
            });
            window.dispatchEvent(new Event('resize'));
            return original;
        })()`);
        await cdp.eval('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        await waitUntil(async () => cdp.eval(`(() => {
            const grids=[...document.querySelectorAll('.dashboard-section .services-grid')].slice(1,3);
            const tiles=grids.flatMap(grid=>[...grid.children]);
            const heights=tiles.map(tile=>tile.getBoundingClientRect().height);
            return grids.map(g=>g.children.length).join(',')==='6,7' &&
                grids.every(g=>g.style.gridAutoRows.endsWith('px')) &&
                heights.every(h=>Math.abs(h-heights[0])<1.5);
        })()`), 'six versus seven view-mode cards share a common height');
        await cdp.eval(`(() => {
            for (const fixture of document.querySelectorAll('.fixture-view-service')) fixture.remove();
            window.dispatchEvent(new Event('resize'));
        })()`);
        await waitUntil(async () => {
            const counts=await cdp.eval(`[...document.querySelectorAll('.dashboard-section .services-grid')].slice(1,3).map(g=>g.children.length)`);
            return counts.join(',')===viewGridCounts.join(',');
        }, 'view-mode fixture cleanup');
        // On narrow screens, saved widths are ignored visually (but not discarded).
        await cdp.call('Emulation.setDeviceMetricsOverride',{width:600,height:960,deviceScaleFactor:1,mobile:false});
        const mobileWidths = await cdp.eval(`(() => { const main=document.querySelector('#dashboard').getBoundingClientRect(); return Array.from(document.querySelectorAll('.dashboard-section'),s=>({width:s.getBoundingClientRect().width,main:main.width}));})()`);
        assert.ok(mobileWidths.every(s=>Math.abs(s.width-s.main)<2),JSON.stringify(mobileWidths));
        assert.equal(await cdp.eval(`window.__mockApi.config.sections[1].widthPercent`),32.13);

        // On mobile the editor remains a bounded centered popup.
        await cdp.eval(`document.querySelector('#editModeButton').click()`);
        await waitUntil(async () => cdp.eval(`document.body.classList.contains('edit-mode')`),'reopen edit on mobile');
        const mobileHintLayout = await cdp.eval(`(() => {
            const hint=document.querySelector('#searchEngineHint').getBoundingClientRect();
            const form=document.querySelector('#webSearchForm').getBoundingClientRect();
            return {left:hint.left, formLeft:form.left, bottom:hint.bottom, formTop:form.top,
                formWidth:form.width, scroll:document.documentElement.scrollWidth, viewport:innerWidth};
        })()`);
        assert.ok(mobileHintLayout.bottom + 2 <= mobileHintLayout.formTop &&
            Math.abs(mobileHintLayout.left-mobileHintLayout.formLeft) < 2 &&
            mobileHintLayout.formWidth > mobileHintLayout.viewport * 0.8 &&
            mobileHintLayout.scroll <= mobileHintLayout.viewport + 2,
            `Mobile search hint must be left-aligned above an unhindered search field: ${JSON.stringify(mobileHintLayout)}`);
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

        // Responsive viewport regression: percentages are stored as logical
        // configuration values, never rewritten by a phone/tablet/4K reflow.
        await cdp.eval(`document.querySelector('#editorBackdrop').click()`);
        await cdp.eval(`document.querySelectorAll('.dashboard-section')[0].querySelector('.section-actions button').click()`);
        await cdp.eval(`document.querySelector('#sectionWidthPercent').value='31.67'; document.querySelector('#sectionForm').requestSubmit()`);
        await waitUntil(async () => cdp.eval(`window.__mockApi.config.sections[0].widthPercent === 31.67`), 'test widths restored to three-column desktop row');
        const savedWidths = await cdp.eval(`window.__mockApi.config.sections.map(s=>s.widthPercent)`);
        await cdp.eval(`document.querySelector('#toolbarExitButton').click()`);
        // Clear persistent test notifications before collecting visual snapshots.
        await cdp.eval(`document.querySelector('#toastContainer').replaceChildren()`);
        // Both normal monitoring view and editing view must preserve the layout.
        for (const width of [360,390,600,820,1024,1440,1920,2560,3440,3840,390,1520]) {
            await cdp.call('Emulation.setDeviceMetricsOverride',{width,height:width<=420?844:1100,deviceScaleFactor:width>2000?2:1,mobile:false});
            // Wait for CSS media queries, ResizeObserver and async row alignment.
            await cdp.eval(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))`);
            const layout = await cdp.eval(String.raw`(() => {
                const dashboard=document.querySelector('#dashboard');
                const db=dashboard.getBoundingClientRect();
                const sections=[...dashboard.querySelectorAll(':scope > .dashboard-section')].map(el=>{
                    const r=el.getBoundingClientRect();
                    const grid=el.querySelector('.services-grid');
                    return {x:r.x,y:r.y,width:r.width,right:r.right,top:r.top,bottom:r.bottom,
                        cardWidths:[...grid.children].map(c=>c.getBoundingClientRect().width),
                        iconSizes:[...grid.querySelectorAll('.card-icon')].map(c=>c.getBoundingClientRect().width)};
                });
                return {
                    screen:innerWidth, clientWidth:document.documentElement.clientWidth,
                    scrollWidth:document.documentElement.scrollWidth,
                    dashX:db.left,dashWidth:db.width,dashRight:db.right,
                    columnGap:parseFloat(getComputedStyle(dashboard).columnGap),
                    summaryCols:getComputedStyle(document.querySelector('.stats-grid')).gridTemplateColumns.split(' ').length,
                    sections,
                    savedPct:window.__mockApi.config.sections.map(s=>s.widthPercent)
                };
            })()`);
            assert.equal(layout.screen,width, JSON.stringify(layout));
            assert.deepEqual(layout.savedPct,savedWidths, 'viewport resizing must not persist new section widths');
            assert.ok(layout.dashX>=0 && layout.dashRight<=width+1, `dashboard outside viewport ${JSON.stringify(layout)}`);
            assert.ok(layout.sections.every(x => x.x>=layout.dashX-1 && x.right<=layout.dashRight+1 && x.cardWidths.every(w=>w>120)),
                `section/card clipped at ${width}: ${JSON.stringify(layout)}`);
            assert.ok(layout.scrollWidth<=layout.clientWidth+2, `horizontal scrolling at ${width}: ${JSON.stringify(layout)}`);
            if (width<=760) {
                assert.ok(layout.sections.every(x=>Math.abs(x.width-layout.dashWidth)<2), `mobile sections must use full width at ${width}: ${JSON.stringify(layout)}`);
                assert.equal(layout.summaryCols,2);
            }
            if (width>=1440) {
                assert.ok(layout.sections.every(x=>Math.abs(x.top-layout.sections[0].top)<2),
                    `all three sections should remain side by side at ${width}: ${JSON.stringify(layout)}`);
                assert.ok(layout.sections.every(x=>Math.abs(x.bottom-layout.sections[0].bottom)<2),
                    `bottom alignment broken at ${width}: ${JSON.stringify(layout)}`);
            }
            if ([390,3440].includes(width)) {
                for (const scale of [25,50,150,100]) {
                    await cdp.eval(`(() => {const e=document.querySelector('#layoutScale'); e.value=${scale};e.dispatchEvent(new Event('input'));})()`);
                    await cdp.eval(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
                    const modeLayout=await cdp.eval(`(() => ({
                        outside:document.documentElement.scrollWidth>document.documentElement.clientWidth+2,
                        negative:[...document.querySelectorAll('.service-card')].some(card=>card.getBoundingClientRect().width<(${scale}===25?110:120)),
                        widths:[...document.querySelectorAll('.dashboard-section')].map(section=>section.getBoundingClientRect().width)
                    }))()`);
                    assert.ok(!modeLayout.outside && !modeLayout.negative,
                        `layout ${scale}% overflows at ${width}: ${JSON.stringify(modeLayout)}`);
                }
            }
            if ([390,1440,3440].includes(width)) {
                // Font scaling must remain readable and responsive at both
                // extremes of the independent layout slider. In particular,
                // increasing text must not clip metrics or cause sideways scroll.
                for (const layout of [25,50,100,150]) {
                    for (const font of [80,130,180]) {
                        await cdp.eval(`(() => {
                            let el=document.querySelector('#layoutScale');el.value=${layout};el.dispatchEvent(new Event('input'));
                            el=document.querySelector('#hostnameFontSize');el.value=${font};el.dispatchEvent(new Event('input'));
                            el=document.querySelector('#cardFontSize');el.value=${font};el.dispatchEvent(new Event('input'));
                        })()`);
                        await cdp.eval(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
                        const geometry=await cdp.eval(`(() => ({
                            bodyOverflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+2,
                            // Scroll sizes include the decorative ::after glow outside the tile.
                            // Inspect actual text blocks to detect clipping instead.
                            contentOverflow:[...document.querySelectorAll('.service-card')].some(card=>{
                                const bounds=card.getBoundingClientRect();
                                return [...card.querySelectorAll('.card-title,.card-description,.service-metrics,.card-footer .status')].some(node=>{
                                    const rect=node.getBoundingClientRect();
                                    return rect.left<bounds.left-2 || rect.right>bounds.right+2 || rect.top<bounds.top-2 || rect.bottom>bounds.bottom+2;
                                });
                            }),
                            fonts:[...document.querySelectorAll('.service-card .service-metrics')].map(e=>parseFloat(getComputedStyle(e).fontSize)),
                            visibleMetrics:[...document.querySelectorAll('.service-card .service-metrics')].every(e=>getComputedStyle(e).display!=='none'),
                            sections:[...document.querySelectorAll('.dashboard-section')].map(e=>e.getBoundingClientRect().width)
                        }))()`);
                        assert.ok(!geometry.bodyOverflow && !geometry.contentOverflow && geometry.visibleMetrics,
                            `font ${font}%, layout ${layout}%, viewport ${width}px: ${JSON.stringify(geometry)}`);
                        assert.ok(geometry.fonts.length>0 && geometry.fonts.every(x=>x>=11),
                            `font metrics unreadable at ${width}px: ${JSON.stringify(geometry)}`);
                    }
                }
                await cdp.eval(`(() => {
                    let e=document.querySelector('#layoutScale');e.value='100';e.dispatchEvent(new Event('input'));
                    e=document.querySelector('#hostnameFontSize');e.value='130';e.dispatchEvent(new Event('input'));
                    e=document.querySelector('#cardFontSize');e.value='130';e.dispatchEvent(new Event('input'));
                })()`);
                await cdp.eval(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
            }
            if (process.env.DASHBOARD_RESPONSIVE_SCREENSHOT_DIR && [390,1440,3440].includes(width)) {
                const screenshot = await cdp.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
                const out=path.join(process.env.DASHBOARD_RESPONSIVE_SCREENSHOT_DIR,`responsive-${width}.png`);
                fs.mkdirSync(path.dirname(out),{recursive:true});
                fs.writeFileSync(out,Buffer.from(screenshot.data,'base64'));
            }
        }
        await cdp.eval(`document.querySelector('#editModeButton').click()`);
        await waitUntil(async () => cdp.eval(`document.body.classList.contains('edit-mode')`), 'edit mode after viewport transitions');
        const editModeWidths=await cdp.eval(`window.__mockApi.config.sections.map(s=>s.widthPercent)`);
        assert.deepEqual(editModeWidths,savedWidths);
        assert.deepEqual(cdp.exceptions, []);
        console.log("Offline Chromium UI test passed: live search engine selection, summary Last check, three independent 25–150% layout, 80–180% hostname and status/info font size sliders, enlarged default card text/metrics, legacy preference migration, hide status, favicon/security flows, responsive 360–3840px viewports, card alignment and saved section widths.");
    } finally {
        if (cdp) cdp.close();
        browser.kill('SIGTERM');
        await sleep(200);
        if (browser.exitCode === null) browser.kill('SIGKILL');
        fs.rmSync(profile, {recursive:true,force:true,maxRetries:3});
    }
}
main().catch(error => { console.error(error.stack || error); process.exitCode=1; });
