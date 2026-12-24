// Preloading test: background requests never delay the page's own, a page request for an
// address being preloaded jumps the queue, Refresh then shows answers saved since, and
// warmup.js fills the saved answers for every current course. Usage: node tests/warmup.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const ext = process.argv[2] || path.join(__dirname, '..', 'extension');
const soon = new Date(Date.now() + 2 * 864e5).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VERSIONS = [{ ProductCode: 'lp', LatestVersion: '1.64' }, { ProductCode: 'le', LatestVersion: '1.100' }];
function routesFor(courses) {
  const r = {
    '/d2l/api/versions/': VERSIONS,
    '/d2l/api/lp/1.64/users/whoami': { Identifier: '42', FirstName: 'A', LastName: 'B' },
    '/d2l/api/lp/1.64/enrollments/myenrollments/': { PagingInfo: { HasMoreItems: false }, Items: courses.map((id) => ({ OrgUnit: { Id: id, Type: { Code: 'Course Offering' }, Name: `C${id}`, Code: `c${id}` }, Access: { IsActive: true, CanAccess: true, EndDate: null, LastAccessed: soon }, PinDate: null })) },
  };
  for (const id of courses) {
    r[`/d2l/api/le/1.100/${id}/dropbox/folders/`] = [{ Id: id * 10, Name: `HW ${id}`, DueDate: soon, IsHidden: false }];
    r[`/d2l/api/le/1.100/${id}/dropbox/folders/${id * 10}/submissions/mysubmissions/`] = [];
    r[`/d2l/api/le/1.100/${id}/quizzes/`] = { Objects: [], Next: null };
    r[`/d2l/api/le/1.100/${id}/news/`] = [{ Id: 1, Title: 'Hello', StartDate: soon, Body: { Text: 'hi', Html: '' }, IsPublished: true }];
  }
  return r;
}

// A context running client.js and data.js (and optionally warmup.js) against `routes`.
// Every fetch waits `delay` ms; `log` records the order fetches start and finish.
function makeContext(routes, { delay = 20, stored = {}, ui = null, clock = { off: 0 }, tooMany = 0 } = {}) {
  const log = [];
  let inFlight = 0;
  // Date.now() can be moved forward (clock.off), to let in-memory copies expire.
  class FakeDate extends Date {
    static now() {
      return Date.now() + clock.off;
    }
  }
  let written = stored;
  const ctx = {
    console, URL, URLSearchParams, Date: FakeDate, Math, JSON, Promise, Map, Set, WeakMap, encodeURIComponent, setTimeout, clearTimeout,
    localStorage: { getItem: () => null },
    location: { origin: 'https://x.brightspace.com', host: 'x.brightspace.com' },
    sessionStorage: { getItem: () => null, setItem() {} },
    navigator: {},
    fetch: async (p) => {
      // tooMany: a server that answers 429 while more than that many requests are open.
      if (tooMany && inFlight >= tooMany) {
        log.push(`429 ${p}`);
        await sleep(2);
        return { ok: false, status: 429, url: p, headers: { get: (h) => (/retry-after/i.test(h) ? '0' : 'application/json') }, json: async () => ({}) };
      }
      inFlight++;
      log.push(`start ${p}`);
      await sleep(delay);
      log.push(`end ${p}`);
      inFlight--;
      if (p.startsWith('/d2l/lms/') || p.startsWith('/d2l/home/')) return { ok: true, status: 200, url: p, text: async () => '<html></html>' };
      if (!(p in routes)) return { ok: false, status: 404, url: p, headers: { get: () => 'application/json' }, json: async () => ({}) };
      return { ok: true, status: 200, url: p, headers: { get: () => 'application/json' }, json: async () => routes[p] };
    },
    chrome: { storage: { local: {
      get: async (k) => ({ [k]: written[k] }),
      set: async (o) => (written = { ...written, ...o }),
      remove: async () => {},
    } } },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['client.js', 'data.js']) vm.runInContext(fs.readFileSync(path.join(ext, 'src', f), 'utf8'), ctx, { filename: f });
  if (ui) {
    ctx.BSX.ui = ui(ctx);
    vm.runInContext(fs.readFileSync(path.join(ext, 'src', 'warmup.js'), 'utf8'), ctx, { filename: 'warmup.js' });
  }
  return { ctx, log, stored: () => written };
}

