(() => {
    "use strict";

    const REFRESH_INTERVAL_MS = 30000;
    const SECTION_GAP_PX = 18;
    const SECTION_MIN_WIDTH_PX = 280;
    const SECTION_MIN_PERCENT = 5;
    const LAYOUT_SCALE_MIN = 25;
    const LAYOUT_SCALE_MAX = 150;
    const CARD_FONT_MIN = 80;
    const CARD_FONT_MAX = 180;
    const CARD_FONT_DEFAULT = 130; // Initial sizes preserve the current V4.2.10 card typography.
    // Whitelisted HTTPS endpoints only: never accept a user-supplied URL as a search destination.
    // Search destinations and query parameter names are fixed, trusted HTTPS constants.
    // Build the full search-result URL before opening a new tab; do not rely on
    // the provider homepage handling a generic form submission.
    const SEARCH_ENGINES = Object.freeze([
        { id: "google", name: "Google", url: "https://www.google.com/search", param: "q", mark: "G" },
        { id: "bing", name: "Bing", url: "https://www.bing.com/search", param: "q", mark: "b" },
        { id: "duckduckgo", name: "DuckDuckGo", url: "https://duckduckgo.com/", param: "q", mark: "D" },
        { id: "yahoo", name: "Yahoo", url: "https://search.yahoo.com/search", param: "p", mark: "Y" },
        { id: "brave", name: "Brave Search", url: "https://search.brave.com/search", param: "q", mark: "B" },
        { id: "ecosia", name: "Ecosia", url: "https://www.ecosia.org/search", param: "q", mark: "E" },
        { id: "startpage", name: "Startpage", url: "https://www.startpage.com/sp/search", param: "query", mark: "S" },
        { id: "qwant", name: "Qwant", url: "https://www.qwant.com/", param: "q", mark: "Q" }
    ]);
    function normalizeSearchEngine(value) {
        return SEARCH_ENGINES.some(engine => engine.id === value) ? value : "google";
    }

    function buildSearchResultUrl(engine, query) {
        // Static allowlisted URLs only, with the entire query URL-encoded by
        // URLSearchParams. The search term can never become a destination URL.
        const destination = new URL(engine.url);
        destination.searchParams.set(engine.param, query.trim());
        if (engine.id === "duckduckgo") destination.searchParams.set("ia", "web");
        if (engine.id === "qwant") destination.searchParams.set("t", "web");
        return destination.href;
    }


    function normalizeCardFontSize(value) {
        if (value === null || value === undefined || value === "") return CARD_FONT_DEFAULT;
        const parsed = Number(value);
        return Number.isFinite(parsed)
            ? Math.min(CARD_FONT_MAX, Math.max(CARD_FONT_MIN, Math.round(parsed)))
            : CARD_FONT_DEFAULT;
    }

    function savedHostnameFontSize() {
        const selected = localStorage.getItem("dashboard-hostname-font-size");
        if (selected !== null) return normalizeCardFontSize(selected);
        // The previous Font size slider affected the hostname too: keep its
        // current size until the user chooses a distinct hostname preference.
        return normalizeCardFontSize(localStorage.getItem("dashboard-card-font-size"));
    }

    function normalizeLayoutScale(value) {
        if (value === null || value === undefined || value === "") return 100;
        const parsed = Number(value);
        return Number.isFinite(parsed)
            ? Math.min(LAYOUT_SCALE_MAX, Math.max(LAYOUT_SCALE_MIN, Math.round(parsed)))
            : 100;
    }

    function savedLayoutScale() {
        const saved = localStorage.getItem("dashboard-layout-scale");
        if (saved !== null) return normalizeLayoutScale(saved);
        // Migrate the former three layout choices without changing any config.json.
        const previous = localStorage.getItem("dashboard-layout");
        return { compact: 75, normal: 100, large: 135 }[previous] ?? 100;
    }

    function normalizeSectionWidth(value) {
        const width = Number(value);
        return value !== undefined && value !== null && value !== "" && Number.isFinite(width)
            && width >= SECTION_MIN_PERCENT && width <= 100 ? Math.round(width * 100) / 100 : 100;
    }

    const ICONS = [
  "🖥️", "💻", "🖨️", "🖱️", "⌨️", "💾", "💿", "📀", "🧮", "🔌",
  "🔋", "🪫", "⚡", "🧰", "🔧", "🪛", "⚙️", "🛠️", "🧲", "🌡️",
  "🌀", "📟", "🧱", "📦", "🗃️", "🏗️", "🧩", "🔄", "🔀", "☁️",
  "🏢", "🚀", "🐳", "🐙", "☸️", "⚓", "🚢", "🧊", "🗂️", "🔁",
  "🐧", "🌐", "🛜", "📡", "📶", "🔗", "🛰️", "🗼", "🌍", "🌎",
  "🌏", "🕸️", "↔️", "↕️", "📲", "🛡️", "💽", "🗄️", "📁", "📂",
  "🪣", "🏦", "🗜️", "⏪", "⏮️", "🛟", "🔐", "🕒", "📅", "✅",
  "📤", "📥", "📊", "📈", "📉", "📋", "📑", "📜", "🔍", "🔎",
  "👁️", "🩺", "❤️", "💚", "💛", "🚨", "🔔", "🔕", "⚠️", "🚦",
  "⏱️", "🔒", "🔓", "🔑", "🗝️", "🚫", "⛔", "🕵️", "👮", "🪪",
  "❌", "🔏", "🪟", "🍎", "🤖", "🐚", "🌤️", "⛅", "🌩️", "⏰",
  "🧪", "🧬", "🐍", "📚", "📖", "📹", "🎥", "📷", "📸", "📺",
  "🎞️", "🎬", "🔴", "💡", "🎵", "🎶", "🎧", "🔊", "🔉", "🔇",
  "▶️", "⏯️", "⏸️", "⏹️", "🍿", "🟢", "🟡", "🟠", "🔵", "🟣",
  "⚪", "⚫", "🟤", "☑️", "✔️", "❎", "❗", "❓", "ℹ️", "🆗",
  "🆘"
];

    const SECTION_ICONS = ["▦", "⭐", ...ICONS];
    // Curated Dashboard Icons. Other icons can be used by entering their slug.
    // https://github.com/homarr-labs/dashboard-icons
    const DASHBOARD_ICON_NAMES = [
        "proxmox", "proxmox-light", "proxmox-backup-server", "docker", "portainer", "kubernetes", "helm", "podman",
        "synology", "truenas", "truenas-scale", "unraid", "openmediavault", "minio", "nextcloud", "filebrowser",
        "vmware", "esxi", "nutanix", "hyper-v", "virtualbox", "ubuntu", "debian", "alpine-linux", "linux", "windows", "linux-mint",
        "cisco", "unifi", "ubiquiti", "pfsense", "opnsense", "mikrotik", "openwrt", "tailscale", "wireguard", "nginx-proxy-manager",
        "traefik", "caddy", "nginx", "cloudflare", "adguard-home", "pihole", "technitium", "speedtest-tracker", "uptime-kuma",
        "checkmk", "zabbix", "grafana", "prometheus", "graylog", "loki", "influxdb", "netdata", "glances",
        "veeam", "duplicati", "restic", "borgbackup", "urbackup", "duplicacy",
        "jellyfin", "plex", "emby", "sonarr", "radarr", "prowlarr", "bazarr", "jellyseerr", "overseerr", "navidrome", "immich", "photoprism",
        "home-assistant", "homebridge", "node-red", "mosquitto", "zigbee2mqtt", "frigate", "scrypted",
        "vaultwarden", "bitwarden", "authentik", "authelia", "keycloak", "crowdsec", "wazuh",
        "github", "gitlab", "gitea", "forgejo", "jenkins", "ansible", "terraform", "n8n", "code-server", "vscode",
        "postgresql", "mysql", "mariadb", "mongodb", "redis", "elasticsearch", "opensearch", "adminer", "phpmyadmin",
        "homepage", "homarr", "dashy", "heimdall", "dockge", "dozzle", "watchtower", "portainer", "bookstack", "wikijs"
    ];
    // The built-in list is a fallback until the full upstream catalog loads.
    const DASHBOARD_ICONS = [...new Set(DASHBOARD_ICON_NAMES)].map(name => `di:${name}`);
    const DASHBOARD_ICON_INDEX_URL = "/api/icon-catalog";
    let dashboardIconCatalog = DASHBOARD_ICONS;
    let dashboardIconFormats = new Map();
    let dashboardIconCatalogPromise = null;

    function loadDashboardIconCatalog() {
        if (dashboardIconCatalogPromise) return dashboardIconCatalogPromise;
        dashboardIconCatalogPromise = fetch(DASHBOARD_ICON_INDEX_URL, { cache: "default" })
            .then(response => {
                if (!response.ok) throw new Error(`Icon catalog HTTP ${response.status}`);
                return response.json();
            })
            .then(catalog => {
                if (!catalog || !Array.isArray(catalog.icons) || catalog.icons.length < 100) {
                    throw new Error("Full icon index is not yet available");
                }
                dashboardIconFormats = new Map(Object.entries(catalog.formats || {}));
                dashboardIconCatalog = catalog.icons.map(slug => `di:${slug}`);
                return dashboardIconCatalog;
            })
            .catch(error => {
                console.warn("Unable to load full Dashboard Icons catalog; using built-in icons:", error);
                dashboardIconCatalog = DASHBOARD_ICONS;
                return dashboardIconCatalog;
            });
        return dashboardIconCatalogPromise;
    }
    const ALL_ICONS = [...new Set([...ICONS, ...DASHBOARD_ICONS])];
    const ALL_SECTION_ICONS = [...new Set([...SECTION_ICONS, ...DASHBOARD_ICONS])];
    const DASHBOARD_ICON_CDN = "/icons/";
    const DASHBOARD_ICON_PATTERN = /^di:([a-z0-9]+(?:-[a-z0-9]+)*)$/;
    const FAVICON_PATTERN = /^fav:([a-f0-9]{64})\.(png|ico|webp)$/;
    let faviconSettingsPromise = null;

    function iconIsFavicon(value) {
        return FAVICON_PATTERN.test(String(value || ""));
    }

    function faviconSettings() {
        if (!faviconSettingsPromise) {
            faviconSettingsPromise = apiFetch("/api/favicon-settings")
                .catch(() => ({ enabled: false }));
        }
        return faviconSettingsPromise;
    }

    function iconIsDashboard(value) {
        return DASHBOARD_ICON_PATTERN.test(String(value || ""));
    }

    function iconLabel(value) {
        return iconIsFavicon(value) ? "Website favicon (saved locally)" :
            iconIsDashboard(value) ? `Dashboard Icons: ${value.slice(3)}` : value;
    }

    function iconUrl(value) {
        const saved = String(value || "").match(FAVICON_PATTERN);
        if (saved) return `/favicons/${saved[1]}.${saved[2]}`;
        const match = String(value || "").match(DASHBOARD_ICON_PATTERN);
        return match ? `${DASHBOARD_ICON_CDN}${match[1]}.${dashboardIconFormats.get(match[1]) || "svg"}` : null;
    }

    function createIconNode(value, fallback = "🌐") {
        const url = iconUrl(value);
        if (!url) {
            const span = document.createElement("span");
            span.textContent = value || fallback;
            return span;
        }
        const img = document.createElement("img");
        img.className = "dashboard-icon-img";
        img.src = url;
        img.alt = iconIsFavicon(value) ? "Website icon" : value.slice(3).replace(/-/g, " ");
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        img.onerror = () => {
            // A missing local favicon must not trigger a remote or alternate fetch.
            if (iconIsFavicon(value)) {
                const replacement = document.createElement("span");
                replacement.textContent = fallback;
                replacement.title = "Saved favicon unavailable; check /data/favicon-cache";
                img.replaceWith(replacement);
                return;
            }
            // Some upstream icons have only a PNG or WebP version.
            const current = img.getAttribute("src") || "";
            const slug = value.slice(3);
            if (current.endsWith(".svg")) {
                img.src = `${DASHBOARD_ICON_CDN}${slug}.png`;
                return;
            }
            if (current.endsWith(".png")) {
                img.src = `${DASHBOARD_ICON_CDN}${slug}.webp`;
                return;
            }
            const replacement = document.createElement("span");
            replacement.textContent = fallback;
            replacement.title = `Icon unavailable: ${value}`;
            img.replaceWith(replacement);
        };
        return img;
    }

    function setIcon(element, value, fallback = "🌐") {
        element.replaceChildren(createIconNode(value, fallback));
    }

    function iconOptions(values, selected) {
        return [...new Set([...values, ...(selected && !values.includes(selected) ? [selected] : [])])]
            .map(value => ({ value, label: iconLabel(value) }));
    }

    function iconSelectOptions(values, selected) {
        return iconOptions(values, selected)
            .map(option => `<option value="${escapeAttr(option.value)}" ${option.value === selected ? "selected" : ""}>${escapeHtml(option.label)}</option>`)
            .join("");
    }

    function mountIconPicker(select, onSelect, options = {}) {
        const container = document.createElement("div");
        container.className = "icon-browser";
        const tabs = document.createElement("div");
        tabs.className = "icon-browser-tabs";
        const emojis = createButton("Emojis", "button button-secondary", () => changeTab("emoji"));
        const dashboard = createButton("Dashboard Icons", "button button-secondary", () => changeTab("dashboard"));
        tabs.append(emojis, dashboard);
        const search = document.createElement("input");
        search.type = "search";
        search.className = "form-control icon-browser-search";
        search.placeholder = "Search icons (e.g. proxmox, docker)...";
        search.setAttribute("aria-label", "Search icons");
        const grid = document.createElement("div");
        grid.className = "icon-picker-grid icon-browser-grid";
        const customRow = document.createElement("div");
        customRow.className = "icon-custom-row";
        const custom = document.createElement("input");
        custom.className = "form-control";
        custom.placeholder = "Other Dashboard Icons slug, e.g. proxmox";
        custom.setAttribute("aria-label", "Dashboard Icons slug");
        const customButton = createButton("Use icon", "button button-secondary", () => {
            const slug = custom.value.toLowerCase().trim().replace(/^di:/, "");
            const value = `di:${slug}`;
            if (!iconIsDashboard(value)) {
                custom.setCustomValidity("Only lowercase letters, digits and hyphens are allowed.");
                custom.reportValidity();
                return;
            }
            custom.setCustomValidity("");
            choose(value);
        });
        customRow.append(custom, customButton);
        container.append(tabs, search, grid, customRow);
        let tab = iconIsDashboard(select.value) ? "dashboard" : "emoji";
        let catalogLoading = false;
        if (tab === "dashboard") refreshCatalog();
        function refreshCatalog() {
            catalogLoading = true;
            updateGrid();
            loadDashboardIconCatalog().then(() => {
                if (!container.isConnected) return;
                catalogLoading = false;
                updateGrid();
            });
        }
        function choose(value) {
            if (![...select.options].some(option => option.value === value)) {
                select.add(new Option(iconLabel(value), value));
            }
            select.value = value;
            onSelect();
            select.dispatchEvent(new Event("change", { bubbles: true }));
            updateGrid();
        }
        function changeTab(next) {
            tab = next;
            search.value = "";
            updateGrid();
            if (tab === "dashboard" && !dashboardIconCatalogPromise) refreshCatalog();
        }
        function updateGrid() {
            emojis.classList.toggle("button-primary", tab === "emoji");
            dashboard.classList.toggle("button-primary", tab === "dashboard");
            customRow.classList.toggle("hidden", tab !== "dashboard");
            search.placeholder = tab === "dashboard" ? "Search products (e.g. jellyfin)..." : "Search emojis";
            const query = search.value.toLowerCase().trim();
            const source = tab === "dashboard" ? dashboardIconCatalog : ICONS;
            const choices = source.filter(icon => iconLabel(icon).toLowerCase().includes(query)).slice(0, 120);
            grid.replaceChildren();
            if (tab === "dashboard" && catalogLoading) {
                const info = document.createElement("p");
                info.textContent = "Loading the full Dashboard Icons catalog...";
                grid.appendChild(info);
            }
            choices.forEach(value => {
                const button = document.createElement("button");
                button.type = "button";
                button.className = `icon-choice ${select.value === value ? "active" : ""}`;
                button.title = iconLabel(value);
                button.setAttribute("aria-label", `Select ${iconLabel(value)}`);
                button.appendChild(createIconNode(value, "❔"));
                button.addEventListener("click", () => choose(value));
                grid.appendChild(button);
            });
            if (!choices.length) {
                const empty = document.createElement("p");
                empty.textContent = tab === "dashboard" ? "No matches in the available catalog. You can enter a slug below." : "No matching emojis.";
                grid.appendChild(empty);
            }
        }
        search.addEventListener("input", updateGrid);
        select.addEventListener("change", () => {
            tab = iconIsDashboard(select.value) ? "dashboard" : "emoji";
            updateGrid();
        });
        updateGrid();
        return container;
    }

    const SECTION_COLORS = ["blue", "green", "purple", "pink", "orange", "red", "slate", "cyan"];
    const COLOR_VALUES = {
        blue: "#3b82f6",
        green: "#22c55e",
        purple: "#8b5cf6",
        pink: "#ec4899",
        orange: "#f97316",
        red: "#ef4444",
        slate: "#94a3b8",
        cyan: "#06b6d4"
    };

    const state = {
        config: { sections: [] },
        revision: null,
        serverRevision: null,
        configDegraded: null,
        saving: 0,
        saveBlocked: false,
        status: {},
        history: {},
        privateView: false,
        locked: false,
        search: "",
        searchEngine: normalizeSearchEngine(localStorage.getItem("dashboard-search-engine")),
        filter: "all",
        layoutScale: savedLayoutScale(),
        hostnameFontSize: savedHostnameFontSize(),
        cardFontSize: normalizeCardFontSize(localStorage.getItem("dashboard-card-font-size")),
        hideStatus: localStorage.getItem("dashboard-hide-status") === "true",
        problemsFirst: localStorage.getItem("dashboard-problems-first") === "true",
        incidents: [],
        favorites: new Set(readStoredArray("dashboard-favorites")),
        editMode: false,
        sidebarOpen: false,
        sidebarTab: "host",
        authenticated: false,
        csrfToken: null,
        security: null,
        backups: [],
        notifications: [],
        drag: null,
        resizing: false,
        selectedSectionIndex: 0,
        theme: localStorage.getItem("dashboard-theme") || "dark",
        collapsedSections: new Set(readStoredArray("dashboard-collapsed-sections"))
    };

    const elements = {};

    function readStoredArray(key) {
        try { const v = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(v) ? v : []; }
        catch (_) { return []; }
    }

    document.addEventListener("DOMContentLoaded", init);

    let refreshInFlight = false;
    async function refreshLive() {
        if (state.locked || document.hidden || refreshInFlight) return;
        refreshInFlight = true;
        try {
            await Promise.all([loadStatus(), loadHistory(), loadIncidents()]);
            // Another browser or API client saved a newer configuration: pick it up unless this page is mid-edit.
            if (state.serverRevision && state.revision && state.serverRevision !== state.revision && !state.saving && !state.saveBlocked && elements.modalOverlay.classList.contains("hidden")) {
                await loadConfig();
                render();
                return;
            }
            renderDashboardOnly();
        } catch (error) {
            if (error.status === 401) {
                state.authenticated = false;
                state.locked = true;
                state.editMode = false;
                state.config = { sections: [] };
                state.status = {};
                state.history = {};
                render();
            } else notify("warning", "Status update failed", error.message);
        } finally { refreshInFlight = false; }
    }

    // Server-Sent Events give instant updates after every check cycle; the timer above remains as fallback.
    function connectLiveStream() {
        if (typeof EventSource === "undefined") return;
        try {
            const stream = new EventSource("/api/stream");
            stream.addEventListener("status", () => { refreshLive(); });
        } catch (_) { /* polling continues */ }
    }

    async function loadIncidents() {
        try { state.incidents = (await apiFetch("/api/incidents")).events || []; }
        catch (error) { if (error.status === 401) throw error; state.incidents = []; }
    }

    function renderIncidents() {
        const events = state.incidents || [];
        elements.incidentsPanel.classList.toggle("hidden", !events.length || state.locked);
        elements.incidentsList.textContent = "";
        events.slice(0, 15).forEach(event => {
            const row = document.createElement("li");
            row.className = `incident incident-${event.to === "offline" ? "down" : "up"}`;
            const when = Date.parse(event.time);
            row.textContent = `${Number.isFinite(when) ? new Date(when).toLocaleString() : event.time} — ${event.name} ${event.to === "offline" ? "went offline" : "recovered"}${event.message ? ` (${event.message})` : ""}`;
            elements.incidentsList.append(row);
        });
    }

    async function init() {
        bindElements();
        bindGlobalEvents();
        applySearchEngine();
        applyTheme();
        applyViewPreferences();
        try {
            await refreshSession();
            if (state.privateView && !state.authenticated) {
                state.locked = true;
                render();
            } else {
                await Promise.all([loadConfig(), loadStatus(), loadHistory(), loadIncidents()]);
                if (state.authenticated) await Promise.all([loadSecurity(), loadBackups()]);
                render();
            }
        } catch (error) {
            if (error.status === 401) {
                state.locked = true;
                state.config = { sections: [] };
                state.status = {};
                state.history = {};
                render();
            } else showFatalError(error);
        }
        window.setInterval(refreshLive, REFRESH_INTERVAL_MS);
        connectLiveStream();
        if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => { /* optional: needs HTTPS or localhost */ });
    }

    function applyViewPreferences() {
        state.layoutScale = normalizeLayoutScale(state.layoutScale);
        document.body.style.setProperty("--layout-scale", String(state.layoutScale / 100));
        document.body.classList.toggle("ultra-compact-layout", state.layoutScale < 50);
        state.hostnameFontSize = normalizeCardFontSize(state.hostnameFontSize);
        document.body.style.setProperty("--hostname-font-scale", String(state.hostnameFontSize / 100));
        elements.hostnameFontSize.value = String(state.hostnameFontSize);
        elements.hostnameFontSizeValue.textContent = `${state.hostnameFontSize}%`;
        elements.hostnameFontSize.setAttribute("aria-valuetext", `${state.hostnameFontSize} percent`);
        state.cardFontSize = normalizeCardFontSize(state.cardFontSize);
        document.body.style.setProperty("--card-font-scale", String(state.cardFontSize / 100));
        elements.cardFontSize.value = String(state.cardFontSize);
        elements.cardFontSizeValue.textContent = `${state.cardFontSize}%`;
        elements.cardFontSize.setAttribute("aria-valuetext", `${state.cardFontSize} percent`);
        document.body.classList.toggle("hide-service-status", state.hideStatus);
        elements.layoutScale.value = String(state.layoutScale);
        elements.layoutScaleValue.textContent = `${state.layoutScale}%`;
        elements.layoutScale.setAttribute("aria-valuetext", `${state.layoutScale} percent`);
        elements.hideStatus.checked = state.hideStatus;
        elements.problemsFirst.checked = state.problemsFirst;
    }

    function bindElements() {
        elements.body = document.body;
        elements.dashboard = document.getElementById("dashboard");
        elements.appLayout = document.getElementById("appLayout");
        elements.editSidebar = document.getElementById("editSidebar");
        elements.editorBackdrop = document.getElementById("editorBackdrop");
        elements.editSidebarToggle = document.getElementById("editSidebarToggle");
        elements.editPanels = document.getElementById("editPanels");
        elements.editorToolbar = document.getElementById("editorToolbar");
        elements.editModeNotice = document.getElementById("editModeNotice");
        elements.editModeButton = document.getElementById("editModeButton");
        elements.webSearchForm = document.getElementById("webSearchForm");
        elements.webSearchInput = document.getElementById("searchInput");
        elements.searchEngineButton = document.getElementById("searchEngineButton");
        elements.searchEngineIcon = document.getElementById("searchEngineIcon");
        elements.searchEngineMenu = document.getElementById("searchEngineMenu");
        elements.searchEngineHint = document.getElementById("searchEngineHint");
        elements.toolbarExitButton = document.getElementById("toolbarExitButton");
        elements.servicesCount = document.getElementById("servicesCount");
        elements.onlineCount = document.getElementById("onlineCount");
        elements.offlineCount = document.getElementById("offlineCount");
        elements.uptimePercent = document.getElementById("uptimePercent");
        elements.updatedAt = document.getElementById("updatedAt");
        elements.modalOverlay = document.getElementById("modalOverlay");
        elements.modal = document.getElementById("modal");
        elements.toastContainer = document.getElementById("toastContainer");
        elements.importFileInput = document.getElementById("importFileInput");
        elements.restoreFileInput = document.getElementById("restoreFileInput");
        elements.search = document.getElementById("serviceSearch");
        elements.statusFilter = document.getElementById("statusFilter");
        elements.favoritesFilter = document.getElementById("favoritesFilter");
        elements.layoutScale = document.getElementById("layoutScale");
        elements.layoutScaleValue = document.getElementById("layoutScaleValue");
        elements.hostnameFontSize = document.getElementById("hostnameFontSize");
        elements.hostnameFontSizeValue = document.getElementById("hostnameFontSizeValue");
        elements.cardFontSize = document.getElementById("cardFontSize");
        elements.cardFontSizeValue = document.getElementById("cardFontSizeValue");
        elements.hideStatus = document.getElementById("hideServiceStatus");
        elements.problemsFirst = document.getElementById("problemsFirst");
        elements.incidentsPanel = document.getElementById("incidentsPanel");
        elements.incidentsList = document.getElementById("incidentsList");
        elements.summaryNote = document.getElementById("summaryNote");
        elements.summaryText = document.getElementById("summaryText");
        elements.statsGrid = document.getElementById("statsGrid");
        elements.controls = document.getElementById("dashboardControls");
    }

    let viewportLayoutFrame = 0;
    function syncViewportSectionWidths() {
        // Recalculate the flex-gap correction when the viewport/zoom changes.
        // Saved percentages stay untouched: narrow-screen stacking is CSS-only.
        if (viewportLayoutFrame) cancelAnimationFrame(viewportLayoutFrame);
        viewportLayoutFrame = requestAnimationFrame(() => {
            viewportLayoutFrame = 0;
            if (!state.resizing) {
                const gap = sectionGap();
                for (const section of elements.dashboard.querySelectorAll(":scope > .dashboard-section")) {
                    const index = Number(section.dataset.sectionIndex);
                    const saved = state.config.sections[index];
                    if (!saved) continue;
                    const width = normalizeSectionWidth(saved.widthPercent);
                    const correction = (gap * (1 - width / 100)).toFixed(4);
                    section.style.flexBasis = `calc(${width}% - ${correction}px)`;
                }
            }
            alignSectionRows();
        });
    }

    function closeSearchEngineMenu(restoreFocus = false) {
        elements.searchEngineMenu.classList.add("hidden");
        elements.searchEngineButton.setAttribute("aria-expanded", "false");
        if (restoreFocus) elements.searchEngineButton.focus();
    }

    function applySearchEngine() {
        const engine = SEARCH_ENGINES.find(option => option.id === state.searchEngine) || SEARCH_ENGINES[0];
        // Both the destination and the query parameter come from trusted constants.
        elements.webSearchForm.action = engine.url;
        elements.webSearchInput.name = engine.param;
        elements.webSearchInput.placeholder = `Search with ${engine.name}...`;
        elements.searchEngineButton.setAttribute("aria-label", `Change search engine (${engine.name})`);
        elements.searchEngineButton.title = `Search engine: ${engine.name} (click to change)`;
        elements.searchEngineIcon.textContent = engine.mark;
        elements.searchEngineIcon.className = `search-engine-icon engine-${engine.id}`;
        for (const option of elements.searchEngineMenu.querySelectorAll("[data-engine]")) {
            option.setAttribute("aria-checked", String(option.dataset.engine === engine.id));
        }
    }

    function setSearchEngine(id) {
        state.searchEngine = normalizeSearchEngine(id);
        localStorage.setItem("dashboard-search-engine", state.searchEngine);
        applySearchEngine();
        closeSearchEngineMenu();
        elements.webSearchInput.focus();
    }

    function openSearchEngineMenu() {
        elements.searchEngineMenu.classList.remove("hidden");
        elements.searchEngineButton.setAttribute("aria-expanded", "true");
        const selected = elements.searchEngineMenu.querySelector('[aria-checked="true"]');
        (selected || elements.searchEngineMenu.querySelector("button"))?.focus();
    }

    function bindSearchEngineEvents() {
        for (const engine of SEARCH_ENGINES) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "search-engine-option";
            button.dataset.engine = engine.id;
            button.setAttribute("role", "menuitemradio");
            button.setAttribute("aria-checked", String(engine.id === state.searchEngine));
            const icon = document.createElement("span");
            icon.className = `search-engine-icon engine-${engine.id}`;
            icon.setAttribute("aria-hidden", "true");
            icon.textContent = engine.mark;
            const label = document.createElement("span");
            label.textContent = engine.name;
            const check = document.createElement("span");
            check.className = "search-engine-selected";
            check.setAttribute("aria-hidden", "true");
            check.textContent = "✓";
            button.append(icon, label, check);
            button.addEventListener("click", () => setSearchEngine(engine.id));
            elements.searchEngineMenu.append(button);
        }
        elements.searchEngineButton.addEventListener("click", () => {
            if (elements.searchEngineMenu.classList.contains("hidden")) openSearchEngineMenu();
            else closeSearchEngineMenu(true);
        });
        elements.searchEngineButton.addEventListener("keydown", event => {
            if (["ArrowDown", "ArrowUp"].includes(event.key)) {
                event.preventDefault();
                openSearchEngineMenu();
            }
        });
        elements.searchEngineMenu.addEventListener("keydown", event => {
            const buttons = [...elements.searchEngineMenu.querySelectorAll("button")];
            let index = buttons.indexOf(document.activeElement);
            if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                if (event.key === "Home") index = 0;
                else if (event.key === "End") index = buttons.length - 1;
                else index = (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
                buttons[index]?.focus();
            }
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeSearchEngineMenu(true);
            } else if (event.key === "Tab") {
                // Let the browser move focus while ensuring the popup closes.
                closeSearchEngineMenu();
            }
        });
        document.addEventListener("pointerdown", event => {
            if (!elements.searchEngineMenu.classList.contains("hidden") &&
                !elements.searchEngineMenu.contains(event.target) &&
                !elements.searchEngineButton.contains(event.target)) closeSearchEngineMenu();
        });
        document.addEventListener("focusin", event => {
            if (!elements.searchEngineMenu.classList.contains("hidden") &&
                !elements.searchEngineMenu.contains(event.target) &&
                !elements.searchEngineButton.contains(event.target)) closeSearchEngineMenu();
        });
        elements.webSearchForm.addEventListener("submit", event => {
            // Every provider gets the exact results URL, not an intermediate
            // search homepage which may require a second Enter keypress.
            event.preventDefault();
            const query = elements.webSearchInput.value.trim();
            if (!query) return;
            const engine = SEARCH_ENGINES.find(option => option.id === state.searchEngine) || SEARCH_ENGINES[0];
            window.open(buildSearchResultUrl(engine, query), "_blank", "noopener,noreferrer");
        });
    }

    function bindGlobalEvents() {
        window.addEventListener("resize", syncViewportSectionWidths);
        window.addEventListener("orientationchange", syncViewportSectionWidths);
        // Respond to a changed embedding container even when window.resize
        // does not fire, without observing the section heights we normalize.
        if (typeof ResizeObserver !== "undefined") {
            let lastWidth = -1;
            const dashboardObserver = new ResizeObserver(entries => {
                const width = entries[0]?.contentRect.width ?? 0;
                if (Math.abs(width - lastWidth) < 0.5) return;
                lastWidth = width;
                syncViewportSectionWidths();
            });
            dashboardObserver.observe(elements.dashboard);
        }
        if (document.fonts?.ready) void document.fonts.ready.then(alignSectionRows);
        bindSearchEngineEvents();
        elements.editModeButton.addEventListener("click", handleEditModeButton);
        elements.toolbarExitButton.addEventListener("click", exitEditMode);
        elements.editSidebarToggle.addEventListener("click", () => setSidebarOpen(true));
        // The editor is a centered dialog. Click outside or press Escape to close.
        // No hover-dismiss: it made it impossible to work with forms near the canvas.
        elements.editorBackdrop.addEventListener("click", () => setSidebarOpen(false));
        elements.search.addEventListener("input", () => { state.search = elements.search.value.trim().toLowerCase(); renderDashboard(); });
        elements.statusFilter.addEventListener("change", () => { state.filter = elements.statusFilter.value; renderDashboard(); });
        elements.favoritesFilter.addEventListener("click", () => {
            state.filter = state.filter === "favorites" ? "all" : "favorites";
            elements.statusFilter.value = state.filter;
            renderDashboard();
        });
        // The range input updates on every pointer movement or keyboard step.
        // Scale is a local view preference; it never rewrites saved section widths.
        elements.layoutScale.addEventListener("input", () => {
            state.layoutScale = normalizeLayoutScale(elements.layoutScale.value);
            localStorage.setItem("dashboard-layout-scale", String(state.layoutScale));
            applyViewPreferences();
            alignSectionRows();
        });
        // Hostname and status/info typography are separate local preferences.
        // The initial hostname value inherits the old unified font slider for
        // visual compatibility but changing either slider cannot change the other.
        elements.hostnameFontSize.addEventListener("input", () => {
            state.hostnameFontSize = normalizeCardFontSize(elements.hostnameFontSize.value);
            localStorage.setItem("dashboard-hostname-font-size", String(state.hostnameFontSize));
            applyViewPreferences();
            alignSectionRows();
        });
        elements.cardFontSize.addEventListener("input", () => {
            // Snapshot the initial legacy hostname size before info changes,
            // so that refreshing the page also keeps both settings independent.
            if (localStorage.getItem("dashboard-hostname-font-size") === null) {
                localStorage.setItem("dashboard-hostname-font-size", String(state.hostnameFontSize));
            }
            state.cardFontSize = normalizeCardFontSize(elements.cardFontSize.value);
            localStorage.setItem("dashboard-card-font-size", String(state.cardFontSize));
            applyViewPreferences();
            alignSectionRows();
        });
        elements.problemsFirst.addEventListener("change", () => {
            state.problemsFirst = elements.problemsFirst.checked;
            localStorage.setItem("dashboard-problems-first", String(state.problemsFirst));
            renderDashboard();
        });
        document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshLive(); });
        elements.hideStatus.addEventListener("change", () => {
            state.hideStatus = elements.hideStatus.checked;
            localStorage.setItem("dashboard-hide-status", String(state.hideStatus));
            applyViewPreferences();
            alignSectionRows();
        });

        elements.modalOverlay.addEventListener("click", (event) => {
            if (event.target === elements.modalOverlay) {
                closeModal();
            }
        });

        document.addEventListener("keydown", (event) => {
            // Trap keyboard focus inside the centered editor when it is the
            // active dialog (the separate confirmation modal takes priority).
            if (event.key === "Tab" && state.editMode && state.sidebarOpen && elements.modalOverlay.classList.contains("hidden")) {
                const focusable = [...elements.editSidebar.querySelectorAll("button, input, select, textarea, a[href], [tabindex]")]
                    .filter(node => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
                if (focusable.length) {
                    const first = focusable[0], last = focusable[focusable.length - 1];
                    if (event.shiftKey && (document.activeElement === first || !elements.editSidebar.contains(document.activeElement))) {
                        event.preventDefault(); last.focus();
                    } else if (!event.shiftKey && (document.activeElement === last || !elements.editSidebar.contains(document.activeElement))) {
                        event.preventDefault(); first.focus();
                    }
                }
            }
            if (event.key === "Escape" && !elements.modalOverlay.classList.contains("hidden")) { closeModal(); return; }
            if (event.key === "Escape" && state.editMode && state.sidebarOpen) { setSidebarOpen(false); return; }
            const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "") || document.activeElement?.isContentEditable;
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
                event.preventDefault(); elements.search.focus(); elements.search.select();
            } else if (event.key === "/" && !typing && !event.ctrlKey && !event.metaKey) {
                event.preventDefault(); elements.search.focus();
            } else if (event.key === "Escape" && document.activeElement === elements.search) {
                elements.search.value = ""; state.search = ""; renderDashboard(); elements.search.blur();
            }
        });

        elements.importFileInput.addEventListener("change", async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) {
                await importConfigFile(file, "Configuration imported");
            }
        });

        // Clear internal drag state even if a dragged host/section is released outside a drop target.
        document.addEventListener("dragend", () => {
            state.drag = null;
            clearDropHighlights();
        });

        elements.restoreFileInput.addEventListener("change", async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) {
                openConfirmModal({
                    title: "Restore Configuration",
                    message: "This will replace the current configuration. A backup will be created first.",
                    confirmText: "Restore",
                    danger: true,
                    onConfirm: async () => importConfigFile(file, "Configuration restored from file")
                });
            }
        });
    }

    async function apiFetch(path, options = {}) {
        const method = (options.method || "GET").toUpperCase();
        const headers = new Headers(options.headers || {});
        headers.set("Accept", "application/json");
        headers.set("X-Requested-With", "dashboard-admin");

        const fetchOptions = {
            method,
            headers,
            credentials: "same-origin"
        };

        if (options.body !== undefined) {
            headers.set("Content-Type", "application/json");
            fetchOptions.body = JSON.stringify(options.body);
        }

        if (!["GET", "HEAD", "OPTIONS"].includes(method) && state.csrfToken) {
            headers.set("X-CSRF-Token", state.csrfToken);
        }

        const response = await fetch(path, fetchOptions);
        const contentType = response.headers.get("content-type") || "";
        const payload = contentType.includes("application/json") ? await response.json() : await response.text();

        if (!response.ok) {
            const message = typeof payload === "object" && payload && payload.error ? payload.error : `Request failed: ${response.status}`;
            const error = new Error(message);
            error.status = response.status;
            throw error;
        }

        return payload;
    }

    async function refreshSession() {
        const session = await apiFetch("/api/session");
        state.authenticated = Boolean(session.authenticated);
        state.csrfToken = session.csrfToken || null;
        state.privateView = Boolean(session.privateView);
        return session;
    }

    async function loadConfig() {
        const result = await apiFetch("/api/config");
        state.config = normalizeConfig(result.config || result);
        state.revision = result.revision || null;
        state.serverRevision = state.revision;
        const wasDegraded = Boolean(state.configDegraded);
        state.configDegraded = result.degraded || null;
        if (state.configDegraded && !wasDegraded) notify("error", "Configuration file is damaged", `${state.configDegraded.message} Saving is blocked; restore a backup.`);
        return result;
    }

    async function loadStatus() {
        const result = await apiFetch("/api/status");
        state.status = result.status || result || {};
        state.serverRevision = result.configRevision || state.serverRevision;
    }

    async function loadHistory() {
        const result = await apiFetch("/api/history");
        state.history = result.history || {};
    }

    async function loadSecurity() {
        if (!state.authenticated) return;
        state.security = await apiFetch("/api/security");
    }

    async function loadBackups() {
        if (!state.authenticated) return;
        const result = await apiFetch("/api/backups");
        state.backups = result.backups || [];
        state.backupRetention = result.retentionLimit || 100;
    }

    function normalizeConfig(config) {
        const safe = config && typeof config === "object" ? config : { sections: [] };
        safe.sections = Array.isArray(safe.sections) ? safe.sections : [];
        safe.sections.forEach((section, sectionIndex) => {
            section.id = section.id || generateUniqueSectionId(section.title || `section-${sectionIndex + 1}`);
            section.title = section.title || "Untitled Section";
            section.icon = section.icon || "▦";
            section.color = SECTION_COLORS.includes(section.color) ? section.color : "blue";
            section.widthPercent = normalizeSectionWidth(section.widthPercent);
            section.items = Array.isArray(section.items) ? section.items : [];
            section.items.forEach((item) => {
                item.id = item.id || generateUniqueHostId(item.name || "host");
                item.name = item.name || "Unnamed Host";
                item.description = item.description || "";
                item.url = item.url || "";
                item.icon = item.icon || "🌍";
                item.invertStatus = Boolean(item.invertStatus);
                item.maintenance = Boolean(item.maintenance);
                item.checkType = ["auto", "http", "tcp", "icmp"].includes(item.checkType) ? item.checkType : "auto";
                item.checkPort = Number(item.checkPort || 0);
                item.checkPath = item.checkPath || "";
                item.expectedStatus = Number(item.expectedStatus || 0);
                item.warnResponseMs = Number(item.warnResponseMs || 0);
                item.tlsWarnDays = Number(item.tlsWarnDays ?? 30);
                item.failureThreshold = Number(item.failureThreshold || 0);
                item.expectedText = item.expectedText || "";
                item.followRedirects = Boolean(item.followRedirects);
                item.redirectCrossHost = Boolean(item.redirectCrossHost);
                item.redirectDowngrade = Boolean(item.redirectDowngrade);
                item.allowSelfSigned = Boolean(item.allowSelfSigned);
                item.tlsCheck = Boolean(item.tlsCheck);
            });
        });
        return safe;
    }

    function render() {
        elements.body.classList.toggle("edit-mode", state.editMode);
        elements.statsGrid.classList.toggle("hidden", state.locked);
        elements.controls.classList.toggle("hidden", state.locked);
        elements.summaryNote.classList.toggle("hidden", state.locked);
        elements.searchEngineHint.classList.toggle("hidden", !state.editMode || state.locked);
        closeSearchEngineMenu();
        if (state.locked) {
            elements.modalOverlay.classList.add("hidden");
            elements.modal.replaceChildren();
            elements.editorToolbar.classList.add("hidden");
            elements.editModeNotice.classList.add("hidden");
            elements.editSidebar.classList.add("hidden");
            elements.editSidebarToggle.classList.add("hidden");
            elements.editPanels.classList.add("hidden");
            elements.editModeButton.textContent = "🔒 Sign in";
            elements.dashboard.replaceChildren();
            const box = document.createElement("div");
            box.className = "empty-state private-view-locked";
            box.textContent = "This dashboard is private. Sign in to view services and status.";
            box.appendChild(document.createElement("br"));
            box.appendChild(createButton("🔓 Sign in", "button button-primary", () => openLoginModal(false)));
            elements.dashboard.append(box);
            return;
        }
        elements.editorToolbar.classList.toggle("hidden", !state.editMode);
        elements.editModeNotice.classList.toggle("hidden", !state.editMode);
        updateSidebarLayout();
        elements.editPanels.classList.toggle("hidden", !state.editMode);

        elements.editModeButton.innerHTML = state.editMode
            ? "<span aria-hidden=\"true\">🔓</span><span>Edit Mode Active</span>"
            : "<span aria-hidden=\"true\">🔒</span><span>Edit Mode</span>";
        elements.editModeButton.classList.toggle("button-primary", state.editMode);
        elements.editModeButton.classList.toggle("button-secondary", !state.editMode);

        renderStats();
        renderDashboard();

        if (state.editMode) {
            renderSidebar();
            renderEditPanels();
        } else {
            elements.editSidebar.innerHTML = "";
            elements.editPanels.innerHTML = "";
        }
    }

    function renderDashboardOnly() {
        renderStats();
        if (!state.resizing) renderDashboard();
        // Do not rebuild edit panels every 30 seconds: this would discard unsaved form input.
    }

    function getItemDetail(item) {
        const detail = state.status._details?.[item.id];
        if (detail) {
            const latest = Date.parse(state.status._meta?.checkedAt || detail.checkedAt || "");
            if (Number.isFinite(latest) && Date.now() - latest > 5 * 60 * 1000) {
                return { ...detail, state: "unknown", message: "Status data is stale; check the monitoring worker" };
            }
            return detail;
        }
        const raw = state.status[item.id];
        if (typeof raw !== "boolean") return { state: "unknown", message: "Not checked yet" };
        const online = item.invertStatus ? !raw : raw;
        return { state: online ? "online" : "offline", message: "Legacy status check" };
    }

    function getItemState(item) { return getItemDetail(item).state || "unknown"; }
    function getItemStatus(item) { return getItemState(item) === "online"; }

    function calculateStats() {
        const totals = { total: 0, online: 0, offline: 0, warning: 0, unknown: 0, maintenance: 0 };
        let samples = 0, up = 0;
        state.config.sections.forEach(section => section.items.forEach(item => {
            totals.total++;
            const status = getItemState(item);
            totals[status in totals ? status : "unknown"]++;
            const history = state.history[item.id]?.["24h"];
            if (history?.samples) { samples += history.samples; up += history.samples * history.uptime / 100; }
        }));
        totals.uptime = samples ? `${(up / samples * 100).toFixed(1)}%` : "—";
        return totals;
    }

    function renderStats() {
        const stats = calculateStats();
        elements.servicesCount.textContent = stats.total;
        elements.onlineCount.textContent = stats.online;
        elements.offlineCount.textContent = stats.offline;
        elements.uptimePercent.textContent = stats.uptime;
        elements.summaryText.textContent = `Warning: ${stats.warning} · Unknown: ${stats.unknown} · Maintenance: ${stats.maintenance} · Uptime: last 24h of recorded checks`;
        const checkedAt = state.status._meta?.checkedAt;
        elements.updatedAt.textContent = checkedAt && !isNaN(Date.parse(checkedAt))
            ? `Last check: ${new Date(checkedAt).toLocaleString()}` : "Last check: Waiting for first check";
        // A stopped checker must never look like "everything is fine".
        const stale = checkedAt && Date.now() - Date.parse(checkedAt) > 5 * 60 * 1000;
        if (stale) elements.updatedAt.textContent += " ⚠ Data is stale — the monitoring worker may have stopped";
        elements.updatedAt.classList.toggle("is-stale", Boolean(stale));
        renderIncidents();
    }

    function favoriteButton(item) {
        const selected = state.favorites.has(item.id);
        const button = createIconButton(selected ? "★" : "☆", selected ? "Remove favorite" : "Add favorite", () => {
            if (state.favorites.has(item.id)) state.favorites.delete(item.id);
            else state.favorites.add(item.id);
            localStorage.setItem("dashboard-favorites", JSON.stringify([...state.favorites]));
            renderDashboard();
        });
        button.classList.add("favorite-button");
        button.setAttribute("aria-pressed", String(selected));
        return button;
    }

    function serviceMatches(item) {
        if (state.search && ![item.name, item.description, item.url, item.id].some(text => String(text || "").toLowerCase().includes(state.search))) return false;
        const status = getItemState(item);
        if (state.filter === "favorites" && !state.favorites.has(item.id)) return false;
        if (!["all", "favorites"].includes(state.filter) && status !== state.filter) return false;
        return true;
    }

    function openHistoryModal(item) {
        const info = state.history[item.id] || {};
        const detail = getItemDetail(item);
        const content = document.createElement("div");
        content.className = "history-modal";
        const heading = document.createElement("h2"); heading.textContent = `${item.name} · Health history`;
        const subtitle = document.createElement("p"); subtitle.className = "muted";
        subtitle.textContent = `Current: ${detail.state || "unknown"} · ${detail.message || "No details"}`;
        content.append(heading, subtitle);
        const table = document.createElement("div"); table.className = "history-periods";
        for (const period of ["24h", "7d", "30d"]) {
            const bucket = info[period];
            const cell = document.createElement("div"); cell.className = "history-period";
            cell.textContent = `${period}: ${bucket?.uptime == null ? "No data" : bucket.uptime.toFixed(2) + "%"} · ${bucket?.samples ?? 0} checks · ${bucket?.avgResponseMs == null ? "—" : bucket.avgResponseMs + "ms"}`;
            table.append(cell);
        }
        content.append(table);
        const bars = document.createElement("div"); bars.className = "uptime-bars"; bars.title = "Hourly availability (last 24 hours)";
        const hourly = Array.isArray(info.hourly) ? info.hourly : [];
        for (const hour of hourly) {
            const segment = document.createElement("div");
            segment.className = `uptime-bar uptime-bar-${hour.state || "unknown"}`;
            segment.title = `${hour.hour}: ${hour.state || "unknown"} (${hour.uptime == null ? "—" : hour.uptime + "%"})`;
            bars.append(segment);
        }
        if (hourly.length) content.append(bars);
        const close = createButton("Close", "button button-secondary", closeModal);
        content.append(close);
        openModal(content);
    }

    let sectionAlignmentFrame = 0;
    function alignSectionRows() {
        if (sectionAlignmentFrame) cancelAnimationFrame(sectionAlignmentFrame);
        sectionAlignmentFrame = requestAnimationFrame(() => {
            sectionAlignmentFrame = 0;
            const sections = [...elements.dashboard.querySelectorAll(":scope > .dashboard-section")];
            // Start with natural heights. Otherwise old grid track heights could
            // leak into a different row when resizing, filtering or reordering.
            for (const section of sections) {
                section.style.removeProperty("--section-row-header-height");
                section.querySelector(":scope > .services-grid")?.style.removeProperty("grid-auto-rows");
            }
            const rows = [];
            for (const section of sections) {
                const top = section.getBoundingClientRect().top;
                let row = rows.find(entry => Math.abs(entry.top - top) < 2);
                if (!row) { row = { top, sections: [] }; rows.push(row); }
                row.sections.push(section);
            }
            for (const row of rows) {
                if (row.sections.length > 1) {
                    const headerHeight = Math.max(...row.sections.map(section =>
                        section.querySelector(".section-header")?.getBoundingClientRect().height || 0));
                    if (headerHeight) row.sections.forEach(section =>
                        section.style.setProperty("--section-row-header-height", `${Math.ceil(headerHeight)}px`));
                }

                // A grid normally sizes its rows independently. That makes a
                // section with six cards look different from one with seven,
                // especially if titles/metrics wrap at different widths.
                // Use the tallest natural card in this visual section row as a
                // shared *card* row height. Extra empty section space remains
                // empty; it must not be redistributed over fewer cards.
                const grids = row.sections.map(section =>
                    section.querySelector(":scope > .services-grid"))
                    .filter(grid => grid && !grid.classList.contains("hidden"));
                let cardHeight = 0;
                for (const grid of grids) {
                    for (const card of grid.children) {
                        if (!card.matches(".service-card, .service-card-shell")) continue;
                        cardHeight = Math.max(cardHeight, card.getBoundingClientRect().height);
                    }
                }
                if (cardHeight > 0) {
                    const sharedHeight = `${Math.ceil(cardHeight)}px`;
                    grids.forEach(grid => { if (grid.children.length) grid.style.gridAutoRows = sharedHeight; });
                }
            }
        });
    }

    function renderDashboard() {
        elements.dashboard.innerHTML = "";

        if (!state.config.sections.length) {
            const empty = document.createElement("div");
            empty.className = "empty-state";
            empty.textContent = state.editMode ? "No sections yet. Add a new section to begin." : "No sections configured.";
            elements.dashboard.appendChild(empty);
            if (state.editMode) elements.dashboard.appendChild(createAddSectionButton());
            return;
        }

        state.config.sections.forEach((section, sectionIndex) => {
            const visibleItems = section.items.map((item, itemIndex) => ({ item, itemIndex })).filter(({ item }) => serviceMatches(item));
            // Optional "problems first" ordering; never while editing, so drag-and-drop positions stay true.
            if (state.problemsFirst && !state.editMode) {
                const rank = { offline: 0, warning: 1, unknown: 2, maintenance: 3, online: 4 };
                visibleItems.sort((a, b) => (rank[getItemState(a.item)] ?? 2) - (rank[getItemState(b.item)] ?? 2) || a.itemIndex - b.itemIndex);
            }
            if (!visibleItems.length && (state.search || state.filter !== "all") && !state.editMode) return;
            const sectionElement = document.createElement("section");
            sectionElement.className = "dashboard-section";
            sectionElement.dataset.sectionIndex = String(sectionIndex);
            sectionElement.style.borderColor = withAlpha(COLOR_VALUES[section.color] || COLOR_VALUES.blue, 0.22);
            setSectionElementWidth(sectionElement, section.widthPercent);

            if (state.editMode) {
                sectionElement.addEventListener("dragover", handleSectionDragOver);
                sectionElement.addEventListener("dragleave", handleDragLeave);
                sectionElement.addEventListener("drop", (event) => handleSectionDrop(event, sectionIndex));
            }

            sectionElement.appendChild(createSectionHeader(section, sectionIndex));

            const grid = document.createElement("div");
            grid.className = "services-grid";
            grid.dataset.sectionIndex = String(sectionIndex);

            if (state.editMode) {
                grid.addEventListener("dragover", handleHostGridDragOver);
                grid.addEventListener("dragleave", handleDragLeave);
                grid.addEventListener("drop", (event) => handleHostGridDrop(event, sectionIndex));
            }

            const sectionKey = section.id || section.title || String(sectionIndex);
            if (!state.collapsedSections.has(sectionKey)) {
                visibleItems.forEach(({ item, itemIndex }) => {
                    grid.appendChild(createServiceCard(item, sectionIndex, itemIndex));
                });
            } else {
                grid.classList.add("hidden");
            }

            sectionElement.appendChild(grid);
            if (state.editMode) {
                const dropZone = document.createElement("div");
                dropZone.className = "bookmark-drop-zone";
                dropZone.setAttribute("aria-hidden", "true");
                dropZone.textContent = "↘ Drop a browser bookmark or web link here";
                sectionElement.appendChild(dropZone);
                sectionElement.appendChild(createSectionResizeHandle(section, sectionElement));
                setSectionElementWidth(sectionElement, section.widthPercent);
            }
            elements.dashboard.appendChild(sectionElement);
        });

        if ((state.search || state.filter !== "all") && !elements.dashboard.querySelector(".dashboard-section")) {
            const empty = document.createElement("div");
            empty.className = "empty-state";
            empty.textContent = "No services match these filters.";
            elements.dashboard.append(empty);
        }
        if (state.editMode) {
            elements.dashboard.appendChild(createAddSectionButton());
        }
        alignSectionRows();
    }

    function createSectionHeader(section, sectionIndex) {
        const header = document.createElement("div");
        header.className = "section-header";

        const heading = document.createElement("div");
        heading.className = "section-heading";

        if (state.editMode) {
            const handle = document.createElement("span");
            handle.className = "drag-handle";
            handle.textContent = "⋮⋮";
            handle.title = "Drag to reorder section";
            handle.draggable = true;
            handle.addEventListener("dragstart", (event) => {
                state.drag = { type: "section", fromSectionIndex: sectionIndex };
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", JSON.stringify(state.drag));
            });
            heading.appendChild(handle);
        }

        const icon = document.createElement("div");
        icon.className = "section-icon";
        setIcon(icon, section.icon, "▦");
        icon.style.color = COLOR_VALUES[section.color] || COLOR_VALUES.blue;
        heading.appendChild(icon);

        const title = document.createElement("h2");
        title.className = "section-title";
        title.textContent = section.title;
        heading.appendChild(title);

        header.appendChild(heading);

        const actions = document.createElement("div");
        actions.className = "section-actions";

        if (state.editMode) {
            const editButton = createButton("✏ Edit Section", "button button-secondary", () => openSectionModal(sectionIndex));
            const addButton = createButton("+ Add Host", "button button-secondary", () => focusAddHost(sectionIndex));
            const deleteButton = createButton("🗑", "button button-danger", () => confirmDeleteSection(sectionIndex));
            const collapseButton = createButton(isSectionCollapsed(section) ? "⌄" : "⌃", "button button-secondary", () => toggleSectionCollapse(sectionIndex));

            actions.append(editButton, addButton, deleteButton, collapseButton);
            if (section.widthPercent < 100) {
                const resetButton = createButton("100%", "button button-secondary section-reset-width", () => {
                    const sectionId = section.id;
                    mutateAndSave(cfg => { sectionById(cfg, sectionId).widthPercent = 100; }, "Section restored to full width");
                });
                resetButton.title = `Reset ${section.title} to full width`;
                resetButton.setAttribute("aria-label", `Reset ${section.title} to full width`);
                actions.append(resetButton);
            }
        }

        header.appendChild(actions);
        return header;
    }

    // A section's saved width is a percentage of the dashboard, not a fixed grid span.
    // Correct for flex gaps so 50% + 50% or four 25% sections fit on one row.
    function sectionGap() {
        const value = parseFloat(getComputedStyle(elements.dashboard).columnGap);
        return Number.isFinite(value) ? value : SECTION_GAP_PX;
    }

    function setSectionElementWidth(element, value) {
        const width = normalizeSectionWidth(value);
        const gapCorrection = (sectionGap() * (1 - width / 100)).toFixed(4);
        element.style.flexBasis = `calc(${width}% - ${gapCorrection}px)`;
        if (element.isConnected) alignSectionRows();
        const handle = element.querySelector(".section-resize-handle");
        if (handle) {
            handle.setAttribute("aria-valuenow", String(width));
            handle.setAttribute("aria-valuetext", `${width}% of dashboard width`);
            handle.querySelector(".section-resize-value").textContent = `${width}%`;
        }
    }

    function createSectionResizeHandle(section, sectionElement) {
        const handle = document.createElement("button");
        handle.type = "button";
        handle.className = "section-resize-handle";
        handle.setAttribute("role", "slider");
        handle.setAttribute("aria-orientation", "horizontal");
        handle.setAttribute("aria-label", `Width of ${section.title}`);
        handle.setAttribute("aria-valuemin", String(SECTION_MIN_PERCENT));
        handle.setAttribute("aria-valuemax", "100");
        handle.title = "Drag left/right to resize freely · Arrow keys: 1% · Shift: 5% · Double-click: full width";
        handle.innerHTML = '<span aria-hidden="true" class="section-resize-arrows">↔</span><span aria-hidden="true" class="section-resize-value"></span>';
        handle.draggable = false;
        let preview = section.widthPercent;
        let activePointer = null;
        let startX = 0;
        let startWidthPx = 0;
        let dashboardWidth = 0;
        let gap = 0;
        let keyboardTimer = null;

        const previewWidth = width => {
            preview = normalizeSectionWidth(width);
            setSectionElementWidth(sectionElement, preview);
        };
        const saveWidth = async () => {
            window.clearTimeout(keyboardTimer);
            keyboardTimer = null;
            if (!state.editMode || !state.authenticated) return;
            const latest = state.config.sections.find(entry => entry.id === section.id);
            if (!latest || Math.abs(latest.widthPercent - preview) < 0.005) return;
            const width = preview;
            await mutateAndSave(cfg => { sectionById(cfg, section.id).widthPercent = width; }, `Section width saved (${width}%)`);
        };
        const finishPointer = (event, cancelled = false) => {
            if (event.pointerId !== activePointer) return;
            event.preventDefault();
            event.stopPropagation();
            activePointer = null;
            state.resizing = false;
            sectionElement.classList.remove("section-resizing");
            if (handle.hasPointerCapture?.(event.pointerId)) handle.releasePointerCapture(event.pointerId);
            if (cancelled) previewWidth(section.widthPercent);
            else void saveWidth();
        };
        handle.addEventListener("pointerdown", event => {
            if (event.button !== 0 || !state.editMode || !state.authenticated || state.resizing || state.drag) return;
            const rect = elements.dashboard.getBoundingClientRect();
            if (rect.width <= 0) return;
            event.preventDefault();
            event.stopPropagation();
            window.clearTimeout(keyboardTimer);
            activePointer = event.pointerId;
            startX = event.clientX;
            startWidthPx = sectionElement.getBoundingClientRect().width;
            dashboardWidth = rect.width;
            gap = sectionGap();
            state.resizing = true;
            sectionElement.classList.add("section-resizing");
            handle.setPointerCapture(event.pointerId);
        });
        handle.addEventListener("pointermove", event => {
            if (event.pointerId !== activePointer) return;
            const minWidth = Math.min(SECTION_MIN_WIDTH_PX, dashboardWidth);
            const pixels = Math.max(minWidth, Math.min(dashboardWidth, startWidthPx + event.clientX - startX));
            const width = Math.max(SECTION_MIN_PERCENT, Math.min(100, (pixels + gap) / (dashboardWidth + gap) * 100));
            previewWidth(width);
        });
        handle.addEventListener("pointerup", event => finishPointer(event));
        handle.addEventListener("pointercancel", event => finishPointer(event, true));
        handle.addEventListener("keydown", event => {
            if (!state.editMode || !state.authenticated) return;
            const key = event.key;
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = elements.dashboard.getBoundingClientRect();
            const currentGap = sectionGap();
            const min = rect.width > 0
                ? Math.max(SECTION_MIN_PERCENT, (Math.min(SECTION_MIN_WIDTH_PX, rect.width) + currentGap) / (rect.width + currentGap) * 100)
                : SECTION_MIN_PERCENT;
            const step = event.shiftKey ? 5 : 1;
            const width = key === "Home" ? min : key === "End" ? 100
                : Math.max(min, Math.min(100, preview + (key === "ArrowRight" ? step : -step)));
            previewWidth(width);
            window.clearTimeout(keyboardTimer);
            keyboardTimer = window.setTimeout(saveWidth, 650);
        });
        handle.addEventListener("keyup", event => {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                void saveWidth();
            }
        });
        handle.addEventListener("blur", () => {
            if (activePointer === null && keyboardTimer !== null) void saveWidth();
        });
        handle.addEventListener("dblclick", event => {
            event.preventDefault();
            event.stopPropagation();
            previewWidth(100);
            void saveWidth();
        });
        setSectionElementWidth(sectionElement, preview);
        return handle;
    }

    function createServiceCard(item, sectionIndex, itemIndex) {
        const detail = getItemDetail(item);
        const statusName = detail.state || "unknown";
        const href = safeHref(item.url);
        const card = state.editMode ? document.createElement("article") : document.createElement("a");
        card.className = `service-card status-card-${statusName} ${statusName === "offline" ? "offline-card" : ""}`;
        card.dataset.sectionIndex = String(sectionIndex);
        card.dataset.itemIndex = String(itemIndex);
        if (!state.editMode) {
            card.href = href;
            card.target = "_blank";
            card.rel = "noopener noreferrer";
        } else {
            card.addEventListener("dragover", handleHostCardDragOver);
            card.addEventListener("dragleave", handleDragLeave);
            card.addEventListener("drop", event => handleHostCardDrop(event, sectionIndex, itemIndex));
            const tools = document.createElement("div");
            tools.className = "card-top-tools";
            tools.append(createIconButton("✏", "Edit host", () => openHostModal(sectionIndex, itemIndex)));
            tools.append(createIconButton("🗑", "Delete host", () => confirmDeleteHost(sectionIndex, itemIndex), "button-danger"));
            tools.append(favoriteButton(item));
            tools.append(createIconButton("📈", "Health history", () => openHistoryModal(item)));
            card.append(tools);
            const drag = document.createElement("span");
            drag.className = "drag-handle card-drag-handle";
            drag.textContent = "⋮⋮";
            drag.title = "Drag to reorder host";
            drag.draggable = true;
            drag.addEventListener("dragstart", event => {
                state.drag = { type: "host", fromSectionIndex: sectionIndex, fromItemIndex: itemIndex };
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", JSON.stringify(state.drag));
            });
            card.append(drag);
        }
        const content = document.createElement("div");
        const icon = document.createElement("div"); icon.className = "card-icon";
        setIcon(icon, item.icon, "🌍"); content.append(icon);
        const title = document.createElement("h3"); title.className = "card-title"; title.textContent = item.name;
        content.append(title);
        const description = document.createElement("div"); description.className = "card-description";
        description.textContent = item.description || ""; content.append(description);
        const metrics = document.createElement("div"); metrics.className = "service-metrics";
        const pieces = [];
        if (Number.isFinite(detail.responseMs)) pieces.push(`${detail.responseMs}ms`);
        if (detail.tlsDaysRemaining !== undefined) pieces.push(`TLS ${detail.tlsDaysRemaining}d`);
        const uptime = state.history[item.id]?.["24h"]?.uptime;
        if (uptime != null) pieces.push(`${uptime.toFixed(1)}%`);
        metrics.textContent = pieces.join(" · ");
        if (pieces.length) content.append(metrics);
        card.append(content);
        const footer = document.createElement("div"); footer.className = "card-footer";
        const status = document.createElement("div"); status.className = `status status-${statusName}`;
        status.title = `${detail.message || statusName}${detail.checkedAt ? " · " + new Date(detail.checkedAt).toLocaleString() : ""}`;
        const dot = document.createElement("span"); dot.className = "status-dot";
        const text = document.createElement("span"); text.textContent = statusName.charAt(0).toUpperCase() + statusName.slice(1);
        status.append(dot, text); footer.append(status);
        const arrow = document.createElement("div"); arrow.className = "card-arrow"; arrow.textContent = "→";
        footer.append(arrow); card.append(footer);
        if (state.editMode) return card;
        const wrapper = document.createElement("div"); wrapper.className = "service-card-shell";
        wrapper.append(card);
        const actions = document.createElement("div"); actions.className = "service-card-actions";
        actions.append(favoriteButton(item), createIconButton("📈", "Health history", () => openHistoryModal(item)));
        wrapper.append(actions);
        return wrapper;
    }

    function createAddSectionButton() {
        return createButton("+ Add New Section (Block)", "button add-section-button", () => openSectionModal(null));
    }

    const EDITOR_TABS = [
        { key: "host", label: "Add Host", field: "#newHostName" },
        { key: "section", label: "Edit Section", field: "#quickSectionTitle" },
        { key: "new-section", label: "Add Section", field: "#sideNewSectionTitle" }
    ];

    function updateSidebarLayout() {
        const open = state.editMode && !state.locked && state.sidebarOpen;
        elements.editSidebar.classList.toggle("hidden", !open);
        elements.editorBackdrop.classList.toggle("hidden", !open);
        elements.editSidebarToggle.classList.toggle("hidden", !state.editMode || state.locked || open);
        elements.editSidebarToggle.setAttribute("aria-expanded", String(open));
    }

    function activateEditorTab(key, focus = false) {
        const tab = EDITOR_TABS.find(entry => entry.key === key) || EDITOR_TABS[0];
        state.sidebarTab = tab.key;
        elements.editSidebar.querySelectorAll("[data-editor-tab]").forEach(button => {
            const active = button.dataset.editorTab === tab.key;
            button.setAttribute("aria-selected", String(active));
            button.tabIndex = active ? 0 : -1;
        });
        elements.editSidebar.querySelectorAll("[data-editor-panel]").forEach(panel => {
            const active = panel.dataset.editorPanel === tab.key;
            panel.classList.toggle("hidden", !active);
        });
        if (focus) {
            elements.editSidebar.scrollTop = 0;
            elements.editSidebar.querySelector(tab.field)?.focus();
        }
    }

    function setSidebarOpen(open, tab = state.sidebarTab) {
        state.sidebarOpen = Boolean(open);
        if (open) state.sidebarTab = tab;
        updateSidebarLayout();
        if (open) activateEditorTab(state.sidebarTab, true);
        else if (elements.editSidebar.contains(document.activeElement)) {
            elements.editSidebarToggle.focus();
        }
    }

    function renderSidebar() {
        elements.editSidebar.replaceChildren();
        const chrome = document.createElement("div");
        chrome.className = "editor-dialog-chrome";
        const header = document.createElement("div");
        header.className = "editor-drawer-header";
        const label = document.createElement("strong");
        label.id = "editorDialogTitle";
        label.textContent = "Editor tools";
        const hide = createButton("✕ Close", "button button-secondary", () => setSidebarOpen(false));
        hide.setAttribute("aria-label", "Close editor tools");
        header.append(label, hide);
        const nav = document.createElement("div");
        nav.className = "editor-dialog-tabs";
        nav.setAttribute("role", "tablist");
        nav.setAttribute("aria-label", "Editor actions");
        nav.addEventListener("keydown", event => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const current = EDITOR_TABS.findIndex(tab => tab.key === state.sidebarTab);
            const next = event.key === "Home" ? 0 : event.key === "End" ? EDITOR_TABS.length - 1
                : (current + (event.key === "ArrowLeft" ? -1 : 1) + EDITOR_TABS.length) % EDITOR_TABS.length;
            activateEditorTab(EDITOR_TABS[next].key);
            nav.querySelector(`[data-editor-tab="${EDITOR_TABS[next].key}"]`)?.focus();
        });
        const panels = [createAddHostPanel(), createQuickSectionPanel(), createNewSectionPanel()];
        EDITOR_TABS.forEach((tab, index) => {
            const button = createButton(tab.label, "", () => activateEditorTab(tab.key, true));
            button.setAttribute("role", "tab");
            button.id = `editorTab-${tab.key}`;
            button.dataset.editorTab = tab.key;
            button.setAttribute("aria-controls", `editorPanel-${tab.key}`);
            nav.appendChild(button);
            panels[index].classList.add("editor-dialog-panel");
            panels[index].id = `editorPanel-${tab.key}`;
            panels[index].dataset.editorPanel = tab.key;
            panels[index].setAttribute("role", "tabpanel");
            panels[index].setAttribute("aria-labelledby", button.id);
        });
        chrome.append(header, nav);
        elements.editSidebar.append(chrome, ...panels);
        activateEditorTab(state.sidebarTab);
        updateSidebarLayout();
    }

    function createAddHostPanel() {
        const panel = createPanel("Add New Host");
        const form = document.createElement("form");
        form.id = "addHostForm";
        form.noValidate = true;

        form.appendChild(createSelectField("Section", "newHostSection", state.config.sections.map((section, index) => ({ value: String(index), label: section.title })), String(state.selectedSectionIndex || 0)));
        form.appendChild(createInputField("ID (unique)", "newHostId", "e.g. my-new-host"));
        form.appendChild(createInputField("Name", "newHostName", "e.g. My Service"));
        form.appendChild(createTextAreaField("Description", "newHostDescription", "e.g. Service description"));
        form.appendChild(createInputField("URL / IP", "newHostUrl", "e.g. https://example.local"));
        form.appendChild(createSelectField("Icon", "newHostIcon", iconOptions(ALL_ICONS, "🌍"), "🌍"));
        form.appendChild(mountIconPicker(form.querySelector("#newHostIcon"), () => updateHostPreview(form, preview)));
        appendCheckFields(form, "newHost");
        form.appendChild(createCheckboxField("Invert status", "newHostInvert", false));

        const preview = document.createElement("div");
        preview.className = "preview-card";
        preview.id = "newHostPreview";
        form.appendChild(preview);

        attachFaviconFinder(form, () => updateHostPreview(form, preview), { autoOnUrlChange: true });

        const submit = createButton("+ Add Host", "button button-primary full-width", null, "submit");
        form.appendChild(submit);

        form.addEventListener("input", () => updateHostPreview(form, preview));
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            await addHostFromForm(form);
        });

        const nameInput = form.querySelector("#newHostName");
        const idInput = form.querySelector("#newHostId");
        nameInput.addEventListener("input", () => {
            if (!idInput.dataset.touched) {
                idInput.value = uniqueHostId(slugify(nameInput.value || "new-host"));
                updateHostPreview(form, preview);
            }
        });
        idInput.addEventListener("input", () => {
            idInput.dataset.touched = "true";
        });

        panel.appendChild(form);
        updateHostPreview(form, preview);
        return panel;
    }

    // Favicon discovery is opt-in at the container level, admin-only on the API,
    // and never contacts an external image host from the browser itself.
    function attachFaviconFinder(form, onIconChange, options = {}) {
        const urlInput = form.querySelector("#newHostUrl, #bookmarkHostUrl, #hostUrl");
        const iconSelect = form.querySelector("#newHostIcon, #bookmarkHostIcon, #hostIcon");
        if (!urlInput || !iconSelect) return { loadAutomatically: () => {} };
        const row = document.createElement("div");
        row.className = "favicon-fetch-row";
        const button = createButton("↻ Fetch site favicon", "button button-secondary", () => { void fetchFavicon(true); });
        const info = document.createElement("span");
        info.className = "favicon-fetch-status";
        info.setAttribute("role", "status");
        info.textContent = "Public websites only · PNG, ICO or WebP · saved locally";
        row.append(button, info);
        iconSelect.closest(".form-field")?.after(row);
        let requestNumber = 0;
        let manuallyChangedIcon = false;
        iconSelect.addEventListener("change", () => {
            manuallyChangedIcon = true;
            requestNumber++;
            info.textContent = "Manual icon selected; automatic favicon detection paused.";
        });
        urlInput.addEventListener("input", () => { requestNumber++; });

        async function fetchFavicon(force) {
            if (!state.editMode || !state.authenticated) return;
            const settings = await faviconSettings();
            if (!settings.enabled) {
                info.textContent = "Automatic favicon fetching is disabled in Docker Compose.";
                return;
            }
            const url = urlInput.value.trim();
            let website;
            try {
                website = new URL(url);
                if (!["http:", "https:"].includes(website.protocol) || website.username || website.password || !website.hostname.includes(".")) {
                    if (force) info.textContent = "Enter a public HTTP(S) website URL first.";
                    return;
                }
            } catch (_) {
                if (force) info.textContent = "Enter a public HTTP(S) website URL first.";
                return;
            }
            if (!force && manuallyChangedIcon) return;
            const number = ++requestNumber;
            button.disabled = true;
            info.textContent = "Checking website favicon…";
            try {
                const result = await apiFetch("/api/favicon", { method: "POST", body: { url, refresh: force } });
                if (!form.isConnected || number !== requestNumber || urlInput.value.trim() !== url ||
                    (!force && manuallyChangedIcon)) return;
                if (!FAVICON_PATTERN.test(result.icon || "")) throw new Error("Server returned an invalid icon.");
                if (![...iconSelect.options].some(option => option.value === result.icon)) {
                    iconSelect.add(new Option("Website favicon (saved locally)", result.icon));
                }
                iconSelect.value = result.icon;
                onIconChange();
                info.textContent = result.cached ? "Website icon loaded from local cache." : "Website icon saved locally.";
            } catch (error) {
                if (form.isConnected && number === requestNumber) {
                    info.textContent = error.status === 404 ? "No supported favicon found; existing icon kept." :
                        `Favicon not used: ${error.message}`;
                }
            } finally {
                if (form.isConnected) button.disabled = false;
            }
        }
        if (options.autoOnUrlChange) {
            urlInput.addEventListener("change", () => { void fetchFavicon(false); });
        }
        void faviconSettings().then(settings => {
            if (!form.isConnected) return;
            button.hidden = !settings.enabled;
            info.textContent = settings.enabled ? "Only public websites · cached in /data · local hosts blocked" :
                "Favicon fetching disabled by server setting (DASHBOARD_FAVICONS_ENABLED=false).";
        });
        return { loadAutomatically: () => fetchFavicon(false) };
    }

    function appendCheckFields(form, prefix, item = {}) {
        const heading = document.createElement("h4"); heading.textContent = "Health check options";
        form.append(heading);
        const types = [
            { value: "auto", label: "Auto (HTTP or ICMP)" },
            { value: "http", label: "HTTP / HTTPS" },
            { value: "tcp", label: "TCP port" },
            { value: "icmp", label: "ICMP ping" }
        ];
        form.append(createSelectField("Check type", `${prefix}CheckType`, types, item.checkType || "auto"));
        form.append(createInputField("TCP port (0 = automatic)", `${prefix}CheckPort`, "443", String(item.checkPort || 0), "number"));
        form.append(createInputField("HTTP path (optional)", `${prefix}CheckPath`, "/health", item.checkPath || ""));
        form.append(createInputField("Expected HTTP code (0 = 200–399)", `${prefix}ExpectedStatus`, "200", String(item.expectedStatus || 0), "number"));
        form.append(createInputField("Slow response warning (ms; 0 = off)", `${prefix}WarnResponseMs`, "1500", String(item.warnResponseMs || 0), "number"));
        form.append(createInputField("TLS expiry warning (days)", `${prefix}TlsWarnDays`, "30", String(item.tlsWarnDays ?? 30), "number"));
        form.append(createInputField("Expected text in response (optional, HTTP)", `${prefix}ExpectedText`, "ok", item.expectedText || ""));
        form.append(createInputField("Failures before offline (0 = server default)", `${prefix}FailureThreshold`, "2", String(item.failureThreshold || 0), "number"));
        form.append(createCheckboxField("Follow HTTP redirects (same host only)", `${prefix}FollowRedirects`, Boolean(item.followRedirects)));
        form.append(createCheckboxField("Allow redirects to other hosts", `${prefix}RedirectCrossHost`, Boolean(item.redirectCrossHost)));
        form.append(createCheckboxField("Allow HTTPS to HTTP redirects", `${prefix}RedirectDowngrade`, Boolean(item.redirectDowngrade)));
        form.append(createCheckboxField("TCP: verify TLS certificate (e.g. IMAPS, SMTPS)", `${prefix}TlsCheck`, Boolean(item.tlsCheck)));
        form.append(createCheckboxField("Allow self-signed certificate (this host only)", `${prefix}AllowSelfSigned`, Boolean(item.allowSelfSigned)));
        form.append(createCheckboxField("Maintenance mode (pause checks)", `${prefix}Maintenance`, Boolean(item.maintenance)));
    }

    function checkFieldData(form, prefix) {
        const get = name => form.querySelector(`#${prefix}${name}`);
        return {
            checkType: get("CheckType")?.value || "auto",
            checkPort: Number(get("CheckPort")?.value || 0),
            checkPath: get("CheckPath")?.value.trim() || "",
            expectedStatus: Number(get("ExpectedStatus")?.value || 0),
            warnResponseMs: Number(get("WarnResponseMs")?.value || 0),
            tlsWarnDays: Number(get("TlsWarnDays")?.value || 0),
            expectedText: get("ExpectedText")?.value || "",
            failureThreshold: Number(get("FailureThreshold")?.value || 0),
            followRedirects: Boolean(get("FollowRedirects")?.checked),
            redirectCrossHost: Boolean(get("RedirectCrossHost")?.checked),
            redirectDowngrade: Boolean(get("RedirectDowngrade")?.checked),
            tlsCheck: Boolean(get("TlsCheck")?.checked),
            allowSelfSigned: Boolean(get("AllowSelfSigned")?.checked),
            maintenance: Boolean(get("Maintenance")?.checked)
        };
    }

    function createQuickSectionPanel() {
        const panel = createPanel("Edit Section (Block)");
        if (!state.config.sections.length) {
            const empty = document.createElement("div");
            empty.className = "empty-state";
            empty.textContent = "No section selected.";
            panel.appendChild(empty);
            return panel;
        }

        const index = Math.min(state.selectedSectionIndex || 0, state.config.sections.length - 1);
        const section = state.config.sections[index];
        const form = document.createElement("form");
        form.noValidate = true;

        form.appendChild(createSelectField("Section", "quickSectionIndex", state.config.sections.map((entry, entryIndex) => ({ value: String(entryIndex), label: entry.title })), String(index)));
        form.appendChild(createInputField("Title", "quickSectionTitle", "Section title", section.title));
        form.appendChild(createSelectField("Icon", "quickSectionIcon", iconOptions(ALL_SECTION_ICONS, section.icon || "▦"), section.icon || "▦"));
        form.appendChild(mountIconPicker(form.querySelector("#quickSectionIcon"), () => {}));
        form.appendChild(createColorPicker("quickSectionColor", section.color || "blue"));

        const actions = document.createElement("div");
        actions.className = "form-actions";
        actions.appendChild(createButton("Open Advanced", "button button-secondary", () => openSectionModal(index), "button"));
        actions.appendChild(createButton("Save Changes", "button button-success", null, "submit"));
        form.appendChild(actions);

        form.querySelector("#quickSectionIndex").addEventListener("change", (event) => {
            state.selectedSectionIndex = Number(event.target.value);
            renderSidebar();
        });

        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            const quickSectionId = state.config.sections[index].id;
            await mutateAndSave(cfg => {
                const target = sectionById(cfg, quickSectionId);
                target.title = form.querySelector("#quickSectionTitle").value.trim();
                target.icon = form.querySelector("#quickSectionIcon").value;
                target.color = form.querySelector("input[name='quickSectionColor']:checked")?.value || "blue";
            }, "Section saved");
        });

        panel.appendChild(form);
        return panel;
    }

    function createNewSectionPanel() {
        const panel = createPanel("Add New Section (Block)");
        const form = document.createElement("form");
        form.noValidate = true;
        form.appendChild(createInputField("Title", "sideNewSectionTitle", "e.g. Kubernetes"));
        form.appendChild(createSelectField("Icon", "sideNewSectionIcon", iconOptions(ALL_SECTION_ICONS, "▦"), "▦"));
        form.appendChild(mountIconPicker(form.querySelector("#sideNewSectionIcon"), () => {}));
        form.appendChild(createColorPicker("sideNewSectionColor", "purple"));
        form.appendChild(createButton("+ Add Section", "button button-primary full-width", null, "submit"));
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            const title = form.querySelector("#sideNewSectionTitle").value.trim();
            if (!title) return notify("warning", "Missing title", "Section title is required.");
            await createSection({
                title,
                icon: form.querySelector("#sideNewSectionIcon").value,
                color: form.querySelector("input[name='sideNewSectionColor']:checked")?.value || "purple"
            });
            form.reset();
        });
        panel.appendChild(form);
        return panel;
    }

    function renderEditPanels() {
        elements.editPanels.innerHTML = "";
        elements.editPanels.appendChild(createImportPanel());
        elements.editPanels.appendChild(createExportPanel());
        elements.editPanels.appendChild(createBackupPanel());
        elements.editPanels.appendChild(createRestorePanel());
        elements.editPanels.appendChild(createFunctionsPanel());
        elements.editPanels.appendChild(createNotificationsPanel());
        elements.editPanels.appendChild(createMobilePreviewPanel());
        elements.editPanels.appendChild(createSecurityPanel());
    }

    function createImportPanel() {
        const panel = createPanel("Import Configuration", "panel-medium");
        const text = document.createElement("p");
        text.textContent = "Upload a config.json file to import.";
        panel.appendChild(text);
        const zone = createUploadZone("Drag & drop or click to select file", async (file) => importConfigFile(file, "Configuration imported"));
        panel.appendChild(zone);
        panel.appendChild(createButton("Import", "button button-primary full-width", () => elements.importFileInput.click()));
        return panel;
    }

    function createExportPanel() {
        const panel = createPanel("Export Configuration", "panel-medium");
        const text = document.createElement("p");
        text.textContent = "Download your current configuration or create a manual backup.";
        panel.appendChild(text);
        panel.appendChild(createButton("↧ Download config.json", "button button-secondary full-width", exportConfig));
        panel.appendChild(spacer(10));
        panel.appendChild(createButton("▣ Create Backup", "button button-secondary full-width", createBackup));
        return panel;
    }

    function createBackupPanel() {
        const panel = createPanel("Backup (Auto)", "panel-medium");
        const info = document.createElement("p");
        info.textContent = `Backups are automatic before saves and restores. Up to ${state.backupRetention || 100} most recent backups are retained.`;
        panel.appendChild(info);
        const last = document.createElement("p");
        last.className = "green";
        last.textContent = state.backups.length ? `Last backup: ${formatBackupTime(state.backups[0].createdAt)}` : "No backups yet.";
        panel.appendChild(last);
        panel.appendChild(createButton("View Backups", "button button-secondary full-width", openBackupsModal));
        return panel;
    }

    function createRestorePanel() {
        const panel = createPanel("Restore Configuration", "panel-medium");
        const info = document.createElement("p");
        info.textContent = "Restore from a backup or from a local config file.";
        panel.appendChild(info);
        panel.appendChild(createButton("↧ Select Backup", "button button-secondary full-width", openBackupsModal));
        panel.appendChild(spacer(10));
        panel.appendChild(createButton("Restore From File", "button button-danger full-width", () => elements.restoreFileInput.click()));
        return panel;
    }

    function createFunctionsPanel() {
        const panel = createPanel("Functions", "panel-wide");
        const grid = document.createElement("div");
        grid.className = "functions-grid";
        const functions = [
            ["🔐", "Password Protection", "Edit mode is protected by server-side login."],
            ["☁️", "Auto Backup", "A backup is created before every save."],
            ["↔️", "Drag & Drop", "Reorder sections and hosts directly."],
            ["↕️", "Import / Export", "Move your configuration safely."],
            ["😀", "Icon Picker", "Choose from a built-in icon library."],
            ["👁", "Live Preview", "Preview host changes before saving."],
            ["📱", "Mobile Preview", "See how the dashboard looks on mobile."],
            [state.theme === "dark" ? "☀️" : "🌙", "Dark / Light", "Switch dashboard theme."]
        ];

        functions.forEach(([icon, title, text], index) => {
            const item = document.createElement("div");
            item.className = "function-item";
            const button = document.createElement(index === 7 ? "button" : "div");
            button.className = "function-icon";
            button.textContent = icon;
            if (index === 7) {
                button.type = "button";
                button.addEventListener("click", toggleTheme);
                button.title = "Toggle theme";
            }
            const titleElement = document.createElement("div");
            titleElement.className = "function-title";
            titleElement.textContent = title;
            const textElement = document.createElement("div");
            textElement.className = "function-text";
            textElement.textContent = text;
            item.append(button, titleElement, textElement);
            grid.appendChild(item);
        });

        panel.appendChild(grid);
        return panel;
    }

    function createNotificationsPanel() {
        const panel = createPanel("Notifications (Toasts)", "panel-medium");
        const list = document.createElement("div");
        list.className = "inline-list";
        const notifications = state.notifications.slice(0, 4);
        if (!notifications.length) {
            const examples = [
                { type: "success", title: "Success", message: "Configuration saved successfully." },
                { type: "info", title: "Backup Created", message: "Backup saved automatically." },
                { type: "warning", title: "Changes Unsaved", message: "You have unsaved changes." },
                { type: "error", title: "Error", message: "Failed to save configuration." }
            ];
            examples.forEach((entry) => list.appendChild(createToastPreview(entry)));
        } else {
            notifications.forEach((entry) => list.appendChild(createToastPreview(entry)));
        }
        panel.appendChild(list);
        return panel;
    }

    function createMobilePreviewPanel() {
        const panel = createPanel("Mobile Preview", "panel-medium");
        const wrap = document.createElement("div");
        wrap.className = "mobile-preview-wrap";
        const frame = document.createElement("div");
        frame.className = "phone-frame";
        const screen = document.createElement("div");
        screen.className = "phone-screen";
        const stats = calculateStats();
        const firstSection = state.config.sections[0];
        const services = firstSection ? firstSection.items.slice(0, 3) : [];

        const top = document.createElement("div");
        top.className = "phone-top";
        top.innerHTML = "<span>9:41</span><span>●●●</span>";
        screen.appendChild(top);

        const title = document.createElement("div");
        title.className = "phone-title";
        title.textContent = "Dashboard";
        screen.appendChild(title);

        const statGrid = document.createElement("div");
        statGrid.className = "phone-stats";
        [[stats.total, "Services"], [stats.online, "Online"], [stats.offline, "Offline"]].forEach(([value, label]) => {
            const stat = document.createElement("div");
            stat.className = "phone-stat";
            stat.innerHTML = `<strong>${escapeHtml(String(value))}</strong><br><small>${escapeHtml(label)}</small>`;
            statGrid.appendChild(stat);
        });
        screen.appendChild(statGrid);

        const sectionTitle = document.createElement("div");
        sectionTitle.className = "function-title";
        sectionTitle.textContent = firstSection ? firstSection.title : "No section";
        screen.appendChild(sectionTitle);

        services.forEach((item) => {
            const row = document.createElement("div");
            row.className = "phone-service";
            const isOnline = getItemStatus(item);
            const serviceTitle = document.createElement("div");
            serviceTitle.className = "phone-service-title";
            serviceTitle.append(createIconNode(item.icon || "🌍"), document.createTextNode(` ${item.name}`));
            const serviceStatus = document.createElement("small");
            serviceStatus.className = isOnline ? "green" : "red";
            serviceStatus.textContent = `● ${isOnline ? "Online" : "Offline"}`;
            row.append(serviceTitle, serviceStatus);
            screen.appendChild(row);
        });

        frame.appendChild(screen);
        wrap.appendChild(frame);
        panel.appendChild(wrap);
        return panel;
    }

    function createSecurityPanel() {
        const panel = createPanel("Security (Edit Mode)", "panel-medium");
        const lock = document.createElement("div");
        lock.className = "security-lock";
        lock.textContent = "🔒";
        panel.appendChild(lock);

        const info = document.createElement("p");
        info.textContent = "Edit mode is password protected. Change password and session timeout here.";
        panel.appendChild(info);

        const form = document.createElement("form");
        form.noValidate = true;
        form.appendChild(createInputField("Current Password", "currentPassword", "Current password", "", "password"));
        form.appendChild(createInputField("New Password", "newPassword", "Leave blank to keep current password", "", "password"));
        form.appendChild(createInputField("Confirm New Password", "confirmPassword", "Confirm new password", "", "password"));
        form.appendChild(createCheckboxField("Private dashboard (require login to view services)", "privateView", Boolean(state.security?.privateView)));
        form.appendChild(createSelectField("Session timeout", "sessionTimeout", [
            { value: "10", label: "10 minutes" },
            { value: "30", label: "30 minutes" },
            { value: "60", label: "60 minutes" },
            { value: "120", label: "120 minutes" },
            { value: "480", label: "8 hours" }
        ], String(state.security?.sessionTimeoutMinutes || 30)));
        const actions = document.createElement("div");
        actions.className = "form-actions";
        actions.appendChild(createButton("Lock Now", "button button-secondary", logout, "button"));
        actions.appendChild(createButton("Save", "button button-success", null, "submit"));
        form.appendChild(actions);

        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            await saveSecuritySettings(form);
        });

        panel.appendChild(form);
        return panel;
    }

    function createToastPreview(entry) {
        const element = document.createElement("div");
        element.className = `toast ${entry.type || "info"}`;
        element.innerHTML = `<div><strong>${escapeHtml(entry.title)}</strong><p>${escapeHtml(entry.message)}</p></div>`;
        return element;
    }

    function createUploadZone(label, onFile) {
        const zone = document.createElement("button");
        zone.type = "button";
        zone.className = "upload-zone";
        zone.textContent = label;
        zone.addEventListener("click", () => elements.importFileInput.click());
        zone.addEventListener("dragover", (event) => {
            event.preventDefault();
            zone.classList.add("drag-active");
        });
        zone.addEventListener("dragleave", () => zone.classList.remove("drag-active"));
        zone.addEventListener("drop", async (event) => {
            event.preventDefault();
            zone.classList.remove("drag-active");
            const file = event.dataTransfer.files?.[0];
            if (file) await onFile(file);
        });
        return zone;
    }

    function createPanel(title, extraClass = "") {
        const panel = document.createElement("section");
        panel.className = `panel ${extraClass}`.trim();
        const header = document.createElement("div");
        header.className = "panel-header";
        const heading = document.createElement("h3");
        heading.textContent = title;
        header.appendChild(heading);
        panel.appendChild(header);
        return panel;
    }

    function createButton(label, className, handler, type = "button") {
        const button = document.createElement("button");
        button.type = type;
        button.className = className;
        button.textContent = label;
        if (handler) button.addEventListener("click", handler);
        return button;
    }

    function createIconButton(label, title, handler, extra = "") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `icon-button ${extra}`.trim();
        button.textContent = label;
        button.title = title;
        button.setAttribute("aria-label", title);
        button.addEventListener("click", handler);
        return button;
    }

    function createInputField(label, id, placeholder, value = "", type = "text") {
        const wrapper = document.createElement("div");
        wrapper.className = "form-field";
        const labelElement = document.createElement("label");
        labelElement.htmlFor = id;
        labelElement.textContent = label;
        const input = document.createElement("input");
        input.className = "form-control";
        input.id = id;
        input.type = type;
        input.placeholder = placeholder || "";
        input.value = value || "";
        wrapper.append(labelElement, input);
        return wrapper;
    }

    function createTextAreaField(label, id, placeholder, value = "") {
        const wrapper = document.createElement("div");
        wrapper.className = "form-field";
        const labelElement = document.createElement("label");
        labelElement.htmlFor = id;
        labelElement.textContent = label;
        const input = document.createElement("textarea");
        input.className = "form-control";
        input.id = id;
        input.placeholder = placeholder || "";
        input.value = value || "";
        wrapper.append(labelElement, input);
        return wrapper;
    }

    function createSelectField(label, id, options, value = "") {
        const wrapper = document.createElement("div");
        wrapper.className = "form-field";
        const labelElement = document.createElement("label");
        labelElement.htmlFor = id;
        labelElement.textContent = label;
        const select = document.createElement("select");
        select.className = "form-select";
        select.id = id;
        options.forEach((option) => {
            const optionElement = document.createElement("option");
            optionElement.value = option.value;
            optionElement.textContent = option.label;
            if (String(option.value) === String(value)) optionElement.selected = true;
            select.appendChild(optionElement);
        });
        wrapper.append(labelElement, select);
        return wrapper;
    }

    function createCheckboxField(label, id, checked = false) {
        const wrapper = document.createElement("label");
        wrapper.className = "checkbox-row";
        const input = document.createElement("input");
        input.id = id;
        input.type = "checkbox";
        input.checked = Boolean(checked);
        const span = document.createElement("span");
        span.textContent = label;
        wrapper.append(input, span);
        return wrapper;
    }

    function createColorPicker(name, selected) {
        const wrapper = document.createElement("div");
        wrapper.className = "form-field";
        const label = document.createElement("label");
        label.textContent = "Color";
        const row = document.createElement("div");
        row.className = "color-picker";
        SECTION_COLORS.forEach((color) => {
            const id = `${name}-${color}`;
            const input = document.createElement("input");
            input.type = "radio";
            input.name = name;
            input.value = color;
            input.id = id;
            input.className = "hidden";
            input.checked = color === selected;
            const swatch = document.createElement("label");
            swatch.className = `color-swatch ${color === selected ? "active" : ""}`;
            swatch.htmlFor = id;
            swatch.style.background = COLOR_VALUES[color];
            swatch.title = color;
            input.addEventListener("change", () => {
                row.querySelectorAll(".color-swatch").forEach((entry) => entry.classList.remove("active"));
                swatch.classList.add("active");
            });
            row.append(input, swatch);
        });
        wrapper.append(label, row);
        return wrapper;
    }

    function spacer(height) {
        const div = document.createElement("div");
        div.style.height = `${height}px`;
        return div;
    }

    async function handleEditModeButton() {
        if (state.editMode) {
            exitEditMode();
            return;
        }

        await refreshSession();
        if (!state.authenticated) {
            openLoginModal(true);
            return;
        }

        await enterEditMode();
    }

    async function enterEditMode() {
        state.editMode = true;
        state.sidebarOpen = false;
        await Promise.all([loadSecurity(), loadBackups()]);
        notify("info", "Edit Mode Active", "Admin tools are now visible.");
        render();
    }

    function exitEditMode() {
        state.editMode = false;
        state.sidebarOpen = false;
        closeModal();
        render();
    }

    async function logout() {
        try {
            await apiFetch("/api/logout", { method: "POST" });
        } catch (_) {
            // ignore logout errors
        }
        state.authenticated = false;
        state.csrfToken = null;
        state.editMode = false;
        state.sidebarOpen = false;
        if (state.privateView) {
            state.locked = true;
            state.config = { sections: [] };
            state.status = {};
            state.history = {};
        }
        notify("info", "Edit Mode Locked", "You have been logged out.");
        render();
    }

    function openLoginModal(editAfter = true) {
        const content = document.createElement("div");
        content.innerHTML = `
            <div class="modal-header">
                <div>
                    <h2 class="modal-title">${editAfter ? "Unlock Edit Mode" : "Sign in"}</h2>
                    <p class="modal-subtitle">Enter your admin password to access the dashboard.</p>
                </div>
                <button class="modal-close" type="button" aria-label="Close">×</button>
            </div>
            <form id="loginForm">
                <div class="security-lock">🔒</div>
                <div class="form-field">
                    <label for="adminPassword">Password</label>
                    <input class="form-control" id="adminPassword" type="password" autocomplete="current-password" required>
                </div>
                <label class="checkbox-row">
                    <input id="rememberSession" type="checkbox" checked>
                    <span>Remember me for this session</span>
                </label>
                <div class="form-actions">
                    <button class="button button-secondary" type="button" data-close>Cancel</button>
                    <button class="button button-success" type="submit">Unlock</button>
                </div>
            </form>
        `;
        openModal(content);
        content.querySelector(".modal-close").addEventListener("click", closeModal);
        content.querySelector("[data-close]").addEventListener("click", closeModal);
        content.querySelector("#loginForm").addEventListener("submit", async (event) => {
            event.preventDefault();
            const password = content.querySelector("#adminPassword").value;
            try {
                const result = await apiFetch("/api/login", { method: "POST", body: { password } });
                state.authenticated = true;
                state.csrfToken = result.csrfToken;
                closeModal();
                if (state.locked) {
                    state.locked = false;
                    await Promise.all([loadConfig(), loadStatus(), loadHistory()]);
                }
                if (editAfter) await enterEditMode();
                else render();
            } catch (error) {
                notify("error", "Login failed", error.message);
            }
        });
        window.setTimeout(() => content.querySelector("#adminPassword")?.focus(), 50);
    }

    function openHostModal(sectionIndex, itemIndex) {
        const item = deepClone(state.config.sections[sectionIndex].items[itemIndex]);
        const sectionOf = state.config.sections[sectionIndex];
        const content = document.createElement("div");
        content.innerHTML = `
            <div class="modal-header">
                <div>
                    <h2 class="modal-title">Edit Host</h2>
                    <p class="modal-subtitle">Update all fields required for the status check and dashboard card.</p>
                </div>
                <button class="modal-close" type="button" aria-label="Close">×</button>
            </div>
            <div class="modal-grid">
                <form id="editHostForm" novalidate>
                    <div class="form-field">
                        <label for="hostId">ID (unique)</label>
                        <input class="form-control" id="hostId" value="${escapeAttr(item.id)}" required>
                    </div>
                    <div class="form-field">
                        <label for="hostName">Name</label>
                        <input class="form-control" id="hostName" value="${escapeAttr(item.name)}" required>
                    </div>
                    <div class="form-field">
                        <label for="hostSection">Section</label>
                        <select class="form-select" id="hostSection">
                            ${state.config.sections.map(entry => `<option value="${escapeAttr(entry.id)}"${entry.id === sectionOf.id ? " selected" : ""}>${escapeHtml(entry.title)}</option>`).join("")}
                        </select>
                        <small class="field-hint">Move the host to another section without dragging.</small>
                    </div>
                    <div class="form-field">
                        <label for="hostDescription">Description</label>
                        <textarea class="form-control" id="hostDescription">${escapeHtml(item.description || "")}</textarea>
                    </div>
                    <div class="form-field">
                        <label for="hostUrl">URL / IP</label>
                        <input class="form-control" id="hostUrl" value="${escapeAttr(item.url)}" required>
                    </div>
                    <div class="form-field">
                        <label for="hostIcon">Icon</label>
                        <select class="form-select" id="hostIcon">
                            ${iconSelectOptions(ALL_ICONS, item.icon)}
                        </select>
                    </div>
                    <div id="hostCheckFields"></div>
                    <label class="checkbox-row">
                        <input id="hostInvert" type="checkbox" ${item.invertStatus ? "checked" : ""}>
                        <span>Invert status (for checks that should be offline when reachable)</span>
                    </label>
                    <div class="form-actions">
                        <button class="button button-secondary" type="button" data-close>Cancel</button>
                        <button class="button button-success" type="submit">Save Changes</button>
                    </div>
                </form>
                <aside>
                    <h3>Live Preview</h3>
                    <div id="hostLivePreview" class="preview-card"></div>
                    <h3>Icon Picker</h3>
                    <div id="hostIconGrid"></div>
                </aside>
            </div>
        `;
        openModal(content);
        const form = content.querySelector("#editHostForm");
        appendCheckFields(content.querySelector("#hostCheckFields"), "host", item);
        const preview = content.querySelector("#hostLivePreview");
        const iconSelect = content.querySelector("#hostIcon");
        content.querySelector("#hostIconGrid").appendChild(mountIconPicker(iconSelect, () => updateHostPreview(form, preview)));
        attachFaviconFinder(form, () => updateHostPreview(form, preview), { autoOnUrlChange: true });
        form.addEventListener("input", () => updateHostPreview(form, preview));
        iconSelect.addEventListener("change", () => updateHostPreview(form, preview));
        updateHostPreview(form, preview);

        content.querySelector(".modal-close").addEventListener("click", closeModal);
        content.querySelector("[data-close]").addEventListener("click", closeModal);
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            const data = readHostForm(form);
            const error = validateHost(data, item.id);
            if (error) return notify("warning", "Validation failed", error);
            const originalId = item.id;
            const targetSectionId = form.querySelector("#hostSection")?.value;
            await mutateAndSave(cfg => {
                const found = findHost(cfg, originalId);
                if (!found) throw new Error("This host no longer exists (it was removed elsewhere).");
                const destination = targetSectionId ? sectionById(cfg, targetSectionId) : found.section;
                if (destination === found.section) found.section.items[found.itemIndex] = data;
                else { found.section.items.splice(found.itemIndex, 1); destination.items.push(data); }
            }, targetSectionId && targetSectionId !== sectionOf.id ? "Host moved and saved" : "Host saved");
            closeModal();
        });
    }

    function openSectionModal(sectionIndex) {
        const isNew = sectionIndex === null || sectionIndex === undefined;
        const section = isNew ? { title: "", icon: "▦", color: "purple", widthPercent: 100 } : state.config.sections[sectionIndex];
        const content = document.createElement("div");
        content.innerHTML = `
            <div class="modal-header">
                <div>
                    <h2 class="modal-title">${isNew ? "Add New Section (Block)" : "Edit Section (Block)"}</h2>
                    <p class="modal-subtitle">Sections group related hosts and services.</p>
                </div>
                <button class="modal-close" type="button" aria-label="Close">×</button>
            </div>
            <form id="sectionForm" novalidate>
                <div class="form-field">
                    <label for="sectionTitle">Title</label>
                    <input class="form-control" id="sectionTitle" value="${escapeAttr(section.title)}" placeholder="e.g. Kubernetes" required>
                </div>
                <div class="form-field">
                    <label for="sectionIcon">Icon</label>
                    <select class="form-select" id="sectionIcon">
                        ${iconSelectOptions(ALL_SECTION_ICONS, section.icon)}
                    </select>
                </div>
                <div id="sectionIconPickerMount"></div>
                <div id="sectionColorMount"></div>
                <div class="form-field">
                    <label for="sectionWidthPercent">Section width (%)</label>
                    <input class="form-control" id="sectionWidthPercent" type="number" min="5" max="100" step="any" value="${section.widthPercent ?? 100}" required>
                    <small class="form-hint">You can also drag the ↔ handle on the right edge in Edit Mode. 100% fills a row.</small>
                </div>
                <div class="form-actions">
                    <button class="button button-secondary" type="button" data-close>Cancel</button>
                    <button class="button ${isNew ? "button-primary" : "button-success"}" type="submit">${isNew ? "Create Section" : "Save Changes"}</button>
                </div>
            </form>
        `;
        openModal(content);
        content.querySelector("#sectionIconPickerMount").appendChild(mountIconPicker(content.querySelector("#sectionIcon"), () => {}));
        content.querySelector("#sectionColorMount").appendChild(createColorPicker("modalSectionColor", section.color || "blue"));
        content.querySelector(".modal-close").addEventListener("click", closeModal);
        content.querySelector("[data-close]").addEventListener("click", closeModal);
        content.querySelector("#sectionForm").addEventListener("submit", async (event) => {
            event.preventDefault();
            const title = content.querySelector("#sectionTitle").value.trim();
            if (!title) return notify("warning", "Missing title", "Section title is required.");
            const width = Number(content.querySelector("#sectionWidthPercent").value);
            if (!Number.isFinite(width) || width < SECTION_MIN_PERCENT || width > 100) {
                return notify("warning", "Invalid section width", "Enter a width between 5% and 100%.");
            }
            const payload = {
                title,
                icon: content.querySelector("#sectionIcon").value,
                color: content.querySelector("input[name='modalSectionColor']:checked")?.value || "blue",
                widthPercent: Math.round(width * 100) / 100
            };
            if (isNew) {
                await createSection(payload);
            } else {
                const editedSectionId = section.id;
                await mutateAndSave(cfg => { Object.assign(sectionById(cfg, editedSectionId), payload); }, "Section saved");
            }
            closeModal();
        });
    }

    function openConfirmModal({ title, message, confirmText = "Confirm", danger = false, onConfirm }) {
        const content = document.createElement("div");
        content.innerHTML = `
            <div class="modal-header">
                <div>
                    <h2 class="modal-title">${escapeHtml(title)}</h2>
                    <p class="modal-subtitle">${escapeHtml(message)}</p>
                </div>
                <button class="modal-close" type="button" aria-label="Close">×</button>
            </div>
            <div class="form-actions">
                <button class="button button-secondary" type="button" data-close>Cancel</button>
                <button class="button ${danger ? "button-danger" : "button-success"}" type="button" data-confirm>${escapeHtml(confirmText)}</button>
            </div>
        `;
        openModal(content);
        content.querySelector(".modal-close").addEventListener("click", closeModal);
        content.querySelector("[data-close]").addEventListener("click", closeModal);
        content.querySelector("[data-confirm]").addEventListener("click", async () => {
            closeModal();
            await onConfirm();
        });
    }

    async function openBackupsModal() {
        try {
            await loadBackups();
        } catch (error) {
            notify("error", "Could not load backups", error.message);
            return;
        }

        const content = document.createElement("div");
        content.innerHTML = `
            <div class="modal-header">
                <div>
                    <h2 class="modal-title">Backups</h2>
                    <p class="modal-subtitle">Restore, download or delete saved config backups.</p>
                </div>
                <button class="modal-close" type="button" aria-label="Close">×</button>
            </div>
            <div id="backupList" class="inline-list"></div>
            <div class="form-actions">
                <button class="button button-secondary" type="button" data-close>Close</button>
                <button class="button button-primary" type="button" data-create>Create Backup</button>
            </div>
        `;
        openModal(content);
        content.querySelector(".modal-close").addEventListener("click", closeModal);
        content.querySelector("[data-close]").addEventListener("click", closeModal);
        content.querySelector("[data-create]").addEventListener("click", createBackup);

        const list = content.querySelector("#backupList");
        if (!state.backups.length) {
            const empty = document.createElement("div");
            empty.className = "empty-state";
            empty.textContent = "No backups available yet.";
            list.appendChild(empty);
            return;
        }

        state.backups.forEach((backup) => {
            const row = document.createElement("div");
            row.className = "backup-row";
            const meta = document.createElement("div");
            meta.innerHTML = `<strong>${escapeHtml(backup.name)}</strong><div class="backup-meta">${escapeHtml(formatBytes(backup.size))} · ${escapeHtml(formatBackupTime(backup.createdAt))}</div>`;
            row.appendChild(meta);
            row.appendChild(createButton("Preview", "button button-secondary", () => previewBackup(backup.name)));
            row.appendChild(createButton("Download", "button button-secondary", () => downloadBackup(backup.name)));
            row.appendChild(createButton("Restore", "button button-success", () => confirmRestoreBackup(backup.name)));
            row.appendChild(createButton("Delete", "button button-danger", () => confirmDeleteBackup(backup.name)));
            list.appendChild(row);
        });
    }

    async function previewBackup(name) {
        try {
            const info = await apiFetch(`/api/backup/${encodeURIComponent(name)}/preview`);
            openConfirmModal({
                title: "Backup preview",
                message: `Backup: ${info.backup.sections} sections / ${info.backup.services} services. Current: ${info.current.sections} sections / ${info.current.services} services. Restore this backup?`,
                confirmText: "Restore backup",
                danger: true,
                onConfirm: () => restoreBackup(name)
            });
        } catch (error) { notify("error", "Backup preview failed", error.message); }
    }

    async function restoreBackup(name) {
        try {
            const result = await apiFetch("/api/restore", { method: "POST", body: { name, baseRevision: state.revision, saveId: newSaveId() } });
            state.config = normalizeConfig(result.config);
            state.revision = result.revision;
            state.serverRevision = result.revision;
            state.configDegraded = null;
            notify("success", "Configuration restored", name);
            try { await Promise.all([loadBackups(), loadStatus(), loadHistory()]); } catch (_) { /* the restore itself succeeded */ }
            render();
        } catch (error) {
            if (error.status === 409 || error.status === 428) { await loadConfig().catch(() => {}); render(); notify("warning", "Configuration changed elsewhere", "Nothing was restored. The latest configuration was loaded; try again."); }
            else notify("error", "Restore failed", error.message);
        }
    }

    // Dialog focus handling: focus moves into the dialog, Tab stays inside it and the previous focus is restored on close.
    let modalReturnFocus = null;
    const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    function modalFocusables() { return [...elements.modal.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null || el === document.activeElement); }
    function openModal(contentNode) {
        if (elements.modalOverlay.classList.contains("hidden")) modalReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        elements.modal.innerHTML = "";
        elements.modal.appendChild(contentNode);
        elements.modalOverlay.classList.remove("hidden");
        elements.modal.setAttribute("tabindex", "-1");
        const first = modalFocusables().find(el => !el.classList.contains("modal-close")) || modalFocusables()[0];
        (first || elements.modal).focus({ preventScroll: true });
    }
    document.addEventListener("keydown", event => {
        if (event.key !== "Tab" || elements.modalOverlay.classList.contains("hidden")) return;
        const items = modalFocusables();
        if (!items.length) { event.preventDefault(); elements.modal.focus(); return; }
        const first = items[0], last = items[items.length - 1];
        if (event.shiftKey && (document.activeElement === first || !elements.modal.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || !elements.modal.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    });

    function closeModal() {
        const wasOpen = !elements.modalOverlay.classList.contains("hidden");
        elements.modalOverlay.classList.add("hidden");
        elements.modal.innerHTML = "";
        if (wasOpen && modalReturnFocus && document.contains(modalReturnFocus)) { try { modalReturnFocus.focus({ preventScroll: true }); } catch (_) { /* element gone */ } }
        modalReturnFocus = null;
    }

    function readHostForm(form) {
        return {
            id: form.querySelector("#hostId, #newHostId, #bookmarkHostId")?.value.trim(),
            name: form.querySelector("#hostName, #newHostName, #bookmarkHostName")?.value.trim(),
            description: form.querySelector("#hostDescription, #newHostDescription, #bookmarkHostDescription")?.value.trim() || "",
            url: form.querySelector("#hostUrl, #newHostUrl, #bookmarkHostUrl")?.value.trim(),
            icon: form.querySelector("#hostIcon, #newHostIcon, #bookmarkHostIcon")?.value || "🌍",
            invertStatus: Boolean(form.querySelector("#hostInvert, #newHostInvert, #bookmarkHostInvert")?.checked),
            ...checkFieldData(form, form.id === "editHostForm" ? "host" : form.id === "bookmarkHostForm" ? "bookmarkHost" : "newHost")
        };
    }

    function updateHostPreview(form, preview) {
        const data = readHostForm(form);
        preview.innerHTML = `
            <div class="card-icon"></div>
            <h3 class="card-title">${escapeHtml(data.name || "New Host")}</h3>
            <div class="card-description">${escapeHtml(data.description || "Description")}</div>
            <div class="status status-online"><span class="status-dot"></span><span>Live preview</span></div>
        `;
        setIcon(preview.querySelector(".card-icon"), data.icon || "🌍", "🌍");
    }

    async function addHostFromForm(form) {
        const sectionIndex = Number(form.querySelector("#newHostSection").value);
        const data = readHostForm(form);
        const error = validateHost(data);
        if (error) return notify("warning", "Validation failed", error);
        const newHostSectionId = state.config.sections[sectionIndex].id;
        await mutateAndSave(cfg => {
            const target = sectionById(cfg, newHostSectionId);
            target.items.push(data);
            state.selectedSectionIndex = cfg.sections.indexOf(target);
        }, "Host added");
        form.reset();
        notify("success", "Host added", `${data.name} has been added.`);
    }

    async function createSection(payload) {
        await mutateAndSave(cfg => {
            cfg.sections.push({
                id: uniqueSectionId(slugify(payload.title), cfg),
                title: payload.title,
                icon: payload.icon || "▦",
                color: payload.color || "blue",
                widthPercent: normalizeSectionWidth(payload.widthPercent),
                items: []
            });
            state.selectedSectionIndex = cfg.sections.length - 1;
        }, "Section added");
    }

    function validateHost(host, originalId = null) {
        if (!host.id) return "ID is required.";
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(host.id)) return "ID may only contain letters, numbers, underscore and dash.";
        if (!host.name) return "Name is required.";
        if (!host.url) return "URL / IP is required.";
        const existing = getAllHostIds().filter((id) => id !== originalId);
        if (existing.includes(host.id)) return "ID must be unique.";
        if (!isValidTarget(host.url)) return "URL / IP must be http(s), a hostname or an IP address.";
        if (host.checkType === "http" && !/^https?:\/\//i.test(host.url)) return "HTTP checks require an http(s) URL.";
        if (host.checkType === "tcp" && !host.checkPort && !/^https?:\/\//i.test(host.url)) return "Enter a TCP port for this host.";
        for (const [key, max] of [["checkPort", 65535], ["expectedStatus", 599], ["warnResponseMs", 60000], ["tlsWarnDays", 365], ["failureThreshold", 10]]) {
            if (!Number.isInteger(host[key]) || host[key] < 0 || host[key] > max) return `Invalid ${key}.`;
        }
        if (host.checkPath && (!host.checkPath.startsWith("/") || host.checkPath.length > 200 || /\s|#/.test(host.checkPath))) return "HTTP path must start with / and may include a ?query.";
        if (host.expectedText && host.expectedText.length > 120) return "Expected text is limited to 120 characters.";
        return null;
    }

    // ---- Saving: serialized, revision-checked, no automatic overwrite ---------------------------------------------
    // Every change is applied to a copy of the configuration this page last saw (state.revision). The server only
    // accepts it when that revision is still current (409 otherwise). Mutators are ID based, so re-applying a change
    // on top of a newer configuration touches the same host/section, never "whatever sits at that index now".
    let saveQueue = Promise.resolve();
    const newSaveId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

    function sectionById(cfg, id) {
        const found = cfg.sections.find(entry => entry.id === id);
        if (!found) throw new Error("This section no longer exists (it was removed elsewhere).");
        return found;
    }
    function findHost(cfg, id) {
        for (const section of cfg.sections) {
            const itemIndex = section.items.findIndex(entry => entry.id === id);
            if (itemIndex >= 0) return { section, itemIndex, item: section.items[itemIndex] };
        }
        return null;
    }

    function mutateAndSave(mutator, successMessage) {
        const run = saveQueue.then(() => performSave(mutator, successMessage));
        saveQueue = run.catch(() => {});
        return run;
    }

    async function postSave(config, baseRevision, saveId) {
        return apiFetch("/api/save-config", { method: "POST", body: { config, baseRevision, saveId } });
    }

    async function performSave(mutator, successMessage) {
        if (state.saveBlocked) { notify("warning", "Change not saved", "Resolve the configuration conflict first."); return false; }
        if (state.configDegraded) { notify("error", "Change not saved", "The configuration file on the server is damaged. Restore a backup first."); return false; }
        const base = deepClone(state.config);
        const baseRevision = state.revision;
        const draft = deepClone(state.config);
        let next;
        try { next = normalizeConfig(mutator(draft) || draft); }
        catch (error) { notify("warning", "Change not applied", error.message); return false; }
        const saveId = newSaveId();
        state.saving++;
        let counted = true;
        const doneSaving = () => { if (counted) { counted = false; state.saving--; } };
        state.config = next;
        render();
        try {
            let saved;
            try { saved = await postSave(next, baseRevision, saveId); }
            catch (error) {
                if (error.status) throw error;
                saved = await reconcileLostResponse(next, baseRevision, saveId);   // network failure: did the save happen?
            }
            state.config = normalizeConfig(saved.config || next);
            state.revision = saved.revision;
            state.serverRevision = saved.revision;
            doneSaving();
            // The configuration IS saved at this point: nothing below may roll it back.
            try { await loadBackups(); } catch (_) { /* backup list is cosmetic */ }
            notify("success", "Success", successMessage || "Configuration saved successfully.");
            render();
            return true;
        } catch (error) {
            doneSaving();
            if (error.status === 409 || error.status === 428) return resolveConflict(mutator, successMessage, base);
            state.config = base;
            render();
            notify("error", "Failed to save", error.message);
            return false;
        }
    }

    // The response got lost. Ask the server what happened (saveId) before deciding to retry.
    async function reconcileLostResponse(config, baseRevision, saveId) {
        let current;
        try { current = await apiFetch("/api/config"); }
        catch (_) { throw new Error("The server could not be reached; the change may or may not have been saved. Reload the page to see the current state."); }
        if (current.saveId === saveId) return { config: current.config, revision: current.revision };
        if (current.revision === baseRevision) return postSave(config, baseRevision, saveId);   // same saveId: idempotent
        throw Object.assign(new Error("The configuration changed while saving."), { status: 409 });
    }

    // Someone else changed the configuration. Nothing was written. The user decides; there is no silent overwrite.
    async function resolveConflict(mutator, successMessage, base) {
        state.saveBlocked = true;
        let latest = null;
        try { latest = await apiFetch("/api/config"); } catch (_) { /* offer discard only */ }
        return new Promise(resolve => {
            const content = document.createElement("div");
            content.setAttribute("role", "alertdialog");
            content.innerHTML = `
                <div class="modal-header"><div>
                    <h2 class="modal-title">Configuration changed elsewhere</h2>
                    <p class="modal-subtitle">Another browser or user saved a newer configuration. Your change was <strong>not</strong> saved and nothing was overwritten.</p>
                </div></div>
                <div class="form-actions">
                    <button class="button button-secondary" type="button" data-discard>Discard my change and load the latest</button>
                    <button class="button button-success" type="button" data-reapply ${latest ? "" : "disabled"}>Load the latest and re-apply my change</button>
                </div>`;
            openModal(content);
            const adopt = () => { if (latest) { state.config = normalizeConfig(latest.config); state.revision = latest.revision; state.serverRevision = latest.revision; } else state.config = base; };
            content.querySelector("[data-discard]").addEventListener("click", () => { adopt(); state.saveBlocked = false; closeModal(); render(); resolve(false); });
            content.querySelector("[data-reapply]").addEventListener("click", async () => {
                adopt(); state.saveBlocked = false; closeModal(); render();
                resolve(await performSave(mutator, successMessage));
            });
            content.querySelector("[data-discard]").focus();
        });
    }

    function confirmDeleteHost(sectionIndex, itemIndex) {
        const item = state.config.sections[sectionIndex].items[itemIndex];
        const hostId = item.id;
        openConfirmModal({
            title: "Delete Host",
            message: `Delete ${item.name}? This cannot be undone without restoring a backup.`,
            confirmText: "Delete Host",
            danger: true,
            onConfirm: async () => mutateAndSave(cfg => {
                const found = findHost(cfg, hostId);
                if (found) found.section.items.splice(found.itemIndex, 1);
            }, "Host deleted")
        });
    }

    function confirmDeleteSection(sectionIndex) {
        const section = state.config.sections[sectionIndex];
        const deleteSectionId = section.id;
        openConfirmModal({
            title: "Delete Section",
            message: `Delete ${section.title} and all hosts inside it?`,
            confirmText: "Delete Section",
            danger: true,
            onConfirm: async () => mutateAndSave(cfg => {
                const at = cfg.sections.findIndex(entry => entry.id === deleteSectionId);
                if (at >= 0) cfg.sections.splice(at, 1);
                state.selectedSectionIndex = 0;
            }, "Section deleted")
        });
    }

    function toggleSectionCollapse(sectionIndex) {
        const section = state.config.sections[sectionIndex];
        const key = section.id || section.title || String(sectionIndex);
        if (state.collapsedSections.has(key)) state.collapsedSections.delete(key);
        else state.collapsedSections.add(key);
        localStorage.setItem("dashboard-collapsed-sections", JSON.stringify([...state.collapsedSections]));
        renderDashboard();
    }

    function isSectionCollapsed(section) {
        const key = section.id || section.title;
        return state.collapsedSections.has(key);
    }

    function focusAddHost(sectionIndex) {
        state.selectedSectionIndex = sectionIndex;
        state.sidebarTab = "host";
        renderSidebar();
        const select = document.getElementById("newHostSection");
        if (select) select.value = String(sectionIndex);
        setSidebarOpen(true, "host");
    }

    // Bookmarks from Chrome/Edge typically provide text/uri-list and text/html;
    // Firefox can also provide text/x-moz-url (URL followed by the title).
    // Only inspect the payload in a drop handler: browsers block getData during dragover.
    function isExternalBookmarkDrag(event) {
        if (state.drag || !event.dataTransfer) return false;
        const types = Array.from(event.dataTransfer.types || []);
        if (types.includes("Files")) return false;
        return ["text/uri-list", "text/x-moz-url", "text/plain", "text/html"].some(type => types.includes(type));
    }

    function normalizedBookmarkUrl(raw) {
        if (typeof raw !== "string") return null;
        const value = raw.trim();
        if (!value || value.length > 300 || /[\u0000-\u001f\u007f<>"']/.test(value)) return null;
        try {
            const url = new URL(value);
            if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
            return url.href;
        } catch (_) { return null; }
    }

    function bookmarkFromDrop(dataTransfer) {
        if (!dataTransfer) return null;
        const get = type => {
            try { return String(dataTransfer.getData(type) || "").slice(0, 8192); }
            catch (_) { return ""; }
        };
        let url = "", title = "";
        const moz = get("text/x-moz-url").split(/\r?\n/);
        if (moz.length > 1 && normalizedBookmarkUrl(moz[0])) {
            url = moz[0];
            title = moz.slice(1).join(" ");
        }
        if (!url) {
            url = get("text/uri-list").split(/\r?\n/).map(x => x.trim())
                .find(x => x && !x.startsWith("#") && normalizedBookmarkUrl(x)) || "";
        }
        // HTML provides the human-readable bookmark title in many browsers.
        const html = get("text/html");
        if (html) {
            // Parsing into an inert template prevents bookmark HTML from becoming live DOM.
            const template = document.createElement("template");
            template.innerHTML = html;
            const anchor = template.content.querySelector("a[href]");
            if (anchor) {
                if (!url) url = anchor.getAttribute("href") || "";
                if (!title) title = anchor.textContent || "";
            }
        }
        const plain = get("text/plain");
        if (!url && plain) {
            const lines = plain.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
            url = lines.find(x => normalizedBookmarkUrl(x)) || "";
            if (!title) title = lines.find(x => x !== url) || "";
        }
        const safeUrl = normalizedBookmarkUrl(url);
        if (!safeUrl) return null;
        const hostname = new URL(safeUrl).hostname.replace(/^www\./i, "");
        const fallback = hostname.includes(".") && !/^[\d.]+$/.test(hostname)
            ? hostname.split(".")[0].replace(/[-_]/g, " ") : hostname;
        title = String(title || fallback.replace(/\b[a-z]/g, c => c.toUpperCase())).replace(/\s+/g, " ").trim().slice(0, 100);
        return { url: safeUrl, title: title || hostname };
    }

    function suggestedBookmarkIcon(bookmark) {
        const text = `${new URL(bookmark.url).hostname} ${bookmark.title}`.toLowerCase();
        const names = [
            ["proxmox-backup-server", /\b(?:pbs|proxmox[ -]?backup)\b/],
            ["proxmox", /\bproxmox\b/], ["jellyfin", /\bjellyfin\b/],
            ["docker", /\bdocker\b/], ["synology", /\bsynology\b/],
            ["checkmk", /\bcheckmk\b/], ["uptime-kuma", /\buptime[ .-]?kuma\b/],
            ["portainer", /\bportainer\b/], ["home-assistant", /\bhome[ .-]?assistant\b/],
            ["grafana", /\bgrafana\b/], ["unifi", /\bunifi\b/],
            ["github", /\bgithub\b/], ["truenas", /\btruenas\b/]
        ];
        const match = names.find(([, pattern]) => pattern.test(text));
        return match ? `di:${match[0]}` : "🌐";
    }

    function findBookmarkDuplicate(url) {
        const normal = normalizedBookmarkUrl(url);
        if (!normal) return null;
        for (const section of state.config.sections) {
            for (const item of section.items) {
                if (normalizedBookmarkUrl(item.url) === normal) return { section: section.title, name: item.name };
            }
        }
        return null;
    }

    function clearDropHighlights() {
        elements.dashboard.querySelectorAll(".bookmark-drop-active, .drag-over")
            .forEach(element => element.classList.remove("bookmark-drop-active", "drag-over"));
    }

    function openBookmarkImportModal(sectionIndex, bookmark) {
        if (!state.editMode || !state.authenticated || !state.config.sections[sectionIndex]) return;
        const content = document.createElement("div");
        content.className = "bookmark-import-modal";
        content.innerHTML = `
            <div class="modal-header">
                <div>
                    <h2 class="modal-title">Add Bookmark</h2>
                    <p class="modal-subtitle">Review the bookmark before adding it to the dashboard.</p>
                </div>
                <button class="modal-close" type="button" aria-label="Close">×</button>
            </div>
            <div class="modal-grid">
                <form id="bookmarkHostForm" novalidate></form>
                <aside class="bookmark-import-aside">
                    <h3>Live Preview</h3><div id="bookmarkHostPreview" class="preview-card"></div>
                    <h3>Icon Picker</h3><div id="bookmarkIconPicker"></div>
                </aside>
            </div>
        `;
        const form = content.querySelector("#bookmarkHostForm");
        form.append(createSelectField("Section", "bookmarkSectionIndex", state.config.sections.map((section, index) =>
            ({ value: String(index), label: section.title })), String(sectionIndex)));
        form.append(createInputField("Name", "bookmarkHostName", "Bookmark name", bookmark.title));
        form.append(createInputField("URL / IP", "bookmarkHostUrl", "https://example.com", bookmark.url));
        form.append(createTextAreaField("Description (optional)", "bookmarkHostDescription", "Short description"));
        const icon = suggestedBookmarkIcon(bookmark);
        form.append(createSelectField("Icon", "bookmarkHostIcon", iconOptions(ALL_ICONS, icon), icon));
        const duplicateWarning = document.createElement("p");
        duplicateWarning.className = "bookmark-duplicate-warning";
        duplicateWarning.setAttribute("role", "status");
        form.append(duplicateWarning);
        const duplicateChoice = createCheckboxField("Add even if this URL already exists", "bookmarkAllowDuplicate", false);
        duplicateChoice.classList.add("bookmark-duplicate-choice");
        form.append(duplicateChoice);
        const advanced = document.createElement("details");
        advanced.className = "bookmark-advanced";
        const summary = document.createElement("summary");
        summary.textContent = "Advanced: ID and health checks";
        advanced.append(summary);
        advanced.append(createInputField("ID (unique)", "bookmarkHostId", "e.g. my-new-host", uniqueHostId(slugify(bookmark.title))));
        appendCheckFields(advanced, "bookmarkHost");
        advanced.append(createCheckboxField("Invert status", "bookmarkHostInvert", false));
        form.append(advanced);
        const actions = document.createElement("div");
        actions.className = "form-actions";
        actions.append(createButton("Cancel", "button button-secondary", closeModal));
        actions.append(createButton("Add Bookmark", "button button-success", null, "submit"));
        form.append(actions);
        const preview = content.querySelector("#bookmarkHostPreview");
        content.querySelector("#bookmarkIconPicker").append(mountIconPicker(form.querySelector("#bookmarkHostIcon"), update));
        const faviconFinder = attachFaviconFinder(form, update, { autoOnUrlChange: true });
        function update() {
            updateHostPreview(form, preview);
            const duplicate = findBookmarkDuplicate(form.querySelector("#bookmarkHostUrl").value);
            duplicateWarning.hidden = !duplicate;
            duplicateChoice.hidden = !duplicate;
            duplicateWarning.textContent = duplicate ? `This URL already exists as “${duplicate.name}” in “${duplicate.section}”.` : "";
            if (!duplicate) duplicateChoice.querySelector("input").checked = false;
        }
        form.addEventListener("input", update);
        form.addEventListener("change", update);
        form.querySelector("#bookmarkHostName").addEventListener("input", () => {
            const id = form.querySelector("#bookmarkHostId");
            if (!id.dataset.touched) id.value = uniqueHostId(slugify(form.querySelector("#bookmarkHostName").value));
        });
        form.querySelector("#bookmarkHostId").addEventListener("input", event => { event.target.dataset.touched = "true"; });
        form.addEventListener("submit", async event => {
            event.preventDefault();
            if (!state.editMode || !state.authenticated) return;
            const targetIndex = Number(form.querySelector("#bookmarkSectionIndex").value);
            if (!Number.isInteger(targetIndex) || !state.config.sections[targetIndex]) {
                notify("warning", "Invalid section", "Choose a valid section.");
                return;
            }
            const data = readHostForm(form);
            const safeUrl = normalizedBookmarkUrl(data.url);
            if (!safeUrl) {
                notify("warning", "Invalid bookmark URL", "Only HTTP(S) links without embedded passwords are accepted.");
                return;
            }
            data.url = safeUrl;
            const error = validateHost(data);
            if (error) return notify("warning", "Validation failed", error);
            if (findBookmarkDuplicate(data.url) && !form.querySelector("#bookmarkAllowDuplicate").checked) {
                return notify("warning", "Duplicate bookmark", "This URL is already saved. Confirm the duplicate to add it again.");
            }
            const bookmarkSectionId = state.config.sections[targetIndex].id;
            const saved = await mutateAndSave(cfg => {
                const target = sectionById(cfg, bookmarkSectionId);
                target.items.push(data);
                state.selectedSectionIndex = cfg.sections.indexOf(target);
            }, "Bookmark added");
            if (saved) closeModal();
        });
        openModal(content);
        content.querySelector(".modal-close").addEventListener("click", closeModal);
        update();
        form.querySelector("#bookmarkHostName").focus();
        void faviconFinder.loadAutomatically();
    }

    function handleSectionDragOver(event) {
        if (state.drag?.type === "host") {
            // The grid of a newly created section has no cards and can be 0px tall.
            // Accept internal host drops on the entire section, including empty space.
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            event.currentTarget.classList.add("drag-over");
        } else if (state.drag?.type === "section") {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            event.currentTarget.classList.add("drag-over");
        } else if (isExternalBookmarkDrag(event)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            event.currentTarget.classList.add("bookmark-drop-active");
        }
    }

    function handleSectionDrop(event, targetSectionIndex) {
        if (state.drag?.type === "host") {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.classList.remove("drag-over");
            moveHostAndSave(targetSectionIndex, state.config.sections[targetSectionIndex].items.length);
            return;
        }
        if (state.drag?.type === "section") {
            event.preventDefault();
            event.currentTarget.classList.remove("drag-over");
            const from = state.drag.fromSectionIndex;
            state.drag = null;
            if (from === targetSectionIndex) return;
            const movedId = state.config.sections[from].id;
            const beforeId = state.config.sections[targetSectionIndex]?.id;
            mutateAndSave(cfg => {
                const fromAt = cfg.sections.findIndex(entry => entry.id === movedId);
                if (fromAt < 0) throw new Error("This section no longer exists.");
                const [moved] = cfg.sections.splice(fromAt, 1);
                const beforeAt = cfg.sections.findIndex(entry => entry.id === beforeId);
                cfg.sections.splice(beforeAt < 0 ? cfg.sections.length : beforeAt, 0, moved);
            }, "Section order saved");
            return;
        }
        if (!state.editMode || !state.authenticated || !isExternalBookmarkDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        clearDropHighlights();
        const bookmark = bookmarkFromDrop(event.dataTransfer);
        if (!bookmark) {
            notify("warning", "Unsupported bookmark", "Drop a valid HTTP or HTTPS link without embedded credentials.");
            return;
        }
        openBookmarkImportModal(targetSectionIndex, bookmark);
    }

    function handleHostGridDragOver(event) {
        if (state.drag?.type !== "host") return;
        event.preventDefault();
        event.currentTarget.classList.add("drag-over");
    }

    function handleHostGridDrop(event, targetSectionIndex) {
        if (state.drag?.type !== "host") return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.classList.remove("drag-over");
        const targetIndex = state.config.sections[targetSectionIndex].items.length;
        moveHostAndSave(targetSectionIndex, targetIndex);
    }

    function handleHostCardDragOver(event) {
        if (state.drag?.type !== "host") return;
        event.preventDefault();
        event.currentTarget.classList.add("drag-over");
    }

    function handleHostCardDrop(event, targetSectionIndex, targetItemIndex) {
        if (state.drag?.type !== "host") return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.classList.remove("drag-over");
        moveHostAndSave(targetSectionIndex, targetItemIndex);
    }

    function handleDragLeave(event) {
        if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget)) return;
        event.currentTarget.classList.remove("drag-over", "bookmark-drop-active");
    }

    function moveHostAndSave(targetSectionIndex, targetItemIndex) {
        const drag = state.drag;
        state.drag = null;
        if (!drag || drag.type !== "host") return;
        if (drag.fromSectionIndex === targetSectionIndex && drag.fromItemIndex === targetItemIndex) return;
        const movedHostId = state.config.sections[drag.fromSectionIndex]?.items[drag.fromItemIndex]?.id;
        const targetSectionId = state.config.sections[targetSectionIndex]?.id;
        const beforeHostId = state.config.sections[targetSectionIndex]?.items[targetItemIndex]?.id || null;
        if (!movedHostId || !targetSectionId) return;
        mutateAndSave(cfg => {
            const found = findHost(cfg, movedHostId);
            if (!found) throw new Error("This host no longer exists.");
            const [host] = found.section.items.splice(found.itemIndex, 1);
            const target = sectionById(cfg, targetSectionId);
            const beforeAt = beforeHostId ? target.items.findIndex(entry => entry.id === beforeHostId) : -1;
            target.items.splice(beforeAt < 0 ? target.items.length : beforeAt, 0, host);
            state.selectedSectionIndex = cfg.sections.indexOf(target);
        }, "Host order saved");
    }

    async function createBackup() {
        try {
            const result = await apiFetch("/api/backup", { method: "POST" });
            await loadBackups();
            notify("info", "Backup Created", result.name || "Backup saved.");
            render();
        } catch (error) {
            notify("error", "Backup failed", error.message);
        }
    }

    function exportConfig() {
        const blob = new Blob([JSON.stringify(state.config, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "config.json";
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        notify("info", "Export Complete", "config.json has been downloaded.");
    }

    async function importConfigFile(file, message) {
        try {
            const text = await file.text();
            const imported = JSON.parse(text);
            await mutateAndSave(() => normalizeConfig(imported), message || "Configuration imported");
        } catch (error) {
            notify("error", "Import failed", error.message);
        }
    }

    function downloadBackup(name) {
        window.open(`/api/backup/${encodeURIComponent(name)}`, "_blank", "noopener");
    }

    function confirmRestoreBackup(name) {
        // Preview validates the backup before allowing the restore.
        previewBackup(name);
    }

    function confirmDeleteBackup(name) {
        openConfirmModal({
            title: "Delete Backup",
            message: `Delete backup ${name}?`,
            confirmText: "Delete",
            danger: true,
            onConfirm: async () => {
                try {
                    await apiFetch(`/api/backup/${encodeURIComponent(name)}`, { method: "DELETE" });
                    await loadBackups();
                    notify("success", "Backup deleted", name);
                    openBackupsModal();
                } catch (error) {
                    notify("error", "Delete failed", error.message);
                }
            }
        });
    }

    async function saveSecuritySettings(form) {
        const currentPassword = form.querySelector("#currentPassword").value;
        const newPassword = form.querySelector("#newPassword").value;
        const confirmPassword = form.querySelector("#confirmPassword").value;
        const sessionTimeoutMinutes = Number(form.querySelector("#sessionTimeout").value);
        const privateView = form.querySelector("#privateView").checked;

        if (newPassword && newPassword !== confirmPassword) {
            return notify("warning", "Password mismatch", "New password and confirmation do not match.");
        }
        if (newPassword && newPassword.length < 16) {
            return notify("warning", "Weak password", "Use at least 16 characters.");
        }

        try {
            state.security = await apiFetch("/api/security", {
                method: "POST",
                body: { currentPassword, newPassword, sessionTimeoutMinutes, privateView }
            });
            form.reset();
            form.querySelector("#sessionTimeout").value = String(state.security.sessionTimeoutMinutes || 30);
            form.querySelector("#privateView").checked = Boolean(state.security.privateView);
            state.privateView = Boolean(state.security.privateView);
            notify("success", "Security saved", "Edit mode security settings were updated.");
        } catch (error) {
            notify("error", "Security update failed", error.message);
        }
    }

    function notify(type, title, message) {
        const entry = { type, title, message, timestamp: Date.now() };
        state.notifications.unshift(entry);
        state.notifications = state.notifications.slice(0, 8);

        const toast = document.createElement("div");
        toast.className = `toast ${type}`;
        const content = document.createElement("div");
        const strong = document.createElement("strong");
        strong.textContent = title;
        const paragraph = document.createElement("p");
        paragraph.textContent = message || "";
        content.append(strong, paragraph);
        const close = document.createElement("button");
        close.className = "toast-close";
        close.type = "button";
        close.textContent = "×";
        close.addEventListener("click", () => toast.remove());
        toast.append(content, close);
        elements.toastContainer.appendChild(toast);
        window.setTimeout(() => toast.remove(), 5200);

        if (state.editMode) renderEditPanels();
    }

    function showFatalError(error) {
        elements.dashboard.innerHTML = "";
        const box = document.createElement("div");
        box.className = "empty-state";
        box.textContent = `Could not load dashboard: ${error.message}`;
        elements.dashboard.appendChild(box);
    }

    function toggleTheme() {
        state.theme = state.theme === "dark" ? "light" : "dark";
        localStorage.setItem("dashboard-theme", state.theme);
        applyTheme();
        render();
    }

    function applyTheme() {
        document.body.classList.toggle("light-theme", state.theme === "light");
    }

    function safeHref(target) {
        const value = String(target || "").trim();
        if (/^https?:\/\//i.test(value)) return value;
        if (!value || /[\s<>"']/g.test(value)) return "#";
        return `http://${value}`;
    }

    function isValidTarget(target) {
        const value = String(target || "").trim();
        if (value.length < 1 || value.length > 300 || /[\u0000-\u001f<>"']/g.test(value)) return false;
        if (/^https?:\/\//i.test(value)) {
            try {
                const parsed = new URL(value);
                return ["http:", "https:"].includes(parsed.protocol);
            } catch (_) {
                return false;
            }
        }
        return /^[a-zA-Z0-9_.-]+$/.test(value);
    }

    function getAllHostIds() {
        return state.config.sections.flatMap((section) => section.items.map((item) => item.id));
    }

    function uniqueHostId(base) {
        const existing = new Set(getAllHostIds());
        let candidate = base || "host";
        let index = 2;
        while (existing.has(candidate)) {
            candidate = `${base}-${index}`;
            index += 1;
        }
        return candidate;
    }

    function uniqueSectionId(base, cfg = state.config) {
        const existing = new Set(cfg.sections.map((section) => section.id));
        let candidate = base || "section";
        let index = 2;
        while (existing.has(candidate)) {
            candidate = `${base}-${index}`;
            index += 1;
        }
        return candidate;
    }

    function generateUniqueHostId(name) {
        return uniqueHostId(slugify(name));
    }

    function generateUniqueSectionId(name) {
        return uniqueSectionId(slugify(name));
    }

    function slugify(value) {
        return String(value || "item")
            .toLowerCase()
            .normalize("NFKD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 48) || "item";
    }

    function deepClone(value) {
        return JSON.parse(JSON.stringify(value));
    }

    function escapeHtml(value) {
        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }

    function escapeAttr(value) {
        return escapeHtml(value).replace(/`/g, "&#096;");
    }

    function withAlpha(hex, alpha) {
        const value = hex.replace("#", "");
        const r = parseInt(value.substring(0, 2), 16);
        const g = parseInt(value.substring(2, 4), 16);
        const b = parseInt(value.substring(4, 6), 16);
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }

    function formatBytes(bytes) {
        if (!Number.isFinite(bytes)) return "0 B";
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    }

    function formatBackupTime(value) {
        if (!value) return "unknown";
        return new Date(value).toLocaleString("en-GB");
    }
})();
