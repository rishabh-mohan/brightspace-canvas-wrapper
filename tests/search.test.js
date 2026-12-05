// Search ranking (src/search.js, Fuse.js) and which files can be read for text (src/filetext.js).
// Usage: node tests/search.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { MessageChannel } = require('worker_threads');
const ext = process.argv[2] || path.join(__dirname, '..', 'extension');
const S = require(path.join(ext, 'src', 'search.js'));

const now = Date.parse('2026-11-23T12:00:00Z');
const day = 864e5;
const index = [
  { title: 'Homework 3', where: 'MA 26100 Calculus', kind: 'Assignment', text: 'Homework 3', due: new Date(now + 3 * day).toISOString() },
  { title: 'Quiz 2', where: 'CS 18000', kind: 'Quiz', text: 'Quiz 2', due: new Date(now + 1 * day).toISOString() },
  { title: 'Old lab', where: 'CS 18000', kind: 'Assignment', text: 'Old lab', due: new Date(now - day).toISOString() },
  { title: 'Final project', where: 'CS 18000', kind: 'Assignment', text: 'Final project', due: new Date(now + 30 * day).toISOString() },
  { title: 'Lecture 4 notes.pdf', where: 'CS 18000 · Week 2', kind: 'File', text: 'Lecture 4 notes.pdf', body: 'Today we cover recursion and the call stack. '.repeat(3) },
  { title: 'Recursion practice', where: 'CS 18000 · Week 2', kind: 'Link', text: 'Recursion practice' },
];
const search = S.make(index);
const titles = (q) => search(q).map((r) => r.title);

// Typos are forgiven; every word must match, each in any field.
assert.deepStrictEqual(titles('homewrk'), ['Homework 3']);
assert.deepStrictEqual(titles('homework calculus'), ['Homework 3']);
assert.deepStrictEqual(titles('quiz calculus'), []);
assert.deepStrictEqual(titles(''), []);
assert.deepStrictEqual(titles('zzzz'), []);
// A title match ranks above a match only inside a file, which comes with a snippet.
const rec = search('recursion');
assert.deepStrictEqual(rec.map((r) => r.title), ['Recursion practice', 'Lecture 4 notes.pdf']);
assert.ok(rec[1].snippet.includes('recursion'), rec[1].snippet);
// Inside a file, words are matched plainly, and may be split between the file name and its text.
assert.deepStrictEqual(titles('lecture stack'), ['Lecture 4 notes.pdf']);
assert.deepStrictEqual(titles('call stack'), ['Lecture 4 notes.pdf']);
// Query matching kind + body finds the file with a snippet.
const kindBody = search('file stack');
assert.deepStrictEqual(kindBody.map((r) => r.title), ['Lecture 4 notes.pdf']);
assert.ok(kindBody[0].snippet.includes('stack'), kindBody[0].snippet);
assert.deepStrictEqual(titles('file recursion'), ['Lecture 4 notes.pdf']);
// Words found as typed inside a file beat a title that only matches by forgiving typos.
const noisy = S.make([
  { title: 'Allergen Free Pancakes', where: 'Hillenbrand', kind: 'Menu', text: 'Allergen Free Pancakes' },
  { title: 'Project 1', where: 'CS 25100', kind: 'Assignment', text: 'Project 1', body: 'Feedback: watch the edge cases in part 2.' },
]);
assert.deepStrictEqual(noisy('edge cases').map((r) => r.title)[0], 'Project 1');
// A loose name match whose text has the words as typed still ranks as a text hit, with a snippet.
const both = S.make([
  { title: 'Allergen Free Pancakes', where: 'Hillenbrand', kind: 'Menu', text: 'Allergen Free Pancakes' },
  { title: 'Ege cases review', where: 'CS 25100', kind: 'File', text: 'Ege cases review', body: 'Edge cases for the review.' },
])('edge cases');
assert.strictEqual(both[0].title, 'Ege cases review');
assert.ok(both[0].score <= 0.45, String(both[0].score));
assert.ok(both[0].snippet.includes('Edge cases'), both[0].snippet);
// Long announcement exact match outranks a short noisy fuzzy title match (ignoreFieldNorm).
const longAnn = S.make([
  { title: 'Lwsn Hall B15', where: 'CS 18000', kind: 'Link', text: 'Lwsn Hall B15' },
  {
    title: 'Week 6 Logistics Update',
    where: 'CS 18000',
    kind: 'Announcement',
    text: `Week 6 Logistics Update ${'Please remember to check the weekly schedule and office hours posted on the syllabus page. '.repeat(25)}The midterm review session is in Lawson B155 on Thursday evening. ${'Bring your student ID and a pencil to every lab section. '.repeat(25)}`,
  },
])('lawson b155');
assert.strictEqual(longAnn[0].title, 'Week 6 Logistics Update');
assert.ok(longAnn.length >= 2 && longAnn[0].score < longAnn[1].score, JSON.stringify(longAnn.map((x) => [x.title, x.score])));
// Mutating r.body in place after make() (as filetext indexing does) is reflected immediately.
const liveItem = { title: 'Scan.pdf', where: 'CS 18000', kind: 'File', text: 'Scan.pdf', body: '' };
const liveSearch = S.make([liveItem]);
assert.deepStrictEqual(liveSearch('eigenvalue'), []);
liveItem.body = 'Computing the dominant eigenvalue by power iteration.';
const liveHit = liveSearch('eigenvalue');
assert.strictEqual(liveHit.length, 1);
assert.ok(liveHit[0].snippet.includes('eigenvalue'), liveHit[0].snippet);
liveItem.body = '';
assert.deepStrictEqual(liveSearch('eigenvalue'), []);
// Extended-search operators typed by accident do not break the search.
assert.doesNotThrow(() => search('!quiz | "2'));
// Text read after the searcher was made (or dropped again) is searched as it is now.
const later = [{ title: 'Scan.png', where: 'CS 18000', kind: 'File', text: 'Scan.png', body: '' }];
const laterSearch = S.make(later);
assert.deepStrictEqual(laterSearch('Dijkstra').map((r) => r.title), []);
later[0].body = 'Notes on DIJKSTRA shortest paths.';
assert.deepStrictEqual(laterSearch('dijkstra').map((r) => r.title), ['Scan.png']);
assert.ok(laterSearch('dijkstra')[0].snippet.includes('DIJKSTRA'));
later[0].body = '';
assert.deepStrictEqual(laterSearch('dijkstra').map((r) => r.title), []);