(async () => {
  // 1. Forty background reads with nothing saved, then the page's own request: it starts at
  //    once, in the slot background reads never take, instead of waiting behind all forty.
  {
    const routes = { '/d2l/api/versions/': VERSIONS };
    for (let i = 0; i < 40; i++) routes[`/d2l/api/le/1.100/bg${i}`] = { i };
    routes['/d2l/api/le/1.100/page'] = { page: true };
    const { ctx, log } = makeContext(routes);
    const { client } = ctx.BSX;
    await client.le('warm').catch(() => {}); // versions known (a 404 here is fine)
    log.length = 0;
    const bg = Array.from({ length: 40 }, (_, i) => client.background.le(`bg${i}`));
    await sleep(70); // the limit has grown past its start by now (a few answers in)
    const fg = client.le('page');
    const asked = log.length;
    await fg;
    const fgStart = log.indexOf('start /d2l/api/le/1.100/page');
    assert.ok(fgStart >= 0, 'page request ran');
    assert.strictEqual(fgStart, asked, 'page request started at once, with background reads still queued');
    const maxBg = Math.max(...log.map((_, n) => log.slice(0, n + 1).reduce((k, l) => k + (l.startsWith('start /d2l/api/le/1.100/bg') ? 1 : l.startsWith('end /d2l/api/le/1.100/bg') ? -1 : 0), 0)));
    assert.ok(maxBg > 5, `the limit grows with good answers (saw ${maxBg} at once)`);
    assert.ok(maxBg <= 15, `background reads never take every slot (at most 15 of 16, saw ${maxBg})`);
    await Promise.all(bg);
  }

  // 2. The page asks for an address still queued as a background read: it is moved to the
  //    front instead of waiting for the reads queued before it.
  {
    const routes = { '/d2l/api/versions/': VERSIONS };
    for (let i = 0; i < 30; i++) routes[`/d2l/api/le/1.100/q${i}`] = { i };
    const { ctx, log } = makeContext(routes);
    const { client } = ctx.BSX;
    await client.le('warm').catch(() => {});
    log.length = 0;
    const bg = Array.from({ length: 30 }, (_, i) => client.background.le(`q${i}`));
    await sleep(5);
    await client.le('q29'); // same address as the last background read
    const at = log.indexOf('start /d2l/api/le/1.100/q29');
    const before = log.slice(0, at).filter((l) => l.startsWith('start /d2l/api/le/1.100/q')).length;
    assert.ok(before <= 8, `promoted read started early (after ${before} others, not 29)`);
    assert.strictEqual(log.filter((l) => l === 'start /d2l/api/le/1.100/q29').length, 1, 'one request for that address, shared');
    await Promise.all(bg);
  }

  // 2b. A server that refuses (429) past 4 requests at once: the limit halves on each refusal,
  //     so refusals stop soon and every read still arrives.
  {
    const routes = { '/d2l/api/versions/': VERSIONS };
    for (let i = 0; i < 40; i++) routes[`/d2l/api/le/1.100/t${i}`] = { i };
    const { ctx, log } = makeContext(routes, { tooMany: 4 });
    const { client } = ctx.BSX;
    await client.le('warm').catch(() => {});
    log.length = 0;
    const got = await Promise.all(Array.from({ length: 40 }, (_, i) => client.background.le(`t${i}`)));
    assert.strictEqual(got.length, 40);
    assert.ok(got.every((g, i) => g.i === i), 'every read arrived');
    const refused = log.filter((l) => l.startsWith('429 ')).length;
    assert.ok(refused > 0 && refused < 20, `the limit backed off (${refused} refusals for 40 reads)`);
    const late = log.slice(Math.floor(log.length / 2)).filter((l) => l.startsWith('429 ')).length;
    assert.ok(late <= 2, `refusals stop once it has backed off (${late} in the second half)`);
  }

  // 3. Saved answers: shown at once on a fresh page; after Refresh (client.clear) the old ones
  //    are not, but an answer saved after Refresh is shown at once again.
  {
    const routes = { '/d2l/api/versions/': VERSIONS, '/d2l/api/le/1.100/thing': { v: 'new' } };
    const stored = { 'bsxCache:x.brightspace.com': { entries: {
      '/d2l/api/versions/': { at: Date.now(), json: JSON.stringify(VERSIONS) },
      '/d2l/api/le/1.100/thing': { at: Date.now() - 1000, json: JSON.stringify({ v: 'old' }) } } } };
    const clock = { off: 0 };
    const { ctx, log } = makeContext(routes, { delay: 60, stored, clock });
    const { client } = ctx.BSX;
    assert.strictEqual((await client.le('thing')).v, 'old', 'saved answer shown at once');
    await sleep(150);
    client.clear(); // Refresh
    await sleep(2);
    log.length = 0;
    const t0 = Date.now();
    assert.strictEqual((await client.le('thing')).v, 'new', 'after Refresh the page waits for Brightspace');
    assert.ok(Date.now() - t0 >= 50, 'and that took a real request');
    // Saved since Refresh: three minutes later (this page's copy expired) it shows at once,
    // where before this change every page after Refresh waited for Brightspace.
    clock.off += 3 * 60 * 1000;
    const t1 = Date.now();
    assert.strictEqual((await client.le('thing')).v, 'new');
    assert.ok(Date.now() - t1 < 40, `answer saved after Refresh shown at once (${Date.now() - t1} ms)`);
  }

  // 4. warmup.js: after the first page, every current course's pages are read in the background
  //    and saved, so they show at once next time; once done it is not repeated within 30 min.
  {
    const courses = [101, 102, 103];
    const routes = routesFor(courses);
    const ui = (ctx) => ({
      settings: { preload: true },
      focusCourses: (list) => list,
    });
    const { ctx, log, stored } = makeContext(routes, { delay: 5, ui });
    const w = ctx.BSX.warmup;
    assert.ok(w, 'warmup built');
    w.start();
    w.start(); // a second page drawn: no second run
    for (let i = 0; i < 200 && !stored()[w.KEY]; i++) await sleep(25);
    assert.ok(stored()[w.KEY], 'preload finished and was marked done');
    await sleep(1200); // saved answers are written a second after the last change
    const entries = stored()['bsxCache:x.brightspace.com'].entries;
    for (const id of courses) {
      assert.ok(entries[`/d2l/api/le/1.100/${id}/dropbox/folders/`], `course ${id}: assignments saved`);
      assert.ok(entries[`/d2l/api/le/1.100/${id}/dropbox/folders/${id * 10}/submissions/mysubmissions/`], `course ${id}: submission state saved`);
      assert.ok(entries[`/d2l/api/le/1.100/${id}/news/`], `course ${id}: announcements saved`);
    }
    const folderReads = log.filter((l) => l === 'start /d2l/api/le/1.100/101/dropbox/folders/').length;
    assert.strictEqual(folderReads, 1, 'each address read once');
    // A new page load within 30 minutes does not preload again.
    const second = makeContext(routes, { delay: 5, ui, stored: stored() });
    second.ctx.BSX.warmup.start();
    await sleep(300);
    assert.ok(!second.log.some((l) => l.includes('/dropbox/folders/')), 'no second preload within 30 minutes');
    // Switched off: nothing is read.
    const off = makeContext(routes, { delay: 5, ui: () => ({ settings: { preload: false }, focusCourses: (l) => l }) });
    off.ctx.BSX.warmup.start({ force: true });
    await sleep(300);
    assert.ok(!off.log.some((l) => l.includes('/dropbox/')), 'off means no preloading');
  }

  console.log('warmup tests ok');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
