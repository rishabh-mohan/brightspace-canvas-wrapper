// Page-speed benchmark: loads the packaged Chrome build in a real Chromium against the fake
// Brightspace over HTTPS + HTTP/2 (https://x.brightspace.com, so the shipped manifest matches),
// with network delay and realistic answer sizes, and times what a student sees.
//   node tools/bench-page.js [ext=<extension folder>] [api=120] [page=500] [runs=5] [heavy=600]
//                            [cpu=1] [chrome=<chrome.exe>] [only=<name>,<name>] [json=<file>] [trace=1]
// api, page: ms for each API answer / each Brightspace HTML page. heavy: main-thread ms of the
// stand-in for Brightspace's own scripts on the page underneath (0 = none). cpu: slow the main
// thread down this many times (4 is about a low-end laptop).
// Needs a Chromium that still takes --load-extension (Playwright's, or Edge) and openssl on PATH.
//
// Times are ms from navigation start (loads) or from the click (moves inside the wrapper):
//   frame    the wrapper's own frame is on screen (navigation rail, grey placeholders)
//   content  the page's real content has replaced the placeholders
//   settled  nothing on the page is still a placeholder
//   drawn    that finished page has been laid out and painted
const fs = require('fs');
const os = require('os');
const path = require('path');
const http2 = require('http2');
const { spawn, execFileSync } = require('child_process');
const { handle, quizSummary } = require('./fake-brightspace');
const { build } = require('./chrome');

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`${k}=`)) || `${k}=${d}`).slice(k.length + 1);
const API_MS = Number(arg('api', 120));
const PAGE_MS = Number(arg('page', 500));
const RUNS = Number(arg('runs', 5));
const HEAVY = Number(arg('heavy', 600));
const CPU = Number(arg('cpu', 1));
const ONLY = arg('only', '').split(',').filter(Boolean);
const EXT = arg('ext', '');
const JSON_OUT = arg('json', '');
const TRACE = arg('trace', '') === '1';
const KNEE = 16; // past this many requests at once each answer slows in proportion (as measured on the real site)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bsx-bench-'));

