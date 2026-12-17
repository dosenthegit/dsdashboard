"use strict";
// Guard against XSS regressions: every ${...} interpolated into an innerHTML template literal must be
// escaped (escapeHtml(...)), numeric/constant, or explicitly allow-listed below.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "../site/app.js"), "utf8");

test("innerHTML template literals only interpolate escaped values", () => {
    const problems = [];
    const pattern = /\.innerHTML\s*=\s*`([\s\S]*?)`/g;
    let match;
    while ((match = pattern.exec(source))) {
        const line = source.slice(0, match.index).split("\n").length;
        for (const expr of match[1].matchAll(/\$\{([^}]*)\}/g)) {
            const code = expr[1].trim();
            const safe = /^escape(Html|Attr)\(/.test(code)                       // escaping helpers
                || /^iconSelectOptions\(/.test(code)                             // builds <option>s with escapeAttr/escapeHtml
                || /^\d+$/.test(code) || /^Number\(/.test(code)
                || /^section\.widthPercent \?\? 100$/.test(code)                 // numeric, normalized by normalizeSectionWidth
                || /^[\w.]+ \? "[^"$`]*" : "[^"$`]*"$/.test(code);                // choice between two constant strings
            if (!safe) problems.push(`app.js:${line}  \${${code}}`);
        }
    }
    assert.deepEqual(problems, [], `Unescaped interpolation into innerHTML:\n${problems.join("\n")}`);
});
