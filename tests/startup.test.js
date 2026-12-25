// The start of a page: what boot.js decides for each kind of Brightspace page and asks storage
// for, and the rules client.js keeps saved answers by. Usage: node tests/startup.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { fakeStorage } = require('./fake-storage');
const ext = process.argv[2] || path.join(__dirname, '..', 'extension');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = 'x.brightspace.com';
const plain = (v) => JSON.parse(JSON.stringify(v));

const box = (start = {}) => {
  const m = new Map(Object.entries(start));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};
// Runs boot.js on an address; `done` lists what it did to the page, in order.
function boot(address, { firefox = false, frame = false, type = 'text/html', off = false, first = null, noReplace = false, stored = {} } = {}) {
  const u = new URL(address, `https://${H}`);
  const done = [];
  const kept = fakeStorage(stored);
  const location = { pathname: u.pathname, search: u.search, hash: u.hash, host: u.host, replace: (to) => done.push(`load ${to}`) };
  const el = () => ({ append() {} });
  const ctx = {
    URLSearchParams, Promise, encodeURIComponent, console, location, setTimeout,
    localStorage: box(first ? { 'bsx.first': JSON.stringify(first) } : {}),
    sessionStorage: box(off ? { 'bsx.off': '1' } : {}),
    history: { replaceState: (a, b, to) => {
      if (noReplace) throw new Error('SecurityError');
      const n = new URL(to, `https://${H}`);
      Object.assign(location, { pathname: n.pathname, search: n.search, hash: n.hash });
      done.push(`address ${to}`);
    } },
    document: { contentType: type, documentElement: el(), head: el(), body: null, querySelector: () => null, createElement: el, open: () => done.push('open'), write: () => done.push('write'), close: () => done.push('close') },
    stop: () => done.push('stop'),
    chrome: { storage: { local: kept }, runtime: { getURL: (f) => f } },
  };
  if (firefox) ctx.cloneInto = () => {};
  ctx.window = ctx.globalThis = ctx;
  ctx.top = frame ? {} : ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/boot.js'), 'utf8'), ctx, { filename: 'boot.js' });
  return { b: ctx.BSX.boot, done, kept, location };
}