function findChrome() {
  const given = arg('chrome', '');
  if (given) return given;
  const pw = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.cache'), 'ms-playwright');
  const dirs = fs.existsSync(pw) ? fs.readdirSync(pw).filter((d) => /^chromium-\d+$/.test(d)).sort() : [];
  for (const d of dirs.reverse()) {
    for (const f of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux/chrome']) if (fs.existsSync(path.join(pw, d, f))) return path.join(pw, d, f);
  }
  const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if (fs.existsSync(edge)) return edge;
  throw new Error('No Chromium found; pass chrome=<path>');
}

// ---- answers of a realistic size --------------------------------------------
const words = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua '.repeat(40);
const html = (n) => `<p>${words.slice(0, n)}</p>`;
const rich = (n) => ({ Text: words.slice(0, n), Html: html(n) });
const grown = new Map();
function grow(p, body) {
  if (grown.has(p)) return grown.get(p);
  const ou = Number((p.match(/\/le\/[\d.]+\/(\d+)\//) || [])[1]);
  let out = body;
  if (ou && ou < 200) {
    const v = JSON.parse(body);
    const pad = (list, n, make) => { for (let i = 0; list.length < n; i++) list.push(make(i)); };
    if (/\/classlist\/$/.test(p)) pad(v, 250, (i) => ({ Identifier: String(5000 + i), DisplayName: `Student ${i}`, FirstName: 'Student', LastName: String(i), Username: null, OrgDefinedId: null, Email: null, ClasslistRoleDisplayName: 'Student', ProfileIdentifier: `p${i}` }));
    else if (/\/news\/$/.test(p)) pad(v, 25, (i) => ({ ...v[0], Id: 90000 + i, Title: `Week ${i} notes`, Body: rich(2500), Attachments: [], IsPinned: false, StartDate: new Date(Date.now() - (i + 20) * 864e5).toISOString() }));
    else if (/\/posts\/$/.test(p) && v[0]) pad(v, 80, (i) => ({ ...v[0], PostId: 800000 + i, ParentPostId: i % 3 ? 800000 + i - (i % 3) : null, Message: rich(500) }));
    else if (/\/content\/toc$/.test(p)) pad(v.Modules, 16, (i) => ({ ...v.Modules[0], ModuleId: 700000 + ou * 100 + i, Title: `Unit ${i}`, Description: rich(800), Modules: [], Topics: Array.from({ length: 10 }, (_, k) => ({ ...(v.Modules[0].Topics || [])[0], TopicId: 7000000 + ou * 10000 + i * 100 + k, Identifier: String(7000000 + ou * 10000 + i * 100 + k), Title: `Reading ${i}.${k}`, Unread: k % 2 === 0, TypeIdentifier: 'File', Url: `/content/r${i}-${k}.pdf`, IsHidden: false, IsLocked: false })) }));
    out = JSON.stringify(v);
  }
  grown.set(p, out);
  return out;
}

// ---- server -------------------------------------------------------------------
const log = []; // { p, start, end } of every request the page or extension fetched
function serve() {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=x.brightspace.com', '-keyout', 'k.pem', '-out', 'c.pem'], { cwd: tmp, stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' } });
  let inFlight = 0;
  const SCRIPTS = 20;
  const page = () => `<!doctype html><html><head><meta charset="utf-8"><title>Homepage - Purdue</title></head><body><nav><a href="/d2l/le/lti/101/simplesyllabus">Simple Syllabus</a><a href="/d2l/lp/notifications/x">Notifications</a></nav><div id="w"></div>
${HEAVY ? Array.from({ length: SCRIPTS }, (_, i) => `<script defer src="/d2l/static/s${i}.js"></script>`).join('\n') : ''}</body></html>`;
  const script = `{window.__ran=(window.__ran||0)+1;const t=performance.now();const w=document.getElementById('w');while(performance.now()-t<${HEAVY / SCRIPTS}){const d=document.createElement('div');d.textContent='widget';w&&w.append(d);if(w&&w.childNodes.length>800)w.replaceChildren();}}`;
  const server = http2.createSecureServer({ key: fs.readFileSync(path.join(tmp, 'k.pem')), cert: fs.readFileSync(path.join(tmp, 'c.pem')), allowHTTP1: false });
  server.on('stream', (stream, headers) => {
    stream.on('error', () => {});
    const u = new URL(headers[':path'], 'https://x.brightspace.com');
    const api = u.pathname.startsWith('/d2l/api/');
    const fetched = headers['sec-fetch-dest'] === 'empty';
    const rec = { p: u.pathname + u.search, start: Date.now(), end: 0, fetched };
    log.push(rec);
    inFlight++;
    const base = u.pathname.startsWith('/d2l/static/') ? 30 : api ? API_MS : PAGE_MS;
    setTimeout(() => {
      inFlight--;
      rec.end = Date.now();
      if (stream.destroyed) return;
      let r;
      if (u.pathname.startsWith('/d2l/static/')) r = { status: 200, type: 'text/javascript', body: script };
      else if (api) {
        r = handle(u.pathname, u.searchParams) || { status: 404, type: 'text/html', body: '' };
        if (r.status === 200 && /json/.test(r.type)) r = { ...r, body: grow(u.pathname, r.body) };
      } else if (/quiz_summary/.test(u.pathname)) r = { status: 200, type: 'text/html', body: quizSummary(u.searchParams) || '' };
      else r = { status: 200, type: 'text/html; charset=utf-8', body: page() };
      stream.respond({ ':status': r.status, 'content-type': r.type, 'cache-control': u.pathname.startsWith('/d2l/static/') ? 'max-age=3600' : 'no-store' });
      stream.end(r.body);
    }, base * Math.max(1, inFlight / KNEE));
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res(server)));
}

// ---- browser (DevTools protocol) ------------------------------------------------
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.waiting = new Map();
    this.handlers = [];
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id) {
        const w = this.waiting.get(d.id);
        this.waiting.delete(d.id);
        if (d.error) w[1](new Error(`${w[2]}: ${d.error.message}`));
        else w[0](d.result);
      } else for (const h of this.handlers) h(d);
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.waiting.set(id, [res, rej, method]);
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
}
async function launch(ext, port) {
  const profile = fs.mkdtempSync(path.join(tmp, 'p-'));
  const child = spawn(findChrome(), [`--user-data-dir=${profile}`, '--headless=new', '--remote-debugging-port=0', `--load-extension=${ext}`, `--disable-extensions-except=${ext}`, '--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors', `--host-resolver-rules=MAP x.brightspace.com:443 127.0.0.1:${port}`, '--window-size=1280,900', '--disable-background-networking', '--disable-component-update', 'about:blank'], { stdio: 'ignore' });
  const file = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 200 && !(fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('\n')); i++) await sleep(50);
  const [p, wsPath] = fs.readFileSync(file, 'utf8').split('\n');
  const ws = new WebSocket(`ws://127.0.0.1:${p}${wsPath}`);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const cdp = new Cdp(ws);
  await sleep(700); // the extension's service worker registers
  return { cdp, close: async () => { await cdp.send('Browser.close').catch(() => {}); await new Promise((r) => { child.on('exit', r); setTimeout(r, 4000); }); } };
}

