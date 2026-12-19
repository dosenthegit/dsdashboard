"use strict";
// F05/N14/C07: update.sh and restore.sh, exercised against a stub `docker` executable (no Docker daemon needed).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const hasBash = spawnSync("bash", ["--version"]).status === 0 && spawnSync("tar", ["--version"]).status === 0;

function project() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-update-"));
    fs.mkdirSync(path.join(dir, "scripts")); fs.mkdirSync(path.join(dir, "bin"));
    for (const f of ["update.sh", "restore.sh"]) { fs.copyFileSync(path.join(root, "scripts", f), path.join(dir, "scripts", f)); fs.chmodSync(path.join(dir, "scripts", f), 0o755); }
    fs.writeFileSync(path.join(dir, "compose.hub.yaml"), "services: {}\n");
    fs.writeFileSync(path.join(dir, ".env"), "DASHBOARD_ADMIN_PASSWORD=secret-for-test-only\n");
    fs.mkdirSync(path.join(dir, "site")); fs.writeFileSync(path.join(dir, "site", "config.json"), '{"sections":[]}');
    fs.mkdirSync(path.join(dir, "data/icon-cache"), { recursive: true }); fs.writeFileSync(path.join(dir, "data/security.json"), '{"hash":"x"}');
    fs.writeFileSync(path.join(dir, "data/icon-cache/big.svg"), "<svg/>");
    // Stub: records every call; behavior is selected through STUB_* variables.
    fs.writeFileSync(path.join(dir, "bin", "docker"), `#!/bin/sh
echo "$@" >> "$STUB_LOG"
case "$*" in
  *" pull"*) [ -n "$STUB_PULL_FAIL" ] && exit 1; exit 0 ;;
  *" ps -q"*) [ -n "$STUB_NOT_RUNNING" ] && exit 0; echo cid123; exit 0 ;;
  *" stop"*) touch "$STUB_DIR/stopped"; exit 0 ;;
  *" start"*) rm -f "$STUB_DIR/stopped"; exit 0 ;;
  *" up -d"*) [ -n "$STUB_UP_FAIL" ] && exit 1; rm -f "$STUB_DIR/stopped"; exit 0 ;;
  "inspect -f {{.Image}}"*) echo sha256:previousimage; exit 0 ;;
  "inspect -f {{index"*) echo 4.3.0; exit 0 ;;
  "inspect -f {{if .State.Health}}"*) echo "\${STUB_HEALTH:-healthy}"; exit 0 ;;
  "image tag"*) exit 0 ;;
esac
exit 0
`, { mode: 0o755 });
    return dir;
}
const run = (dir, script, args = [], env = {}) => spawnSync("bash", [path.join(dir, "scripts", script), ...args], {
    cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, STUB_LOG: path.join(dir, "docker.log"), STUB_DIR: dir, UPDATE_HEALTH_INTERVAL: "0", UPDATE_HEALTH_ATTEMPTS: "3", ...env }
});
const calls = dir => fs.existsSync(path.join(dir, "docker.log")) ? fs.readFileSync(path.join(dir, "docker.log"), "utf8").split("\n").filter(Boolean) : [];
const archives = dir => fs.readdirSync(path.join(dir, "backups")).filter(n => n.endsWith(".tar.gz"));

test("update.sh: consistent offline backup — stop, tar, verify, checksum, then start; private permissions; previous image tagged", { skip: !hasBash }, () => {
    const dir = project();
    const r = run(dir, "update.sh");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const log = calls(dir);
    const idx = pattern => log.findIndex(line => pattern.test(line));
    assert.ok(idx(/ pull/) < idx(/ stop/) && idx(/ stop/) < idx(/ up -d/), "order: pull, stop writers, start new version");
    const [archive] = archives(dir);
    const full = path.join(dir, "backups", archive);
    assert.equal(fs.statSync(full).mode & 0o777, 0o600, "archive is private (umask 077)");
    assert.equal(fs.statSync(path.join(dir, "backups")).mode & 0o777, 0o700);
    assert.ok(fs.existsSync(full + ".sha256") && fs.existsSync(full + ".meta"));
    const listing = spawnSync("tar", ["-tzf", full], { encoding: "utf8" }).stdout;
    assert.match(listing, /site\/config\.json/); assert.match(listing, /data\/security\.json/); assert.match(listing, /\.env/);
    assert.doesNotMatch(listing, /icon-cache/, "re-downloadable caches are excluded by default");
    assert.match(fs.readFileSync(full + ".meta", "utf8"), /mode=offline-consistent/);
    assert.ok(log.some(l => /^image tag sha256:previousimage dsdashboard-previous:/.test(l)), "previous image kept under a tag");
    assert.equal(fs.existsSync(path.join(dir, "stopped")), false, "container was started again");
    assert.equal(spawnSync("sha256sum", ["-c", "--status", path.basename(full) + ".sha256"], { cwd: path.join(dir, "backups") }).status, 0);
});

