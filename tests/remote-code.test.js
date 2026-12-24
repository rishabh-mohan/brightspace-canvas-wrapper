// Chrome Web Store (Manifest V3): the package must not name remotely hosted code. Reviewers scan
// every file for CDN URLs, even defaults the extension never uses, so the vendored Tesseract.js
// files have their jsDelivr defaults replaced with the local files (see CHANGELOG 1.7.1).
// Usage: node tests/remote-code.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ext = process.argv[2] || path.join(__dirname, '..', 'extension');

const REMOTE = /https?:\/\/(cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|ajax\.googleapis\.com|esm\.sh|cdn\.skypack\.dev)/i;
const bad = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(m?js|html|json)$/i.test(e.name)) {
      const m = fs.readFileSync(p, 'utf8').match(REMOTE);
      if (m) bad.push(`${path.relative(ext, p)}: ${m[0]}`);
    }
  }
})(ext);
assert.deepStrictEqual(bad, [], 'remotely hosted code URLs in the package');

// The vendored defaults now point at the bundled files.
const t = fs.readFileSync(path.join(ext, 'vendor/tesseract/tesseract.min.js'), 'utf8');
const w = fs.readFileSync(path.join(ext, 'vendor/tesseract/worker.min.js'), 'utf8');
assert(t.includes('workerPath:"worker.min.js"'));
assert(w.includes('"tesseract-core-simd-lstm.wasm.js"'));
for (const f of ['tesseract.min.js', 'worker.min.js']) new Function(fs.readFileSync(path.join(ext, 'vendor/tesseract', f), 'utf8'));
console.log('remote-code: ok');
