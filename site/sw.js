"use strict";
// Minimal service worker: makes the dashboard installable and caches only the static app shell.
// API responses (config, status, history) are deliberately NEVER cached: they may be private.
const CACHE = "dsdashboard-shell-v1";
const SHELL = ["/", "/app.js", "/style.css", "/icon.svg", "/manifest.json"];

self.addEventListener("install", event => {
    event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
    event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
    const url = new URL(event.request.url);
    if (event.request.method !== "GET" || url.origin !== location.origin || !SHELL.includes(url.pathname)) return;
    // Network first so updates are picked up immediately; cache only as an offline fallback for the shell.
    event.respondWith(fetch(event.request).then(response => {
        const copy = response.clone();
        if (response.ok) caches.open(CACHE).then(cache => cache.put(event.request, copy));
        return response;
    }).catch(() => caches.match(event.request)));
});
