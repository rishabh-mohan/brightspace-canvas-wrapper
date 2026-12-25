// How close the wrapper is to the fastest any extension could be. Each page is opened with the
// wrapper and its finished HTML is copied; then a "null" extension with no logic at all is made for
// it, which takes over the page the same way and writes that HTML, the same styles and the same two
// typefaces from constants. What the null extension takes is the browser's own work (starting a
// content script, styles, layout, paint), and no wrapper that looks like this one can be faster.
//   bare      the HTML is a constant in the script (impossible in practice: it is the student's data)
//   one read  the same, but the HTML comes from extension storage in a single read
//   node tools/bench-floor.js [ext=<extension folder>] [runs=9] [cpu=1] [moves=0] [only=dashboard,course] [json=<file>]
// Times are ms from the first byte of Brightspace's answer until the finished page is on screen,
// medians, with the wrapper and both null extensions measured in turn. See bench-page.js.
const fs = require('fs');
const path = require('path');
const B = require('./bench-page');
const { build } = require('./chrome');

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`${k}=`)) || `${k}=${d}`).slice(k.length + 1);
const RUNS = Number(arg('runs', 9));
const ONLY = arg('only', '').split(',').filter(Boolean); // page loads to measure, by name
const LOADS = Object.fromEntries(Object.entries(B.LOADS).filter(([n]) => !ONLY.length || ONLY.includes(n)));
const median = (l) => [...l].sort((a, b) => a - b)[l.length >> 1];

function nullExtension(dir, pages, stored) {
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(__dirname, '..', 'extension', 'src');
  fs.copyFileSync(path.join(src, 'styles.js'), path.join(dir, 'styles.js'));
  fs.copyFileSync(path.join(src, 'fonts.js'), path.join(dir, 'fonts.js'));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'null', version: '1', permissions: ['storage', 'unlimitedStorage'], host_permissions: ['https://*.brightspace.com/*'], background: { service_worker: 'bg.js' }, content_scripts: [{ matches: ['https://*.brightspace.com/d2l/*'], exclude_matches: ['https://*.brightspace.com/d2l/api/*'], js: ['fonts.js', 'styles.js', 'page.js'], run_at: 'document_start' }] }));
  fs.writeFileSync(path.join(dir, 'pages.json'), JSON.stringify(pages));
  fs.writeFileSync(path.join(dir, 'bg.js'), "fetch('pages.json').then((r) => r.json()).then((p) => chrome.storage.local.set(p));");
  fs.writeFileSync(path.join(dir, 'page.js'), `if (window.top === window) {
  const at = location.pathname + location.search;
  ${stored ? 'const html = chrome.storage.local.get(at).then((v) => v[at]);' : `const html = ${JSON.stringify(pages)}[at];`}
  document.open(); document.write('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>'); document.close(); window.stop();
  for (const w of ['400', '700']) document.fonts.add(new FontFace('BSX Lato', Uint8Array.fromBase64(BSX.lato[w + '-normal']), { weight: w }));
  const host = document.createElement('div'); host.id = 'bsx-root';
  const root = host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet(); sheet.replaceSync(BSX.styles); root.adoptedStyleSheets = [sheet];
  document.documentElement.append(host);
  ${stored ? 'html.then((t) => { root.innerHTML = t; });' : 'root.innerHTML = html;'}
}`);
  return dir;
}

async function visit(br, url) {
  const p = await B.openPage(br.cdp);
  await p.goto(B.ROOT + url);
  await p.settled();
  return { page: p, done: await p.evaluate("__b.drawn - performance.getEntriesByType('navigation')[0].responseStart") };
}

(async () => {
  const server = await B.serve();
  const port = server.address().port;
  const ext = arg('ext', '') ? path.resolve(arg('ext', '')) : build(path.join(B.tmp, 'ext'));
  const real = await B.launch(ext, port);
  // Preload everything, then open each page twice so that the third time is an ordinary return visit.
  const first = await visit(real, B.LOADS.dashboard);
  await B.quiet(2500);
  await first.page.close();
  const pages = {};
  const moves = {};
  for (const url of Object.values({ ...LOADS, dashboard: B.LOADS.dashboard })) {
    const v = await visit(real, url);
    await B.sleep(3600);
    pages[url] = await v.page.evaluate("document.getElementById('bsx-root').shadowRoot.innerHTML");
    await v.page.close();
  }
  const bare = await B.launch(nullExtension(path.join(B.tmp, 'null-a'), pages, false), port);
  const read = await B.launch(nullExtension(path.join(B.tmp, 'null-b'), pages, true), port);
  await B.sleep(1500); // for the second one's pages to be saved
  const out = {};
  const raw = {};
  for (let i = -1; i < RUNS; i++) {
    for (const [name, url] of Object.entries(LOADS)) {
      for (const [who, br] of [['wrapper', real], ['one read', read], ['bare', bare]]) {
        const v = await visit(br, url);
        await B.quiet(600);
        await v.page.close();
        if (i >= 0) (((raw[name] ||= {})[who] ||= []).push(v.done));
      }
    }
  }
  for (const [name, r] of Object.entries(raw)) {
    const m = Object.fromEntries(Object.entries(r).map(([k, l]) => [k, median(l)]));
    out[`load: ${name}`] = { wrapper: +m.wrapper.toFixed(1), 'one read': +m['one read'].toFixed(1), bare: +m.bare.toFixed(1), 'left to gain': +(m.wrapper - m['one read']).toFixed(1) };
  }
  // Moves inside the wrapper: from the click to the frame with the finished page, against writing
  // the same page as constant HTML in place of the old one.
  if (arg('moves', '1') !== '0') {
  const p = (await visit(real, B.LOADS.dashboard)).page;
  await B.quiet(2500);
  const move = async (js) => {
    await p.evaluate(`__reset(); ${js}`);
    const b = await p.settled(250);
    return b.drawn;
  };
  const list = Object.entries(B.MOVES).filter(([n]) => n !== 'dashboard');
  for (let i = -1; i < RUNS; i++) {
    for (const [name, hash] of list) {
      const t = await move(`location.hash = ${JSON.stringify(hash)}`);
      if (i < 0) moves[name] = await p.evaluate("document.getElementById('bsx-root').shadowRoot.innerHTML");
      else ((raw[`move: ${name}`] ||= { wrapper: [], bare: [] }).wrapper.push(t));
    }
    await move("location.hash = '#/'");
  }
  await p.close();
  const q = (await visit(bare, B.LOADS.dashboard)).page;
  for (let i = -1; i < RUNS; i++) {
    for (const [name] of list) {
      await q.evaluate(`__reset(); document.getElementById('bsx-root').shadowRoot.innerHTML = ${JSON.stringify(moves[name])}; 0`);
      const b = await q.settled(250);
      if (i >= 0) raw[`move: ${name}`].bare.push(b.drawn);
    }
  }
  for (const [name] of list) {
    const r = raw[`move: ${name}`];
    out[`move: ${name}`] = { wrapper: +median(r.wrapper).toFixed(1), bare: +median(r.bare).toFixed(1), 'left to gain': +(median(r.wrapper) - median(r.bare)).toFixed(1) };
  }
  }
  console.log(`processor slowed ${arg('cpu', 1)}x, median of ${RUNS}, ms from first byte (loads) or click (moves)`);
  console.table(out);
  if (arg('json', '')) fs.writeFileSync(arg('json', ''), JSON.stringify({ out, raw }, null, 1));
  for (const b of [real, bare, read]) await b.close();
  server.close();
  fs.rmSync(B.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