// Snippets: cut around the first match, with … where text was left out.
const long = `${'a '.repeat(200)}the needle is here${' b'.repeat(200)}`;
const sn = S.snippet(long, ['needle']);
assert.ok(sn.startsWith('…') && sn.endsWith('…') && sn.includes('needle'), sn);
assert.strictEqual(S.snippet('short text', ['short']), 'short text');
assert.strictEqual(S.snippet('nothing', ['absent']), '');

// Empty search: work due in the next two weeks, soonest first.
assert.deepStrictEqual(S.upcoming(index, now).map((r) => r.title), ['Quiz 2', 'Homework 3']);

// Which module files are read: PDFs and images, by the file's path (or title fallback).
function loadFiletext({ fetchImpl, storeImpl, onRead, customTimers } = {}) {
  const frames = [];
  const ports = [];
  let closedPorts = 0;
  const timers = [];
  let nextTimer = 1;
  const setT = customTimers
    ? (fn, ms) => {
        const id = nextTimer++;
        timers.push({ id, fn, ms, cleared: false });
        return id;
      }
    : setTimeout;
  const clearT = customTimers
    ? (id) => {
        const t = timers.find((x) => x.id === id);
        if (t) t.cleared = true;
      }
    : clearTimeout;

  const ctx = {
    BSX: {},
    location: { host: 'x', href: 'https://x.brightspace.com/d2l/home' },
    addEventListener() {},
    URL,
    AbortController,
    MessageChannel,
    setTimeout: setT,
    clearTimeout: clearT,
    fetch: fetchImpl || (async () => { throw new Error('unexpected fetch'); }),
    chrome: storeImpl ? { storage: { local: storeImpl }, runtime: { getURL: (p) => `https://ext.example/${p}` } } : undefined,
    document: {
      documentElement: {
        append(el) {
          frames.push(el);
          queueMicrotask(() => el.onload && el.onload());
        },
      },
      createElement(tag) {
        assert.strictEqual(tag, 'iframe');
        const el = {
          style: {},
          removed: false,
          setAttribute() {},
          remove() { el.removed = true; },
          contentWindow: {
            postMessage(msg, targetOrigin, transfer) {
              assert.strictEqual(msg.type, 'bsx-init');
              assert.strictEqual(targetOrigin, storeImpl ? 'https://ext.example' : 'https://x.brightspace.com');
              const peer = transfer[0];
              ports.push(peer);
              peer.onmessage = async (ev) => {
                const m = ev.data;
                if (m.type === 'bsx-close') {
                  closedPorts++;
                  peer.close();
                  return;
                }
                if (m.type === 'bsx-text') {
                  try {
                    const out = onRead ? await onRead(m) : { text: 'decoded text', ocr: false };
                    if (out !== null) peer.postMessage({ type: 'bsx-text', id: m.id, ...out });
                  } catch (e) {
                    peer.postMessage({ type: 'bsx-text', id: m.id, error: String(e.message || e) });
                  }
                }
              };
              peer.postMessage({ type: 'bsx-ready' });
            },
          },
        };
        return el;
      },
    },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ext, 'src', 'filetext.js'), 'utf8'), ctx, { filename: 'filetext.js' });
  return {
    ft: ctx.BSX.filetext,
    frames,
    ports,
    timers,
    get closedPorts() { return closedPorts; },
    cleanup() {
      ctx.BSX.filetext.stop();
      for (const p of ports) try { p.close(); } catch {}
    },
  };
}

