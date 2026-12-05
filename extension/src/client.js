// Layer 1: the only file that knows how to talk to Brightspace.
// Read-only (GET), same-origin, authenticated by the signed-in session.
globalThis.BSX = globalThis.BSX || {};

BSX.client = (() => {
  const TTL = 2 * 60 * 1000;
  const MAX_CONCURRENT = 4;
  const MAX_PAGES = 20;
  const RETRY_DELAYS = [500, 1500];
  const MAX_RETRY_MS = 4000;
  const AUTH_URL = /\/d2l\/(login|lp\/auth\/)/i;
  const WHOAMI = /\/users\/whoami\/?(?:\?|$)/;
  const cache = new Map();
  const pages = new Map();
  const waiting = [];
  let active = 0;
  let versions = null;

  class ApiError extends Error {
    constructor(status, path) {
      super(`Brightspace returned ${status} for ${path}`);
      this.status = status;
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function slot() {
    return new Promise((resolve) => {
      const go = () => {
        active++;
        resolve();
      };
      if (active < MAX_CONCURRENT) go();
      else waiting.push(go);
    });
  }

  function release() {
    active--;
    const next = waiting.shift();
    if (next) next();
  }

  async function withSlot(fn) {
    await slot();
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

  async function raw(path) {
    for (let attempt = 0; ; attempt++) {
      let delay = null;
      const out = await withSlot(async () => {
        const res = await fetch(path, { credentials: 'same-origin' });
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
      });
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
  const MAX_TOTAL = 4e6;
  const listeners = new Set();
  let saved = new Map(); // path -> { at, json }
  let savedUserId = null;
  let bypass = false; // after Refresh, this page always waits for Brightspace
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

  function remember(path, data) {
    const json = JSON.stringify(data);
    if (typeof json !== 'string') return;
    if (json.length > MAX_ENTRY) saved.delete(path);
    else saved.set(path, { at: Date.now(), json });
    persist();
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
  }

  function changed() {
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => listeners.forEach((fn) => fn()), 300);
  }

  // `path` is an API address; `fetcher` (optional) produces the answer some other way, for
  // facts worked out from a page (see keep).
  function get(path, fetcher = raw) {
    const hit = cache.get(path);
    if (hit && Date.now() - hit.at < TTL) return hit.promise;
    const gen = generation;
    const fresh = fetcher(path);
    const entry = { at: Date.now(), promise: null };
    let forgotSelf = false;
    fresh.then(
      async (d) => {
        if (WHOAMI.test(path) && d && d.Identifier != null) {
          await ready;
          if (gen !== generation) return;
          const uid = String(d.Identifier);
          if (savedUserId != null && savedUserId !== uid) {
            forget();
            savedUserId = uid;
            remember(path, d);
            cache.set(path, { at: Date.now(), promise: Promise.resolve(d) });
            changed();
            return;
          }
          savedUserId = uid;
        }
        if (gen !== generation) return;
        remember(path, d);
      },
      (e) => {
        if (e instanceof ApiError && e.status === 401) {
          if (gen === generation && cache.get(path) === entry) forgotSelf = true;
          forget();
        }
      }
    );
    entry.promise = (async () => {
      await ready;
      const old = hit || bypass ? null : saved.get(path);
      if (!old) return fresh;
      let data;
      try {
        data = JSON.parse(old.json);
      } catch {
        return fresh;
      }
      fresh.then(
        (d) => {
          if (gen !== generation || cache.get(path) !== entry) return;
          entry.promise = Promise.resolve(d);
          if (JSON.stringify(d) !== old.json) changed();
        },
        () => {
          if (forgotSelf) {
            changed();
            return;
          }
          if (gen !== generation || cache.get(path) !== entry) return;
          // The saved answer no longer holds; redraw so the page shows the real outcome.
          saved.delete(path);
          cache.delete(path);
          persist();
          changed();
        }
      );
      return data;
    })();
    cache.set(path, entry);
    entry.promise.catch(() => {
      if (cache.get(path) === entry) cache.delete(path);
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
  async function lpBookmarked(tail) {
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
  async function leObjects(tail) {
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
  function page(path) {
    const hit = pages.get(path);
    if (hit && Date.now() - hit.at < TTL) return hit.promise;
    const entry = { at: Date.now(), promise: null };
    entry.promise = (async () => {
      for (let attempt = 0; ; attempt++) {
        let delay = null;
        const out = await withSlot(async () => {
          const res = await fetch(path, { credentials: 'same-origin' });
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
        });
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
    bypass = true;
  };
  const onChange = (fn) => listeners.add(fn);

  // A small fact worked out from a Brightspace page (such as the links on a course's home
  // page), kept like an API answer: shown at once from the last visit, then refreshed.
  const keep = (key, fetcher) => get(`keep:${key}`, () => fetcher());

  return { ApiError, lp, le, lpPath, lePath, lpBookmarked, leObjects, page, send, keep, clear, forget, onChange };
})();
