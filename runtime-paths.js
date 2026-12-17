"use strict";
const path = require("node:path");

// Resolve runtime files once, identically for the API and standalone monitor.
const SITE_DIR = process.env.SITE_DIR || "/site";
const DATA_DIR = process.env.DATA_DIR || "/data";
const CONFIG_PATH = process.env.CONFIG_PATH || path.join(SITE_DIR, "config.json");
const STATUS_PATH = process.env.STATUS_PATH || path.join(SITE_DIR, "status.json");
const HISTORY_PATH = process.env.HISTORY_PATH || path.join(DATA_DIR, "status-history.json");
const EVENTS_PATH = process.env.EVENTS_PATH || path.join(DATA_DIR, "events.json");

module.exports = { SITE_DIR, DATA_DIR, CONFIG_PATH, STATUS_PATH, HISTORY_PATH, EVENTS_PATH };