const basic = loadFiletext();
const kind = (item) => (basic.ft.kindOf(typeof item === 'string' ? { url: item } : item) || {}).kind || null;
assert.strictEqual(kind('/content/enforced/1-CS/notes.PDF'), 'pdf');
assert.strictEqual(kind('/content/scan.jpeg?x=1'), 'image');
assert.strictEqual(kind('/content/slides.pptx'), null);
assert.strictEqual(kind(''), null);
assert.strictEqual(kind(null), null);
// Fallback from extensionless URL to title extension (including titles with #).
assert.strictEqual(kind({ url: '/d2l/le/content/101/topics/files/download/55/DirectFileTopicDownload?ou=101', title: 'Syllabus.pdf' }), 'pdf');
assert.strictEqual(kind({ url: '/d2l/api/file?id=9', title: 'Homework #1.PNG' }), 'image');
assert.strictEqual(kind({ url: '/content/slides.pptx', title: 'Notes.pdf' }), null);
assert.strictEqual(kind({ url: '', title: 'diagram.webp' }), 'image');

(async () => {
  const mkRes = (status, { url = 'https://x.brightspace.com/f.pdf', contentType = 'application/pdf', bytes = new Uint8Array([1, 2, 3]).buffer } = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? contentType : null) },
    arrayBuffer: async () => bytes.slice(0),
  });

  // 1. Transient 500/429 errors are NOT cached (retried next run), while permanent 404 IS cached.
  {
    let attempt = 0;
    const fetched = [];
    const storeData = {};
    const store = {
      get: async (k) => ({ [k]: storeData[k] }),
      set: async (o) => Object.assign(storeData, o),
    };
    const h = loadFiletext({
      storeImpl: store,
      fetchImpl: async (url) => {
        fetched.push(url);
        if (url === '/f500') return attempt === 1 ? mkRes(500) : mkRes(200);
        if (url === '/f429') return attempt === 1 ? mkRes(429) : mkRes(200);
        if (url === '/f404') return mkRes(404);
        return mkRes(200);
      },
      onRead: async () => ({ text: 'Recovered PDF text', ocr: false }),
    });
    const f500 = { id: 1, title: 'a.pdf', url: '/f500', file_url: '/f500' };
    const f429 = { id: 2, title: 'b.pdf', url: '/f429', file_url: '/f429' };
    const f404 = { id: 3, title: 'c.pdf', url: '/f404', file_url: '/f404' };
    const list = [{ course: 10, item: f500 }, { course: 10, item: f429 }, { course: 10, item: f404 }];
    attempt = 1;
    await h.ft.index(list);
    assert.strictEqual(h.ft.textOf(10, f500), null, '500 must not be cached');
    assert.strictEqual(h.ft.textOf(10, f429), null, '429 must not be cached');
    assert.strictEqual(h.ft.textOf(10, f404), '', '404 is cached as failed');
    assert.deepStrictEqual({ ...(await h.ft.status(list)) }, { readable: 3, todo: 2 });

    attempt = 2;
    fetched.length = 0;
    await h.ft.index(list);
    assert.deepStrictEqual(fetched, ['/f500', '/f429']);
    assert.strictEqual(h.ft.textOf(10, f500), 'Recovered PDF text');
    assert.strictEqual(h.ft.textOf(10, f429), 'Recovered PDF text');
    h.cleanup();
  }

  // 1b. Overlapping index() runs serialize and the second caller still gets onEach for items read by the first.
  {
    let release;
    const eachA = [];
    const eachB = [];
    const store = { get: async () => ({}), set: async () => {} };
    const h = loadFiletext({
      storeImpl: store,
      fetchImpl: async () => {
        await new Promise((r) => (release = r));
        return mkRes(200);
      },
      onRead: async () => ({ text: 'Shared PDF', ocr: false }),
    });
    const f = { id: 50, title: 'shared.pdf', url: '/shared.pdf', file_url: '/shared' };
    const runA = h.ft.index([{ course: 5, item: f }], { onEach: (c, item, t) => eachA.push([item.id, t]) });
    while (!release) await new Promise((r) => setImmediate(r));
    const runB = h.ft.index([{ course: 5, item: f }], { onEach: (c, item, t) => eachB.push([item.id, t]) });
    release();
    await Promise.all([runA, runB]);
    assert.deepStrictEqual(eachA, [[50, 'Shared PDF']]);
    assert.deepStrictEqual(eachB, [[50, 'Shared PDF']]);
    h.cleanup();
  }

  // 2. stop() cancels an in-flight download, aborts fetch, tears down iframe & closes port, and never caches or calls onEach.
  {
    let seenSignal = null;
    const eachCalls = [];
    const store = { get: async () => ({}), set: async () => {} };
    const h = loadFiletext({
      storeImpl: store,
      fetchImpl: (url, opts) => new Promise((resolve, reject) => {
        seenSignal = opts.signal;
        if (url === '/ok') return resolve(mkRes(200));
        opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
      }),
      onRead: async () => ({ text: 'First file', ocr: false }),
    });
    const f1 = { id: 10, title: 'first.pdf', url: '/ok.pdf', file_url: '/ok' };
    const f2 = { id: 11, title: 'hang.pdf', url: '/hang.pdf', file_url: '/hang' };
    const run = h.ft.index([{ course: 1, item: f1 }, { course: 1, item: f2 }], {
      onEach: (c, item, text) => eachCalls.push([item.id, text]),
    });
    // Wait until f1 finished (creating the reader iframe) and f2's download is in flight.
    while (!seenSignal || eachCalls.length < 1) await new Promise((r) => setImmediate(r));
    assert.strictEqual(seenSignal.aborted, false);
    assert.strictEqual(h.frames.length, 1);
    h.ft.stop();
    assert.strictEqual(seenSignal.aborted, true, 'stop() must abort active fetch');
    await run;
    // Wait a tick for bsx-close delivery over MessagePort.
    await new Promise((r) => setTimeout(r, 15));
    assert.strictEqual(h.frames[0].removed, true, 'stop() must remove iframe');
    assert.strictEqual(h.closedPorts, 1, 'stop() must send bsx-close on MessagePort');
    assert.deepStrictEqual(eachCalls, [[10, 'First file']], 'cancelled item must not call onEach');
    assert.strictEqual(h.ft.textOf(1, f2), null, 'cancelled item must not be remembered');
    h.cleanup();
  }

  // 3. forget() cancels in-flight index(), clears saved, cancels pending 1000ms debounce, and flushes {} immediately.
  {
    const sets = [];
    let releaseRead;
    const store = {
      get: async () => ({}),
      set: async (o) => { sets.push(o); },
    };
    const h = loadFiletext({
      storeImpl: store,
      customTimers: true,
      fetchImpl: async () => mkRes(200),
      onRead: async (m) => {
        if (m.id === 1) return { text: 'Saved text', ocr: false };
        await new Promise((r) => (releaseRead = r));
        return { text: 'Late text', ocr: false };
      },
    });
    const f1 = { id: 20, title: 'one.pdf', url: '/one.pdf', file_url: '/one' };
    const f2 = { id: 21, title: 'two.pdf', url: '/two.pdf', file_url: '/two' };
    const run = h.ft.index([{ course: 2, item: f1 }, { course: 2, item: f2 }]);
    while (!releaseRead) await new Promise((r) => setImmediate(r));
    assert.strictEqual(h.ft.textOf(2, f1), 'Saved text');
    assert.strictEqual(sets.length, 0, 'normal persist is debounced');
    const pendingPersist = h.timers.filter((t) => t.ms === 10000 && !t.cleared);
    assert.strictEqual(pendingPersist.length, 1);

    h.ft.forget();
    // Immediate flush with {} (no 1000ms debounce wait) and debounce timer cancelled.
    assert.strictEqual(pendingPersist[0].cleared, true, 'forget() must cancel debounce timer');
    assert.strictEqual(sets.length, 1, 'forget() must write immediately');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(sets[0])), { 'bsxText:x': {} });
    assert.strictEqual(h.ft.textOf(2, f1), null);
    assert.strictEqual(h.ft.textOf(2, f2), null);
    releaseRead();
    await run;
    assert.strictEqual(h.ft.textOf(2, f2), null, 'cancelled run after forget() must not remember');
    assert.strictEqual(sets.length, 1, 'cancelled run after forget() must not schedule another store.set');
    h.cleanup();
  }

  // 4. QuotaExceededError in persist() evicts oldest 25% of entries and retries once cleanly.
  {
    const writes = [];
    let failOnce = true;
    const store = {
      get: async () => ({
        'bsxText:x': {
          '1:1:': { at: 100, text: 'oldest' },
          '1:2:': { at: 200, text: 'second' },
          '1:3:': { at: 300, text: 'third' },
        },
      }),
      set: async (o) => {
        if (failOnce) {
          failOnce = false;
          throw Object.assign(new Error('QUOTA_BYTES quota exceeded'), { name: 'QuotaExceededError' });
        }
        writes.push(o);
      },
    };
    const h = loadFiletext({
      storeImpl: store,
      customTimers: true,
      fetchImpl: async () => mkRes(200),
      onRead: async () => ({ text: 'newest', ocr: false }),
    });
    const f4 = { id: 4, title: 'four.pdf', url: '/four.pdf', file_url: '/four' };
    await h.ft.index([{ course: 1, item: f4 }]);
    const persistTimer = h.timers.find((t) => t.ms === 1000 && !t.cleared);
    assert.ok(persistTimer);
    persistTimer.fn();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(writes.length, 1);
    const savedKeys = Object.keys(writes[0]['bsxText:x']).sort();
    // 4 entries -> evict oldest 25% (1 entry: '1:1:') -> 3 remain.
    assert.deepStrictEqual(savedKeys, ['1:2:', '1:3:', '1:4:']);
    h.cleanup();
  }

  // 5. Login redirect / 401 throws signedOut and does not cache.
  {
    const store = { get: async () => ({}), set: async () => {} };
    const h = loadFiletext({
      storeImpl: store,
      fetchImpl: async () => mkRes(200, { url: 'https://x.brightspace.com/d2l/login?sessionExpired=1', contentType: 'text/html' }),
    });
    const f = { id: 30, title: 'sec.pdf', url: '/sec.pdf', file_url: '/sec' };
    await assert.rejects(() => h.ft.index([{ course: 3, item: f }]), (e) => e && e.signedOut === true);
    assert.strictEqual(h.ft.textOf(3, f), null);
    h.cleanup();
  }

  console.log('search: all passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