// Runs in the page: notes when the wrapper's frame, content and last placeholder change, at
// each animation frame (so a time is when the state could first be painted).
const PROBE = `(() => {
  const b = (window.__b = { t0: 0, frame: 0, content: 0, settled: 0, drawn: 0, path: '', longest: 0, blocked: 0 });
  const main = () => document.getElementById('bsx-root')?.shadowRoot?.querySelector('.main');
  window.__reset = () => { b.t0 = performance.now(); b.frame = b.content = b.settled = 0; b.old = main()?.firstElementChild; b.blocked = 0; b.longest = 0; };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { b.blocked += e.duration - 50; b.longest = Math.max(b.longest, e.duration); } }).observe({ type: 'longtask', buffered: true }); } catch {}
  // A message sent while a frame is prepared is handled once that frame has been laid out and painted.
  const shown = new MessageChannel();
  shown.port2.onmessage = () => { b.drawn = performance.now() - b.t0; };
  const tick = () => {
    const m = main();
    if (m && (!b.old || b.old !== m.firstElementChild)) {
      const now = performance.now() - b.t0;
      if (!b.frame) b.frame = now;
      const c = m.querySelector('.content');
      if (c && !c.classList.contains('skel') && (c.textContent.trim() || c.querySelector('iframe'))) {
        if (!b.content) b.content = now;
        if (!m.querySelector('[aria-busy]')) { if (!b.settled) { b.settled = now; b.drawn = 0; shown.port1.postMessage(0); } } else b.settled = 0;
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})()`;

