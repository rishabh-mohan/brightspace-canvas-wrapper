// Layer 1: the only file that knows how to talk to Brightspace.
// Read-only (GET), same-origin, authenticated by the signed-in session.
globalThis.BSX = globalThis.BSX || {};

BSX.client = (() => {
  const TTL = 2 * 60 * 1000;
  // Requests at once: starts at START_LIMIT and grows with good answers (see answered), up to the most the connection allows (HTTP/2 and later multiplex many
  // requests on one connection; HTTP/1.1 browsers open 6 per site, and extra requests would
  // queue in the browser, out of reach of the priorities below). A 429 halves it.
  const START_LIMIT = 6;
  const MIN_LIMIT = 2;
  const H1_LIMIT = 6;
  const H2_LIMIT = 16;
  const MAX_PAGES = 20;
  const RETRY_DELAYS = [500, 1500];
  const MAX_RETRY_MS = 4000;
  const AUTH_URL = /\/d2l\/(login|lp\/auth\/)/i;
  const WHOAMI = /\/users\/whoami\/?(?:\?|$)/;
  const cache = new Map();
  // Requests waiting for a slot. Checks of an answer already shown from storage go last, so
  // a request with nothing to show yet never waits behind hundreds of them (deep search).
  const pages = new Map();
  const urgent = [];
  const later = [];
  let active = 0;
  let versions = null;
  let limit = START_LIMIT;
  let okRun = 0;
  let maxLimit = null; // known once an answer shows which protocol the site uses

  function connectionLimit() {
    if (maxLimit != null) return maxLimit;
    try {
      const seen = globalThis.performance?.getEntriesByType?.('resource') || [];
      const mine = seen.filter((e) => e.name && e.name.startsWith(`${globalThis.location?.origin}/d2l/`) && e.nextHopProtocol);
      const proto = mine.length ? mine[mine.length - 1].nextHopProtocol : '';
      if (proto) maxLimit = /^(h2|h3)/i.test(proto) ? H2_LIMIT : H1_LIMIT;
    } catch {}
    return maxLimit ?? (globalThis.performance?.getEntriesByType ? H1_LIMIT : H2_LIMIT);
  }
  // Every answer adjusts the limit, as TCP does: until the first 429 each good answer adds
  // one (the limit doubles about once per round trip); after a 429 halves it, it grows by one
  // per `limit` good answers in a row.
  let throttled = false;
  function answered(status) {
    if (status === 429) {
      limit = Math.max(MIN_LIMIT, Math.floor(limit / 2));
      throttled = true;
      okRun = 0;
      return;
    }
    if (!throttled || ++okRun >= limit) {
      okRun = 0;
      const next = Math.min(connectionLimit(), limit + 1);
      if (next > limit) {
        limit = next;
        pump();
      }
    }
  }

  class ApiError extends Error {
    constructor(status, path) {
      super(`Brightspace returned ${status} for ${path}`);
      this.status = status;
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Low requests (checks of saved answers, background preloading) never take the last slot,
  // so a page being opened always has one free. A background request is given a `ticket`;
  // when the page then asks for the same address, promote(ticket) moves it to the front.
  function slot(low = false, ticket = null) {
    if (ticket && ticket.urgent) low = false;
    return new Promise((resolve) => {
      const go = () => {
        active++;
        resolve();
      };
      if (active < (low ? limit - 1 : limit)) go();
      else if (low) {
        later.push(go);
        if (ticket) ticket.queued = go;
      } else urgent.push(go);
    });
  }
  function pump() {
    while (active < limit && urgent.length) urgent.shift()();
    while (active < limit - 1 && later.length) later.shift()();
  }
  function release() {
    active--;
    pump();
  }
  function promote(ticket) {
    if (!ticket || ticket.urgent) return;
    ticket.urgent = true;
    const go = ticket.queued;
    ticket.queued = null;
    const i = go ? later.indexOf(go) : -1;
    if (i < 0) return;
    later.splice(i, 1);
    if (active < limit) go();
    else urgent.push(go);
  }
  // True while a request for the page being shown waits for a slot (preloading then pauses).
  const busy = () => urgent.length > 0;

  async function withSlot(fn, low = false, ticket = null) {
    await slot(low, ticket);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  function retryDelay(res, attempt) {
    const fallback = RETRY_DELAYS[attempt] ?? 1500;
    const h = res.headers ? (res.headers.get('retry-after') ?? res.headers.get('Retry-After')) : null;
    if (h == null) return fallback;
    const s = String(h).trim();
    if (!s) return fallback;
    if (/^-?\d+(\.\d+)?$/.test(s)) {
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 ? Math.min(n * 1000, MAX_RETRY_MS) : fallback;
    }
    const at = Date.parse(s);
    return Number.isNaN(at) ? fallback : Math.min(Math.max(0, at - Date.now()), MAX_RETRY_MS);
  }

  async function raw(path, { low = false, ticket = null } = {}) {
    for (let attempt = 0; ; attempt++) {
      let delay = null;
      const out = await withSlot(async () => {
        const res = await fetch(path, { credentials: 'same-origin' });
        answered(res.status);
        if (res.status === 429 && attempt < RETRY_DELAYS.length) {
          delay = retryDelay(res, attempt);
          return null;
        }
        if (res.status === 401 || AUTH_URL.test(res.url || '')) throw new ApiError(401, path);
        if (!res.ok) throw new ApiError(res.status, path);
        // An expired session answers with a sign-in page instead of data.
        const type = res.headers ? (res.headers.get('content-type') ?? res.headers.get('Content-Type')) : null;
        if (type != null && !/json/i.test(type)) throw new ApiError(401, path);
        return await res.json();
      }, low, ticket);
      if (delay == null) return out;
      await sleep(delay);
    }
  }

  // ---- saved answers ---------------------------------------------------------
  // The last answer for each address is kept in extension storage (this browser only), so
  // a freshly opened page shows at once from the previous visit while the real request
  // runs; when the real answer differs, listeners are told and the page redraws.
  const store = (globalThis.browser || globalThis.chrome)?.storage?.local;
  const KEY = `bsxCache:${globalThis.location?.host || ''}`;
  const KEEP = 7 * 864e5;
  const MAX_ENTRY = 400e3; // characters; very long answers (big classlists) are not kept
  const MAX_TOTAL = 10e6; // room for every current course once preloaded (unlimitedStorage)
  const RESAVE = 60 * 60 * 1000; // an unchanged answer's date is written again at most this often
  const listeners = new Set();
  let saved = new Map(); // path -> { at, json }
  let savedUserId = null;
  // After Refresh (or a write), saved answers older than that moment are not shown: the page
  // waits for Brightspace. Answers saved since (by preloading, say) are shown at once again.
  let bypassBefore = 0;
  let saveTimer = null;
  let changeTimer = null;
  let generation = 0;
  let forgetGen = 0;

  function writeStore(value) {
    if (!store) return;
    try {
      Promise.resolve(store.set({ [KEY]: value })).catch(() => {});
    } catch {}
  }

  const ready = (async () => {
    const startForget = forgetGen;
    try {
      if (!store) return;
      const v = (await store.get(KEY))?.[KEY];
      if (forgetGen !== startForget) return;
      if (v && typeof v === 'object') {
        if (savedUserId == null && v.userId != null) savedUserId = String(v.userId);
        if (v.entries && typeof v.entries === 'object') {
          for (const [p, e] of Object.entries(v.entries)) {
            if (e && typeof e.json === 'string') {
              if (Date.now() - e.at < KEEP && !saved.has(p)) saved.set(p, e);
              if (savedUserId == null && WHOAMI.test(p)) {
                try {
                  const who = JSON.parse(e.json);
                  if (who && who.Identifier != null) savedUserId = String(who.Identifier);
                } catch {}
              }
            }
          }
        }
      }
    } catch {}
  })();

  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const newest = [...saved.entries()].sort((a, b) => b[1].at - a[1].at);
      const entries = {};
      let total = 0;
      for (const [p, e] of newest) {
        if ((total += e.json.length) > MAX_TOTAL) break;
        entries[p] = e;
      }
      writeStore(savedUserId != null ? { userId: savedUserId, entries } : { entries });
    }, 1000);
  }

  // Returns the answer as JSON, for the caller to compare with the saved copy.
  function remember(path, data) {
    const json = JSON.stringify(data);
    if (typeof json !== 'string') return;
    const had = saved.get(path);
    if (json.length > MAX_ENTRY) {
      if (!saved.delete(path)) return json;
    } else if (had && had.json === json && Date.now() - had.at < RESAVE) {
      had.at = Date.now(); // written with the next change; no storage write for an unchanged answer
      return json;
    } else saved.set(path, { at: Date.now(), json });
    persist();
    return json;
  }

  // Signed out, or a different person may sign in next: drop everything kept.
  function forget() {
    generation++;
    forgetGen++;
    saved = new Map();
    savedUserId = null;
    pages.clear();
    cache.clear();
    clearTimeout(saveTimer);
    saveTimer = null;
    writeStore({ entries: {} });
    if (BSX.filetext) BSX.filetext.forget(); // text read from course files, too
    if (BSX.whatsnew) BSX.whatsnew.forget(); // and the What's New snapshot held by this page
    if (BSX.notices) BSX.notices.forget(); // and the Alerts list and read marks
    try {
      // What's New snapshots (whatsnew.js), the due dates handed to reminders (reminders.js) and
      // the reminders already shown, what the Edfinity reader kept (edfinity.js) and the Alerts
      // read marks (notices.js), and when courses were last preloaded (warmup.js)
      Promise.resolve(store.remove([`bsxSeen:${globalThis.location?.host || ''}`, 'bsxDeadlines', 'bsxNotified', 'bsxNotifyUrls', 'bsxEdfinity', `bsxRead:${globalThis.location?.host || ''}`, `bsxWarm:${globalThis.location?.host || ''}`])).catch(() => {});
    } catch {}
  }

  function changed() {
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => listeners.forEach((fn) => fn()), 300);
  }

  // A tool that is switched off or not permitted (403, 404) stays refused like any answer
  // until the cache expires or Refresh; other failures (signed out, throttled, network) are
  // tried again on the next call.
  const lasting = (e) => e instanceof ApiError && (e.status === 403 || e.status === 404);

  // `path` is an API address; `fetcher` (optional) produces the answer some other way, for
  // facts worked out from a page (see keep). `bg`: a background (preloading) request, which
  // waits behind everything else until the page itself asks for the same address.
  function get(path, fetcher = raw, bg = false) {
    const hit = cache.get(path);
    if (hit && Date.now() - hit.at < TTL) {
      if (!bg) promote(hit.ticket);
      return hit.promise;
    }
    const gen = generation;
    const entry = { at: Date.now(), promise: null, ticket: bg ? { urgent: false, queued: null } : null };
    let forgotSelf = false;
    entry.promise = (async () => {
      await ready;
      // A saved answer is shown at once, also when this page's own copy has expired (it is no
      // older than the saved one), unless Refresh came after it was saved.
      let old = saved.get(path) || null;
      if (old && old.at < bypassBefore) old = null;
      let data = null;
      if (old) {
        try {
          data = JSON.parse(old.json);
        } catch {
          data = null;
        }
      }
      // With a saved answer to show, the check with Brightspace waits behind requests that have none.
      const fresh = fetcher(path, { low: bg || data != null, ticket: entry.ticket });
      let json = null;
      const savedFresh = fresh.then(
        async (d) => {
          if (WHOAMI.test(path) && d && d.Identifier != null) {
            if (gen !== generation) return d;
            const uid = String(d.Identifier);
            if (savedUserId != null && savedUserId !== uid) {
              forget();
              savedUserId = uid;
              json = remember(path, d);
              cache.set(path, { at: Date.now(), promise: Promise.resolve(d) });
              changed();
              return d;
            }
            savedUserId = uid;
          }
          if (gen !== generation) return d;
          json = remember(path, d);
          return d;
        },
        (e) => {
          if (e instanceof ApiError && e.status === 401) {
            if (gen === generation && cache.get(path) === entry) forgotSelf = true;
            forget();
          }
          throw e;
        }
      );
      if (data == null) return savedFresh;
      savedFresh.then(
        (d) => {
          if (gen !== generation || cache.get(path) !== entry) return;
          entry.promise = Promise.resolve(d);
          if (json !== old.json) changed();
        },
        (e) => {
          if (forgotSelf) {
            changed();
            return;
          }
          if (gen !== generation || cache.get(path) !== entry) return;
          // The saved answer no longer holds; redraw so the page shows the real outcome.
          saved.delete(path);
          persist();
          if (lasting(e)) entry.promise = savedFresh;
          else cache.delete(path);
          changed();
        }
      );
      return data;
    })();
    cache.set(path, entry);
    entry.promise.catch((e) => {
      if (!lasting(e) && cache.get(path) === entry) cache.delete(path);
    });
    return entry.promise;
  }

  function getVersions() {
    if (!versions) {
      versions = (async () => {
        try {
          const saved = JSON.parse(sessionStorage.getItem('bsx.versions'));
          if (saved && saved.lp && saved.le) return saved;
        } catch {}
        const list = await get('/d2l/api/versions/');
        const latest = (code) => list.find((p) => p.ProductCode === code)?.LatestVersion;
        const found = { lp: latest('lp'), le: latest('le') };
        if (!found.lp || !found.le) throw new Error('Brightspace did not report its lp and le API versions');
        try {
          sessionStorage.setItem('bsx.versions', JSON.stringify(found));
        } catch {}
        return found;
      })();
      versions.catch(() => (versions = null));
    }
    return versions;
  }

  const lpPath = async (tail) => `/d2l/api/lp/${(await getVersions()).lp}/${tail}`;
  const lePath = async (tail) => `/d2l/api/le/${(await getVersions()).le}/${tail}`;
  const lp = async (tail) => get(await lpPath(tail));
  const le = async (tail) => get(await lePath(tail));

  // { PagingInfo: { Bookmark, HasMoreItems }, Items: [] }
  const lpBookmarked = (tail) => pagedLp(tail, lp);
  async function pagedLp(tail, lp) {
    const items = [];
    const seen = new Set();
    let bookmark = '';
    for (let page = 0; page < MAX_PAGES; page++) {
      const sep = tail.includes('?') ? '&' : '?';
      const r = await lp(bookmark ? `${tail}${sep}bookmark=${encodeURIComponent(bookmark)}` : tail);
      items.push(...(r.Items || []));
      if (!r.PagingInfo?.HasMoreItems) break;
      const next = r.PagingInfo.Bookmark;
      if (!next || seen.has(next)) break;
      seen.add(next);
      bookmark = next;
    }
    return items;
  }

  // { Objects: [], Next: url | null }
  const leObjects = (tail) => pagedLe(tail, le, get);
  async function pagedLe(tail, le, get) {
    let page = await le(tail);
    const items = [...(page.Objects || [])];
    for (let i = 1; i < MAX_PAGES && page.Next; i++) {
      const next = new URL(page.Next, location.origin);
      if (next.origin !== location.origin) break;
      page = await get(next.pathname + next.search);
      items.push(...(page.Objects || []));
    }
    return items;
  }

  // A Brightspace page's HTML (same origin, GET), for facts the API refuses students.
  function page(path, bg = false) {
    const hit = pages.get(path);
    if (hit && Date.now() - hit.at < TTL) {
      if (!bg) promote(hit.ticket);
      return hit.promise;
    }
    const entry = { at: Date.now(), promise: null, ticket: bg ? { urgent: false, queued: null } : null };
    entry.promise = (async () => {
      for (let attempt = 0; ; attempt++) {
        let delay = null;
        const out = await withSlot(async () => {
          const res = await fetch(path, { credentials: 'same-origin' });
          answered(res.status);
          if (res.status === 429 && attempt < RETRY_DELAYS.length) {
            delay = retryDelay(res, attempt);
            return null;
          }
          if (res.status === 401 || AUTH_URL.test(res.url || '')) {
            forget();
            throw new ApiError(401, path);
          }
          if (!res.ok) throw new ApiError(res.status, path);
          return await res.text();
        }, bg, entry.ticket);
        if (delay == null) return out;
        await sleep(delay);
      }
    })();
    pages.set(path, entry);
    entry.promise.catch(() => {
      if (pages.get(path) === entry) pages.delete(path);
    });
    return entry.promise;
  }

  // The one write the wrapper makes: handing in an assignment, at the student's request.
  // Brightspace's own pages authorise writes with a short-lived token fetched with the
  // page's anti-forgery token; the session cookie alone is the fallback.
  async function token() {
    let xsrf = null;
    try {
      xsrf = localStorage.getItem('XSRF.Token');
    } catch {}
    if (!xsrf) {
      try {
        const r = await fetch('/d2l/lp/auth/xsrf-tokens', { credentials: 'same-origin' });
        if (r.ok) xsrf = (await r.json())?.referrerToken || null;
      } catch {}
    }
    if (!xsrf) return { xsrf: null, bearer: null };
    try {
      const res = await fetch('/d2l/lp/auth/oauth2/token', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Csrf-Token': xsrf },
        body: 'scope=*:*:*',
      });
      return { xsrf, bearer: res.ok ? (await res.json())?.access_token || null : null };
    } catch {
      return { xsrf, bearer: null };
    }
  }

  async function send(tail, { body, type }) {
    const path = await lePath(tail);
    const t = await token();
    const headers = { 'Content-Type': type };
    if (t.bearer) headers.Authorization = `Bearer ${t.bearer}`;
    else if (t.xsrf) headers['X-Csrf-Token'] = t.xsrf;
    const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers, body });
    if (res.status === 401 || AUTH_URL.test(res.url || '')) {
      forget();
      throw new ApiError(401, path);
    }
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
      } catch {}
      const e = new ApiError(res.status, path);
      e.detail = detail;
      throw e;
    }
    const ctype = res.headers ? (res.headers.get('content-type') ?? res.headers.get('Content-Type')) : null;
    if (ctype != null && /text\/html/i.test(ctype)) {
      forget();
      throw new ApiError(401, path);
    }
    return res;
  }

  const clear = () => {
    generation++;
    pages.clear();
    cache.clear();
    bypassBefore = Date.now() + 1; // also answers saved in this very millisecond
  };
  const onChange = (fn) => listeners.add(fn);

  // A small fact worked out from a Brightspace page (such as the links on a course's home
  // page), kept like an API answer: shown at once from the last visit, then refreshed.
  const keep = (key, fetcher) => get(`keep:${key}`, () => fetcher());

  // The same reading calls, as background requests: for data.js built on top of it
  // (BSX.makeData(client.background)), so preloading shares the cache and saved answers but
  // never delays the page being opened.
  const background = (() => {
    const bgGet = (path) => get(path, raw, true);
    const lp = async (tail) => bgGet(await lpPath(tail));
    const le = async (tail) => bgGet(await lePath(tail));
    return {
      ApiError, lpPath, lePath, onChange, background: null,
      lp, le,
      lpBookmarked: (tail) => pagedLp(tail, lp),
      leObjects: (tail) => pagedLe(tail, le, bgGet),
      page: (path) => page(path, true),
      keep: (key, fetcher) => get(`keep:${key}`, () => fetcher(), true),
      send: () => Promise.reject(new Error('Background requests do not write')),
      clear: () => {},
    };
  })();

  return { ApiError, lp, le, lpPath, lePath, lpBookmarked, leObjects, page, send, keep, clear, forget, onChange, busy, background };
})();
