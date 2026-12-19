"use strict";
// Syntax-check every JavaScript file of the project (server modules, frontend, scripts, tests) without running it.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const dirs = [".", "site", "scripts", "tests"];
const files = dirs.flatMap(dir => fs.readdirSync(path.join(root, dir)).filter(n => n.endsWith(".js")).map(n => path.join(dir, n)));
let failed = 0;
for (const file of files) {
    const result = spawnSync(process.execPath, ["--check", path.join(root, file)], { encoding: "utf8" });
    if (result.status !== 0) { failed++; console.error(`Syntax error in ${file}\n${result.stderr}`); }
}
if (failed) process.exit(1);
console.log(`Syntax OK (${files.length} JavaScript files).`);