const VERSIONS = [{ ProductCode: 'lp', LatestVersion: '1.64' }, { ProductCode: 'le', LatestVersion: '1.100' }];
// client.js against `answer(path, options)`, which returns a status or an answer.
function client(answer, kept = fakeStorage(), { local = box(), early = null } = {}) {
  const asked = [];
  const ctx = {
    console, URL, URLSearchParams, Date, Math, JSON, Promise, Map, Set, encodeURIComponent, setTimeout, clearTimeout,
    localStorage: local, sessionStorage: box(), navigator: {}, location: { origin: `https://${H}`, host: H }, chrome: { storage: { local: kept } },
    fetch: async (p, o) => {
      asked.push(p);
      await sleep(2);
      const r = p === '/d2l/api/versions/' ? VERSIONS : answer(p, o);
      const status = typeof r === 'number' ? r : 200;
      return { ok: status < 400, status, url: p, headers: { get: () => 'application/json' }, json: async () => r, text: async () => '' };
    },
  };
  ctx.globalThis = ctx;
  if (early) ctx.BSX = { boot: { early } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/client.js'), 'utf8'), ctx, { filename: 'client.js' });
  return { c: ctx.BSX.client, asked, kept, local };
}

(async () => {
  // ---- boot.js: which pages are covered, and how each browser's page is stopped ----
  const STOPPED = ['open', 'write', 'close', 'stop'];
  let r = boot('/d2l/home');
  assert.deepStrictEqual(r.done, STOPPED, 'in Chrome the order matters: stopping first leaves a page that never draws');
  assert.strictEqual(r.b.stopped, true);
  assert.deepStrictEqual(plain(r.b.entry), { kind: 'home', id: null });
  r = boot('/d2l/home/101', { firefox: true });
  assert.deepStrictEqual(r.done, ['stop'], 'Firefox refuses document.open to extensions');
  assert.strictEqual(r.b.stopped, true);
  r = boot('/d2l/le/lti/101/simplesyllabus?x=1');
  assert.deepStrictEqual(r.done, ['address /d2l/home#/open?u=%2Fd2l%2Fle%2Flti%2F101%2Fsimplesyllabus%3Fx%3D1', ...STOPPED], 'other pages are framed without loading the home page');
  for (const how of [{ type: 'application/pdf' }, { noReplace: true }]) {
    r = boot('/d2l/common/file.d2l', how);
    assert.deepStrictEqual(r.done, ['load /d2l/home#/open?u=%2Fd2l%2Fcommon%2Ffile.d2l']);
    assert.strictEqual(r.b.leaving, true);
    assert.strictEqual(r.b.stopped, false);
  }
  // Left exactly as they are: sign-in, a quiz, a page asked for without the wrapper, a frame.
  for (const [at, how] of [['/d2l/login'], ['/d2l/lp/auth/login/login.d2l'], ['/d2l/lms/quizzing/user/quiz_summary.d2l?qi=1&ou=2'], ['/d2l/lms/quizzing/user/attempt/quiz_start_frame.d2l'], ['/d2l/home#brightspace'], ['/d2l/le/x#brightspace'], ['/d2l/le/x', { off: true }]]) {
    r = boot(at, how);
    assert.deepStrictEqual(r.done, [], at);
    assert.strictEqual(r.b.stopped, false, at);
    assert.strictEqual(r.kept.gets.length, 0, `${at}: nothing read`);
  }
  r = boot('/d2l/home', { off: true });
  assert.strictEqual(r.b.stopped, false);
  assert.strictEqual(r.location.hash, '#brightspace', 'switched off: stays on Brightspace');
  r = boot('/d2l/home', { frame: true });
  assert.strictEqual(r.b, null);
  assert.deepStrictEqual(r.done, []);

  // ---- boot.js: one read, with the answers this address was drawn from ----
  const first = { '*': ['/w'], '/d2l/home': ['/a', '/b'] };
  r = boot('/d2l/home#/', { first, stored: { [`bsxSeen:${H}`]: 5, bsxOther: 6 } });
  assert.strictEqual(r.kept.gets.length, 1);
  assert.ok(['bsx', `bsxUser:${H}`, `bsxSite:${H}`, `bsxA:${H}:/a`, `bsxA:${H}:/b`].every((k) => r.kept.gets[0].includes(k)));
  assert.strictEqual(r.b.early.known, true);
  assert.strictEqual(await r.b.early.value(`bsxSeen:${H}`), 5);
  assert.strictEqual(r.kept.gets.length, 1, 'answered from the first read');
  assert.strictEqual(await r.b.early.value('bsxOther'), 6);
  r = boot('/d2l/home/7', { first });
  assert.strictEqual(r.b.early.known, false);
  assert.ok(r.kept.gets[0].includes(`bsxA:${H}:/w`) && !r.kept.gets[0].includes(`bsxA:${H}:/a`), 'an address not seen yet: what every page starts from');

  // ---- client.js: what is saved, and what a refusal may replace ----
  const T = '/d2l/api/le/1.100/7/tool/';
  let status = null;
  let one = client((p) => (p === T ? status ?? { v: 1 } : 404));
  assert.deepStrictEqual(plain(await one.c.le('7/tool/')), { v: 1 });
  await sleep(1100);
  assert.strictEqual(one.kept.answers()[T].json, '{"v":1}');
  assert.ok(one.local.m.has('bsx.versions'));
  status = 403;
  let two = client((p) => (p === T ? status : 404), one.kept, { local: one.local });
  assert.deepStrictEqual(plain(await two.c.le('7/tool/')), { v: 1 }, 'the saved answer at once');
  assert.ok(!two.asked.includes('/d2l/api/versions/'), 'versions known without asking');
  await sleep(1200);
  assert.ok(!(T in one.kept.answers()), 'a refusal drops a real answer, and does not take its place');
  two = client((p) => (p === T ? 403 : 404), one.kept, { local: one.local });
  await assert.rejects(() => two.c.le('7/tool/'), (e) => e.status === 403);
  await sleep(1100);
  assert.strictEqual(one.kept.answers()[T].no, 403, 'with nothing to lose, the refusal is saved');

  // maxAge: young enough is not checked at all.
  let made = 0;
  one = client(() => 404);
  await one.c.keep('k', async () => ++made);
  await sleep(1100);
  two = client(() => 404, one.kept);
  assert.strictEqual(await two.c.keep('k', async () => ++made, { maxAge: 60e3 }), 1);
  await sleep(20);
  assert.strictEqual(made, 1);

  // Signing out in one tab voids everything for the next page, at once; site facts stay.
  one.c.setSiteFact('attempts', { yes: 1 });
  await sleep(10);
  one.c.forget();
  await sleep(0);
  assert.deepStrictEqual(one.kept.answers(), {});
  two = client(() => 404, one.kept);
  assert.strictEqual(await two.c.keep('k', async () => ++made, { maxAge: 60e3 }), 2, 'asked again');
  assert.deepStrictEqual(plain(await two.c.siteFact('attempts')), { yes: 1 });

  // The addresses a page was drawn from, for boot.js next time.
  const local = box();
  one = client((p) => ({ p }), fakeStorage(), { local, early: { FIRST: 'bsx.first', address: '/d2l/home/7', stored: null } });
  await one.c.le('7/tool/');
  one.c.noteFirst();
  assert.deepStrictEqual(JSON.parse(local.getItem('bsx.first'))['/d2l/home/7'], [T]);
  one.c.forget();
  assert.strictEqual(local.getItem('bsx.first'), null, 'gone on signing out');

  // prune: entries of an earlier sign-in go, current ones stay.
  const mixed = fakeStorage({ [`bsxUser:${H}`]: { mark: 'm', id: '1' }, [`bsxA:${H}:/old`]: { at: Date.now(), u: 'gone', json: '1' }, [`bsxA:${H}:/now`]: { at: Date.now(), u: 'm', json: '1' } });
  await client(() => 404, mixed).c.prune();
  assert.deepStrictEqual(Object.keys(mixed.all).filter((k) => k.startsWith('bsxA')), [`bsxA:${H}:/now`]);

  // The typeface script matches the font files.
  require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'fonts.js'), 'check']);
  console.log('startup tests ok');
  process.exit(0);
})().catch((e) => { console.error('STARTUP TESTS FAILED', e); process.exit(1); });