test("update.sh: --online does not stop the container; --with-caches includes caches", { skip: !hasBash }, () => {
    const dir = project();
    const r = run(dir, "update.sh", ["--online", "--with-caches"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!calls(dir).some(l => / stop/.test(l)));
    const full = path.join(dir, "backups", archives(dir)[0]);
    assert.match(spawnSync("tar", ["-tzf", full], { encoding: "utf8" }).stdout, /icon-cache/);
    assert.match(fs.readFileSync(full + ".meta", "utf8"), /mode=online/);
});

test("update.sh: a failed pull changes nothing (no stop, no archive)", { skip: !hasBash }, () => {
    const dir = project();
    const r = run(dir, "update.sh", [], { STUB_PULL_FAIL: "1" });
    assert.notEqual(r.status, 0); assert.match(r.stderr, /pull failed/i);
    assert.ok(!calls(dir).some(l => / stop| up -d/.test(l)));
    assert.equal(fs.existsSync(path.join(dir, "backups")) ? archives(dir).length : 0, 0);
});

test("update.sh: if the archive cannot be created the old container is started again and the update aborts", { skip: !hasBash }, () => {
    const dir = project();
    // a `tar` that fails, placed first in PATH
    fs.writeFileSync(path.join(dir, "bin", "tar"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
    const r = run(dir, "update.sh");
    assert.notEqual(r.status, 0); assert.match(r.stderr, /backup/i);
    const log = calls(dir);
    assert.ok(log.some(l => / stop/.test(l)) && log.some(l => / start| up -d/.test(l)), "old container restarted");
    assert.ok(!log.some(l => / up -d --no-build/.test(l) && log.indexOf(l) < log.findIndex(x => / stop/.test(x))), "new version never started before the backup");
    assert.equal(archives(dir).length, 0, "no half-written archive is left behind");
    assert.equal(fs.readdirSync(path.join(dir, "backups")).filter(n => n.endsWith(".partial")).length, 0);
    assert.equal(fs.existsSync(path.join(dir, "stopped")), false);
});

test("update.sh: unhealthy new version is reported without automatic rollback; start failure keeps data and backup", { skip: !hasBash }, () => {
    let dir = project();
    let r = run(dir, "update.sh", [], { STUB_HEALTH: "unhealthy" });
    assert.notEqual(r.status, 0); assert.match(r.stderr, /No automatic rollback/); assert.match(r.stderr, /restore\.sh/);
    assert.equal(archives(dir).length, 1);
    dir = project();
    r = run(dir, "update.sh", [], { STUB_UP_FAIL: "1" });
    assert.notEqual(r.status, 0); assert.match(r.stderr, /Manual rollback/); assert.equal(archives(dir).length, 1);
    assert.equal(fs.readFileSync(path.join(dir, "site/config.json"), "utf8"), '{"sections":[]}', "data untouched");
});

test("update.sh: archive retention keeps only UPDATE_BACKUP_KEEP archives with their companion files", { skip: !hasBash }, () => {
    const dir = project();
    fs.mkdirSync(path.join(dir, "backups"), { mode: 0o700 });
    for (let i = 1; i <= 6; i++) {
        const base = path.join(dir, "backups", `dsdashboard-before-update-2025010${i}-000000.tar.gz`);
        for (const ext of ["", ".sha256", ".meta"]) fs.writeFileSync(base + ext, "x");
        fs.utimesSync(base, new Date(2025, 0, i), new Date(2025, 0, i));
    }
    assert.equal(run(dir, "update.sh", [], { UPDATE_BACKUP_KEEP: "3" }).status, 0);
    assert.equal(archives(dir).length, 3);
    assert.equal(fs.readdirSync(path.join(dir, "backups")).filter(n => n.endsWith(".sha256")).length, 3, "companion files pruned with their archive");
});

test("restore.sh: restores into a NEW directory, verifies checksum, never overwrites, rejects unsafe archives", { skip: !hasBash }, () => {
    const dir = project();
    assert.equal(run(dir, "update.sh").status, 0);
    const archive = path.join("backups", archives(dir)[0]);
    const target = path.join(dir, "restored");
    const ok = run(dir, "restore.sh", [archive, target]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(fs.readFileSync(path.join(target, "site/config.json"), "utf8"), '{"sections":[]}');
    assert.ok(fs.existsSync(path.join(target, ".env")));
    assert.equal(run(dir, "restore.sh", [archive, target]).status, 1, "refuses a non-empty target");
    // tampered archive -> checksum mismatch
    fs.appendFileSync(path.join(dir, archive), "tamper");
    const bad = run(dir, "restore.sh", [archive, path.join(dir, "restored2")]);
    assert.equal(bad.status, 1); assert.match(bad.stderr, /Checksum mismatch/); assert.equal(fs.existsSync(path.join(dir, "restored2/site")), false);
    // path traversal / unexpected entries are refused even without a checksum file
    fs.mkdirSync(path.join(dir, "evil")); fs.writeFileSync(path.join(dir, "evil", "x"), "x");
    spawnSync("tar", ["-czf", path.join(dir, "evil.tar.gz"), "-C", dir, "--transform", "s,^evil/x,../escape,", "evil/x"]);
    const evil = run(dir, "restore.sh", [path.join(dir, "evil.tar.gz"), path.join(dir, "restored3")]);
    assert.equal(evil.status, 1); assert.equal(fs.existsSync(path.join(dir, "escape")), false);
    // live installation untouched
    assert.equal(fs.readFileSync(path.join(dir, "site/config.json"), "utf8"), '{"sections":[]}');
});
