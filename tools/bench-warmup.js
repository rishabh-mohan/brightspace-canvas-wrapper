// Preloading benchmark: runs client.js, data.js and warmup.js against the fake Brightspace
// with network delay, and reports how long until every current course is preloaded.
//   node tools/bench-warmup.js [apiMs=200] [pageMs=500] [maxInFlight=0 (none)] [unlimited]
// unlimited: lift the client's own limit on requests at once, to find the dependency floor.
// cap=N: the client's limit on HTTP/2. knee=N: past N requests at once each answer slows in
// proportion (real Brightspace, measured: 8-16 parallel answers ~ one round trip; 32 ~ twice).
// apiMs: each API answer's delay; pageMs: each HTML page's (quiz summary, home, grades).
// maxInFlight: a cap the "server" puts on requests at once (0 = none), to model throttling.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { handle, quizSummary } = require('./fake-brightspace');

const API_MS = Number(process.argv[2] ?? 200);
const PAGE_MS = Number(process.argv[3] ?? 500);
const SERVER_CAP = Number(process.argv[4] ?? 0);
const UNLIMITED = process.argv.includes('unlimited');
const KNEE = Number((process.argv.find((a) => a.startsWith('knee=')) || '').slice(5)) || 0;
const CAP = Number((process.argv.find((a) => a.startsWith('cap=')) || '').slice(4)) || 0; // cap=N: the client's own most at once
const ext = path.join(__dirname, '..', 'extension');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  const log = [];
  let inFlight = 0;
  let peak = 0;
  let waitingAtServer = 0;
  const t0 = Date.now();
  let written = {};
  const serve = async (p) => {
    const u = new URL(p, 'https://x.brightspace.com');
    while (SERVER_CAP && inFlight >= SERVER_CAP) {
      waitingAtServer++;
      await sleep(5);
    }
    inFlight++;
    peak = Math.max(peak, inFlight);
    const isPage = !u.pathname.startsWith('/d2l/api/');
    const start = Date.now() - t0;
    await sleep((isPage ? PAGE_MS : API_MS) * (KNEE ? Math.max(1, inFlight / KNEE) : 1));
    inFlight--;
    log.push({ p: u.pathname + u.search, start, end: Date.now() - t0, page: isPage, status: isPage ? 200 : (handle(u.pathname, u.searchParams) || { status: 404 }).status });
    if (isPage) {
      const body = /quiz_summary/.test(u.pathname) ? quizSummary(u.searchParams) : '<html><body></body></html>';
      return { ok: true, status: 200, url: p, headers: { get: () => 'text/html' }, text: async () => body };
    }
    const a = handle(u.pathname, u.searchParams);
    if (!a) return { ok: false, status: 404, url: p, headers: { get: () => 'text/html' }, json: async () => ({}), text: async () => '' };
    return { ok: a.status < 300, status: a.status, url: p, headers: { get: () => a.type }, json: async () => JSON.parse(a.body), text: async () => a.body };
  };
  const ctx = {
    console, URL, URLSearchParams, Date, Math, JSON, Promise, Map, Set, WeakMap, encodeURIComponent, setTimeout, clearTimeout, Blob,
    DOMParser: undefined,
    requestIdleCallback: (cb) => setTimeout(cb, 1), // an idle browser answers at once
    localStorage: { getItem: (k) => (k === 'XSRF.Token' ? 'x' : null) },
    location: { origin: 'https://x.brightspace.com', host: 'x.brightspace.com' },
    sessionStorage: { getItem: () => null, setItem() {} },
    navigator: {},
    // The page came over HTTP/2, as the site's do: the client reads that from its own page load.
    performance: { getEntriesByType: (k) => (k === 'navigation' ? [{ name: 'https://x.brightspace.com/d2l/home', nextHopProtocol: 'h2' }] : []) },
    fetch: (p) => serve(p),
    chrome: { storage: { local: {
      get: async (k) => Object.fromEntries([].concat(k ?? Object.keys(written)).filter((x) => x in written).map((x) => [x, written[x]])),
      set: async (o) => (written = { ...written, ...o }),
      remove: async () => {},
    } } },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['client.js', 'data.js']) {
    let src = fs.readFileSync(path.join(ext, 'src', f), 'utf8');
    if (UNLIMITED && f === 'client.js') src = src.replace(/const (START_LIMIT|H1_LIMIT|H2_LIMIT) = \d+;/g, 'const $1 = 100000;');
    if (CAP && f === 'client.js') src = src.replace(/const H2_LIMIT = \d+;/, `const H2_LIMIT = ${CAP};`);
    vm.runInContext(src, ctx, { filename: f });
  }
  ctx.BSX.ui = { settings: { preload: true }, focusCourses: (list) => ctx.BSX.data.pickCourses(list, { hidden: [] }) };
  vm.runInContext(fs.readFileSync(path.join(ext, 'src', 'warmup.js'), 'utf8'), ctx, { filename: 'warmup.js' });
  const courses = ctx.BSX.ui.focusCourses(await ctx.BSX.data.courses());
  const before = log.length;
  const w0 = Date.now() - t0;
  ctx.BSX.warmup.start({ force: true });
  while (!written[ctx.BSX.warmup.KEY]) await sleep(5);
  const w1 = Date.now() - t0;
  const reqs = log.slice(before);
  // Critical path: the longest chain of requests where each one started after the previous ended.
  const sorted = [...reqs].sort((a, b) => a.start - b.start);
  const depth = sorted.map(() => 1);
  const prev = sorted.map(() => -1);
  for (let i = 0; i < sorted.length; i++) for (let j = 0; j < i; j++) if (sorted[j].end <= sorted[i].start && depth[j] + 1 > depth[i]) { depth[i] = depth[j] + 1; prev[i] = j; }
  // The request that finished last, and the chain of requests that ended just before each began.
  let k = sorted.reduce((b, r, i) => (r.end > sorted[b].end ? i : b), 0);
  const lastChain = [];
  while (k >= 0) {
    lastChain.unshift(`${sorted[k].start}-${sorted[k].end} ${sorted[k].p}`);
    k = prev[k];
  }
  const byKind = {};
  for (const r of reqs) {
    const k = r.p.replace(/\d+/g, '#').replace(/\?.*$/, '');
    byKind[k] = (byKind[k] || 0) + 1;
  }
  const busyMs = reqs.reduce((s, r) => s + (r.end - r.start), 0);
  const counts = {};
  for (const r of reqs) counts[r.p] = (counts[r.p] || 0) + 1;
  const dupes = Object.entries(counts).filter(([, n]) => n > 1);
  const failed = reqs.filter((r) => r.status >= 400).map((r) => `${r.status} ${r.p}`);
  return { lastChain, dupes, failed, courses: courses.length, ms: w1 - w0, requests: reqs.length, pages: reqs.filter((r) => r.page).length, peak, chain: Math.max(0, ...depth), busyMs, byKind, waitingAtServer };
}

run().then((r) => {
  const lower = Math.max(r.chain * API_MS, 0);
  console.log(JSON.stringify({ ...r, byKind: Object.entries(r.byKind).sort((a, b) => b[1] - a[1]).slice(0, 12) }, null, 1));
  console.log(`preload: ${r.ms} ms for ${r.courses} courses, ${r.requests} requests (${r.pages} HTML pages), at most ${r.peak} at once; longest dependent chain ${r.chain} requests (>= ${lower} ms at ${API_MS} ms each)`);
  process.exit(0);
});