async function openPage(cdp) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => cdp.send(m, p, sessionId);
  await s('Page.enable');
  await s('Performance.enable');
  if (CPU > 1) await s('Emulation.setCPUThrottlingRate', { rate: CPU });
  await s('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });
  const evaluate = async (expression) => {
    const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const metrics = async () => Object.fromEntries((await s('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  // Resolves with the probe once the page has settled and stayed so for `still` ms.
  const settled = async (still = 400, timeout = 30000) => {
    const end = Date.now() + timeout;
    let seen = '';
    let since = Date.now();
    for (;;) {
      const b = await evaluate('window.__b ? { ...__b, old: null, now: performance.now() - __b.t0 } : null').catch(() => null);
      const key = b && b.settled ? `${b.settled}` : '';
      if (key !== seen) { seen = key; since = Date.now(); }
      if (key && Date.now() - since >= still) return b;
      if (Date.now() > end) throw new Error(`Not settled: ${JSON.stringify(b)}`);
      await sleep(25);
    }
  };
  return { s, evaluate, metrics, settled, sessionId, goto: (url) => s('Page.navigate', { url }), close: () => cdp.send('Target.closeTarget', { targetId }) };
}

const quiet = async (ms = 1500) => { // no requests running or started for `ms`
  for (;;) {
    const last = log.reduce((m, r) => Math.max(m, r.start, r.end || Date.now()), 0);
    if (Date.now() - last >= ms) return;
    await sleep(50);
  }
};
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const ROOT = 'https://x.brightspace.com';
const LOADS = { dashboard: '/d2l/home', course: '/d2l/home/101', grades: '/d2l/lms/grades/my_grades/main.d2l?ou=102', modules: '/d2l/le/content/101/Home', 'framed page': '/d2l/le/lti/101/simplesyllabus' };
const MOVES = { dashboard: '#/', course: '#/courses/103', modules: '#/courses/101/modules', assignments: '#/courses/101/assignments', assignment: '#/courses/101/assignments/10101', quizzes: '#/courses/102/quizzes', quiz: '#/courses/101/quizzes/10152', discussions: '#/courses/101/discussions', announcements: '#/courses/103/announcements', files: '#/courses/101/files', grades: '#/courses/102/grades', discussion: '#/courses/101/discussions/10181', people: '#/courses/104/people', syllabus: '#/courses/105/syllabus', allgrades: '#/grades', groups: '#/groups', calendar: '#/calendar' };

async function main() {
  const server = await serve();
  const port = server.address().port;
  const ext = EXT ? path.resolve(EXT) : build(path.join(tmp, 'ext'));
  const rows = {};
  const note = (name, b, extra = {}) => { (rows[name] ||= []).push({ frame: b.frame, content: b.content, settled: b.settled, drawn: b.drawn, blocked: b.blocked, longest: b.longest, ...extra }); };
  const want = (n) => !ONLY.length || ONLY.some((o) => n.startsWith(o));
  for (let run = 0; run < RUNS; run++) {
    const br = await launch(ext, port);
    try {
      // First visit ever: nothing saved.
      let page = await openPage(br.cdp);
      let from = log.length;
      await page.goto(ROOT + LOADS.dashboard);
      const t0 = Date.now();
      let b = await page.settled();
      note('first visit: dashboard', b, { requests: log.slice(from).filter((r) => r.fetched).length });
      if (TRACE && !run) for (const r of log.slice(from)) console.log(`${r.start - t0}-${r.end - t0} ${r.p}`);
      await quiet();
      const all = log.slice(from).filter((r) => r.fetched);
      (rows['first visit: every course preloaded'] ||= []).push({ settled: Math.max(...all.map((r) => r.end)) - all[0].start, requests: all.length });
      // Moves inside the wrapper, once everything is preloaded.
      for (const [name, hash] of Object.entries(MOVES)) {
        if (name === 'dashboard' || !want(`move`)) continue;
        await page.evaluate(`__reset(); location.hash = ${JSON.stringify(hash)}`);
        note(`move: ${name}`, await page.settled(300));
      }
      if (want('move')) {
        await page.evaluate(`__reset(); location.hash = '#/'`);
        note('move: dashboard', await page.settled(300));
      }
      await quiet();
      await sleep(1500);
      await page.close();
      // Later visits: a new tab, answers saved from before.
      for (const [name, url] of Object.entries(LOADS)) {
        if (!want('return')) continue;
        page = await openPage(br.cdp);
        from = log.length;
        await page.goto(ROOT + url);
        b = await page.settled();
        await quiet(1000);
        const m = await page.metrics();
        const end = await page.evaluate('({ ...__b, old: null })');
        note(`return visit: ${name}`, b, { requests: log.slice(from).filter((r) => r.fetched).length, script: m.ScriptDuration * 1000, task: m.TaskDuration * 1000, blocked: end.blocked, longest: end.longest, heap: m.JSHeapUsedSize / 1e6 });
        await page.close();
      }
    } finally {
      await br.close();
    }
    // First visit ever, straight to a course.
    if (want('first')) {
      const cold = await launch(ext, port);
      try {
        const page = await openPage(cold.cdp);
        await page.goto(ROOT + LOADS.course);
        note('first visit: course', await page.settled());
      } finally {
        await cold.close();
      }
    }
  }
  server.close();
  const out = {};
  for (const [name, list] of Object.entries(rows)) {
    out[name] = {};
    for (const k of new Set(list.flatMap(Object.keys))) out[name][k] = Math.round(median(list.map((x) => x[k]).filter((x) => x != null)));
  }
  console.log(`api ${API_MS} ms, page ${PAGE_MS} ms, Brightspace's own scripts ${HEAVY} ms, processor slowed ${CPU}x, median of ${RUNS}`);
  console.table(out);
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify({ api: API_MS, page: PAGE_MS, heavy: HEAVY, runs: RUNS, rows: out, raw: rows }, null, 1));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(0);
}
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { serve, launch, openPage, quiet, sleep, log, tmp, ROOT, LOADS, MOVES };
