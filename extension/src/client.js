// Layer 1: the only file that knows how to talk to Brightspace.
// Read-only (GET), same-origin, authenticated by the signed-in session.
globalThis.BSX = globalThis.BSX || {};

BSX.client = (() => {
  const TTL = 2 * 60 * 1000;
  // Requests at once: the most the connection allows (HTTP/2 and later multiplex many requests on
  // one connection; HTTP/1.1 browsers open 6 per site, and extra requests would queue in the
  // browser, out of reach of the priorities below). While the connection is unknown it starts at
  // START_LIMIT and grows with good answers (see answered). A 429 halves it, and the site's later
  // pages start from there for a day (site fact `limit`).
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
  let urgentActive = 0;
  let versions = null;
  let limit = START_LIMIT;
  let okRun = 0;
  let maxLimit = null; // known once an answer shows which protocol the site uses

  function connectionLimit() {
    if (maxLimit != null) return maxLimit;
    try {
      // The page itself came over the same connection.
      const seen = ['navigation', 'resource'].flatMap((t) => globalThis.performance?.getEntriesByType?.(t) || []);
      const mine = seen.filter((e) => e.name && e.name.startsWith(`${globalThis.location?.origin}/d2l/`) && e.nextHopProtocol);
      const proto = mine.length ? mine[mine.length - 1].nextHopProtocol : '';
      if (proto) maxLimit = /^(h2|h3)/i.test(proto) ? H2_LIMIT : H1_LIMIT;
    } catch {}
    return maxLimit ?? (globalThis.performance?.getEntriesByType ? H1_LIMIT : H2_LIMIT);
  }
  connectionLimit();
  if (maxLimit) limit = maxLimit;
  // Every answer adjusts the limit, as TCP does: until the first 429 each good answer adds
  // one (the limit doubles about once per round trip); after a 429 halves it, it grows by one
  // per `limit` good answers in a row.
  let throttled = false;
  function answered(status) {
    if (status === 429) {
      limit = Math.max(MIN_LIMIT, Math.floor(limit / 2));
      throttled = true;
      okRun = 0;
      setSiteFact('limit', { n: limit, at: Date.now() });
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
  // so a page being opened always has one free. Past that, a page's own requests do not wait
  // for low ones already sent (Brightspace pages read for preloading take several times as long
  // as an API answer): where the connection carries many at once and the site has refused
  // nothing, they get slots of their own. A background request is given a `ticket`; when the
  // page then asks for the same address, promote(ticket) moves it to the front.
  const urgentRoom = () => active < limit || (!throttled && maxLimit === H2_LIMIT && urgentActive < limit && active < 2 * H2_LIMIT);
  function slot(low = false, ticket = null) {
    if (ticket && ticket.urgent) low = false;
    return new Promise((resolve) => {
      const go = () => {
        const counted = !low || Boolean(ticket && ticket.urgent);
        active++;
        if (counted) urgentActive++;
        resolve(counted);
      };
      if (low ? active < limit - 1 : urgentRoom()) go();
      else if (low) {
        later.push(go);
        if (ticket) ticket.queued = go;
      } else urgent.push(go);
    });
  }
  function pump() {
    while (urgent.length && urgentRoom()) urgent.shift()();
    while (active < limit - 1 && later.length) later.shift()();
  }
  function release(counted) {
    active--;
    if (counted) urgentActive--;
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
    if (urgentRoom()) go();
    else urgent.push(go);
  }
  // True while a request for the page being shown waits for a slot (preloading then pauses).
  const busy = () => urgent.length > 0;

  async function withSlot(fn, low = false, ticket = null) {
    const counted = await slot(low, ticket);
    try {
      return await fn();
    } finally {
      release(counted);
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
  //
  // Each answer is an entry of its own, so a page reads only the ones it shows, and a changed
  // answer is written alone (a term's courses come to megabytes):
  //   bsxA:<host>:<address>   { at, u, json }, or { at, u, no: 403 or 404 } for a refusal
  //   bsxUser:<host>          { mark, id, pruned }: whose answers these are
  //   bsxSite:<host>          facts about the site itself, not the student (see site below)
  // `mark` is a random word every entry carries as `u`. Signing out writes a new one first, which
  // makes every entry void at once, in every tab, and then deletes them.
  const store = (globalThis.browser || globalThis.chrome)?.storage?.local;
  const HOST = globalThis.location?.host || '';
  const PRE = `bsxA:${HOST}:`;
  const USER_KEY = `bsxUser:${HOST}`;
  const SITE_KEY = `bsxSite:${HOST}`;
  const OLD_KEY = `bsxCache:${HOST}`; // up to 1.7.1: every answer in one value
  const DAY = 864e5;
  const KEEP = 7 * DAY;
  const MAX_ENTRY = 400e3; // characters; very long answers (big classlists) are not kept
  const MAX_TOTAL = 10e6; // room for every current course once preloaded (unlimitedStorage)
  const RESAVE = 60 * 60 * 1000; // an unchanged answer's date is written again at most this often
  const listeners = new Set();
  const newMark = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  let saved = new Map(); // path -> entry, for the answers read or received by this page
  let user = null; // the bsxUser record
  let site = {};
  // After Refresh (or a write), saved answers older than that moment are not shown: the page
  // waits for Brightspace. Answers saved since (by preloading, say) are shown at once again.
  let bypassBefore = 0;
  let saveTimer = null;
  let changeTimer = null;
  let changedAt = 0;
  let generation = 0;
  const dirty = new Set(); // paths whose entry changed since the last write
  let userDirty = false;
  const usable = (e) => Boolean(e) && (typeof e.json === 'string' || e.no != null) && Date.now() - e.at < KEEP;

  function writeStore(values) {
    if (!store) return;
    try {
      Promise.resolve(store.set(values)).catch(() => {});
    } catch {}
  }

  const ready = (async () => {
    const gen = generation;
    try {
      if (!store) return;
      const v = (await BSX.boot?.early?.stored) || (await store.get([USER_KEY, SITE_KEY, OLD_KEY])) || {}; // boot.js asked first
      if (v[SITE_KEY] && typeof v[SITE_KEY] === 'object') site = { ...v[SITE_KEY], ...site };
      if (site.limit && Date.now() - site.limit.at < DAY && site.limit.n < limit) {
        limit = Math.max(MIN_LIMIT, site.limit.n);
        throttled = true; // grows again slowly
      }
      if (gen !== generation) return; // signed out meanwhile
      if (v[USER_KEY] && v[USER_KEY].mark) user = { ...v[USER_KEY] };
      if (user) {
        for (const [k, e] of Object.entries(v)) if (k.startsWith(PRE) && usable(e) && e.u === user.mark) saved.set(k.slice(PRE.length), e);
      }
      const old = v[OLD_KEY];
      if (old && typeof old === 'object') {
        // Move the single value of earlier versions into entries of their own.
        if (!user) user = { mark: newMark(), id: null };
        if (user.id == null && old.userId != null) user.id = String(old.userId);
        for (const [p, e] of Object.entries(old.entries || {})) {
          if (!usable(e) || saved.has(p)) continue;
          saved.set(p, { at: e.at, json: e.json });
          persist(p);
          if (user.id == null && WHOAMI.test(p)) {
            try {
              const who = JSON.parse(e.json);
              if (who && who.Identifier != null) user.id = String(who.Identifier);
            } catch {}
          }
        }
        userDirty = true;
        flush();
        Promise.resolve(store.remove(OLD_KEY)).catch(() => {});
      }
    } catch {} finally {
      if (!user) {
        user = { mark: newMark(), id: null };
        userDirty = true; // written with the first answers
      }
    }
  })();

  // The saved entry for a path, or null. Everything asked for in one go is one read.
  let reads = null;
  async function pull(path) {
    if (!store) return null;
    if (!reads) {
      const mine = (reads = { keys: [], got: null });
      mine.got = Promise.resolve().then(() => {
        reads = null;
        return store.get(mine.keys);
      });
    }
    reads.keys.push(PRE + path);
    try {
      return (await reads.got)?.[PRE + path] || null;
    } catch {
      return null;
    }
  }
  async function recall(path) {
    if (saved.has(path)) return saved.get(path);
    const gen = generation;
    const [e] = await Promise.all([pull(path), ready]);
    if (saved.has(path)) return saved.get(path); // moved from the old value, or answered meanwhile
    if (gen !== generation || !usable(e) || e.u !== user.mark) return null;
    saved.set(path, e);
    return e;
  }

  function persist(path) {
    dirty.add(path);
    if (!saveTimer) saveTimer = setTimeout(flush, 1000);
  }
  function flush() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!dirty.size && !userDirty) return;
    if (!user) { // storage has not answered yet
      saveTimer = setTimeout(flush, 1000);
      return;
    }
    const values = {};
    const gone = [];
    for (const p of dirty) {
      const e = saved.get(p);
      if (e) values[PRE + p] = { ...e, u: user.mark };
      else gone.push(PRE + p);
    }
    dirty.clear();
    if (userDirty) values[USER_KEY] = { ...user };
    userDirty = false;
    if (!store) return;
    writeStore(values);
    if (gone.length) {
      try {
        Promise.resolve(store.remove(gone)).catch(() => {});
      } catch {}
    }
  }
  // Leaving the page: write what has not been written yet.
  try {
    globalThis.addEventListener?.('pagehide', () => user && flush());
  } catch {}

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
    persist(path);
    return json;
  }
  // A course tool's refusal (403, 404) is an answer too: a page that needs one need not wait to be
  // told again. It never takes the place of a real answer, which is only dropped: an expired
  // sign-in can look like a refusal, and everything would seem refused after signing in again.
  const COURSE_PATH = /^\/d2l\/api\/le\/[\d.]+\/\d+\//;
  function rememberRefusal(path, status) {
    const had = saved.get(path);
    if (!COURSE_PATH.test(path) || (had && had.no == null)) {
      if (saved.delete(path)) persist(path);
      return;
    }
    if (had && had.no === status && Date.now() - had.at < RESAVE) {
      had.at = Date.now();
      return;
    }
    saved.set(path, { at: Date.now(), no: status });
    persist(path);
  }

  // The answers this address was drawn from, for boot.js to ask for in one go next time. Only their
  // addresses, and in the site's own localStorage, which can be read without waiting. '*' stands for
  // addresses not seen yet: the answers every page starts from.
  const FIRST_KEPT = 12; // addresses remembered, newest last
  function noteFirst() {
    const { FIRST, address } = BSX.boot?.early || {};
    if (!FIRST) return;
    try {
      const all = JSON.parse(localStorage.getItem(FIRST)) || {};
      const paths = [...shown].filter((p) => saved.has(p) && p !== '/d2l/api/versions/'); // kept apart, see versions()
      if (!paths.length) return;
      delete all[address];
      const rest = Object.entries(all).filter(([k]) => k !== '*').slice(1 - FIRST_KEPT);
      const every = paths.filter((p) => /\/(enrollments\/myenrollments|users\/whoami)\/?$/.test(p));
      localStorage.setItem(FIRST, JSON.stringify({ '*': every, ...Object.fromEntries(rest), [address]: paths }));
    } catch {}
  }

  // Every key this file keeps for the site's answers.
  async function answerKeys() {
    const keys = store.getKeys ? await store.getKeys() : Object.keys((await store.get(null)) || {});
    return keys.filter((k) => k.startsWith(PRE));
  }
  // Once a day, when the browser is idle (warmup.js): delete entries that are out of date, that
  // belong to an earlier sign-in, or that no longer fit, oldest first.
  async function prune() {
    await ready;
    if (!store || Date.now() - (user.pruned || 0) < DAY) return;
    const gen = generation;
    try {
      const got = (await store.get(await answerKeys())) || {};
      if (gen !== generation) return;
      let total = 0;
      const gone = Object.entries(got)
        .sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0))
        .filter(([, e]) => !usable(e) || e.u !== user.mark || (total += (e.json || '').length) > MAX_TOTAL)
        .map(([k]) => k);
      if (gone.length) await store.remove(gone);
      if (gen !== generation) return;
      user.pruned = Date.now();
      userDirty = true;
      flush();
    } catch {}
  }

  // Facts about the site itself: its API versions, and whether it refuses students the list of
  // their quiz attempts. Nothing about the student, so signing out leaves them, and the first page
  // after signing in again does not have to ask.
  async function siteFact(name) {
    await ready;
    return site[name];
  }
  function setSiteFact(name, value) {
    if (JSON.stringify(site[name]) === JSON.stringify(value)) return;
    site = { ...site, [name]: value };
    ready.then(() => writeStore({ [SITE_KEY]: site })); // with the facts already stored
  }

  // Signed out, or a different person may sign in next: drop everything kept.
  function forget() {
    generation++;
    saved = new Map();
    dirty.clear();
    pages.clear();
    cache.clear();
    clearTimeout(saveTimer);
    saveTimer = null;
    // The new mark voids every stored entry in one write; deleting them follows. (Should the page
    // close before that is done, the next one prunes them: `pruned` starts from nothing.)
    user = { mark: newMark(), id: null };
    userDirty = false;
    writeStore({ [USER_KEY]: { ...user } });
    try {
      localStorage.removeItem(BSX.boot?.early?.FIRST || 'bsx.first');
    } catch {}
    if (BSX.filetext) BSX.filetext.forget(); // text read from course files, too
    if (BSX.whatsnew) BSX.whatsnew.forget(); // and the What's New snapshot held by this page
    if (BSX.notices) BSX.notices.forget(); // and the Alerts list and read marks
    try {
      // What's New snapshots (whatsnew.js), the due dates handed to reminders (reminders.js) and
      // the reminders already shown, what the Edfinity reader kept (edfinity.js) and the Alerts
      // read marks (notices.js), and when courses were last preloaded (warmup.js)
      Promise.resolve(store.remove([`bsxSeen:${HOST}`, 'bsxDeadlines', 'bsxNotified', 'bsxNotifyUrls', 'bsxEdfinity', `bsxRead:${HOST}`, `bsxWarm:${HOST}`, OLD_KEY])).catch(() => {});
    } catch {}
    const mark = user.mark;
    (async () => {
      try {
        const got = (await store.get(await answerKeys())) || {};
        const gone = Object.keys(got).filter((k) => got[k]?.u !== mark); // not what the next person's page saved since
        if (gone.length) await store.remove(gone);
      } catch {}
    })();
  }

  // Tell the page that an answer it has shown is out of date: shortly after the first such
  // answer, then at most every quarter second while more arrive. Answers only preloading has read
  // change nothing on the page.
  const shown = new Set(); // paths the page itself has asked for
  function changed(path = null) {
    if (path != null && !shown.has(path)) return;
    if (changeTimer) return;
    changeTimer = setTimeout(() => {
      changeTimer = null;
      changedAt = Date.now();
      listeners.forEach((fn) => fn());
    }, Math.max(40, changedAt + 250 - Date.now()));
  }

  // A tool that is switched off or not permitted (403, 404) stays refused like any answer
  // until the cache expires or Refresh; other failures (signed out, throttled, network) are
  // tried again on the next call.
  const lasting = (e) => e instanceof ApiError && (e.status === 403 || e.status === 404);

  // `path` is an API address; `fetcher` (optional) produces the answer some other way, for
  // facts worked out from a page (see keep). `bg`: a background (preloading) request, which
  // waits behind everything else until the page itself asks for the same address.
  // `maxAge` (ms): a saved answer younger than this is not checked with Brightspace at all.
  function get(path, fetcher = raw, bg = false, { maxAge = 0 } = {}) {
    if (!bg) shown.add(path);
    const hit = cache.get(path);
    if (hit && Date.now() - hit.at < TTL) {
      if (!bg) promote(hit.ticket);
      return hit.promise;
    }
    const gen = generation;
    const entry = { at: Date.now(), promise: null, ticket: bg ? { urgent: false, queued: null } : null };
    let forgotSelf = false;
    entry.promise = (async () => {
      // A saved answer is shown at once, also when this page's own copy has expired (it is no
      // older than the saved one), unless Refresh came after it was saved.
      let old = await recall(path);
      if (old && old.at < bypassBefore) old = null;
      let data = null;
      if (old && old.no == null) {
        try {
          data = JSON.parse(old.json);
        } catch {}
        if (data == null) old = null;
      }
      if (data != null && Date.now() - old.at < maxAge) return data;
      // With a saved answer to show, the check with Brightspace waits behind requests that have none.
      const fresh = fetcher(path, { low: bg || old != null, ticket: entry.ticket });
      let json = null;
      const savedFresh = fresh.then(
        async (d) => {
          if (WHOAMI.test(path) && d && d.Identifier != null) {
            await ready;
            if (gen !== generation) return d;
            const uid = String(d.Identifier);
            if (user.id != null && user.id !== uid) {
              forget();
              user.id = uid;
              userDirty = true;
              json = remember(path, d);
              cache.set(path, { at: Date.now(), promise: Promise.resolve(d) });
              changed();
              return d;
            }
            if (user.id !== uid) {
              user.id = uid;
              userDirty = true;
            }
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
          if (lasting(e) && gen === generation) rememberRefusal(path, e.status);
          throw e;
        }
      );
      if (!old) return savedFresh;
      const refusal = old.no;
      const oldJson = old.json;
      savedFresh.then(
        (d) => {
          if (gen !== generation || cache.get(path) !== entry) return;
          entry.promise = Promise.resolve(d);
          if (json !== oldJson) changed(path);
        },
        (e) => {
          if (forgotSelf) {
            changed();
            return;
          }
          if (gen !== generation || cache.get(path) !== entry) return;
          if (lasting(e)) {
            entry.promise = savedFresh;
            if (e.status !== refusal) changed(path);
            return;
          }
          // The saved answer no longer holds; redraw so the page shows the real outcome.
          saved.delete(path);
          persist(path);
          cache.delete(path);
          changed(path);
        }
      );
      if (refusal != null) throw new ApiError(refusal, path);
      return data;
    })();
    cache.set(path, entry);
    entry.promise.catch((e) => {
      if (!lasting(e) && cache.get(path) === entry) cache.delete(path);
    });
    return entry.promise;
  }

  // The site's API versions: known from an earlier page (checked again for the next one, behind
  // everything else, once a day), else asked for.
  function getVersions() {
    if (!versions) {
      versions = (async () => {
        const good = (v) => Boolean(v && v.lp && v.le);
        // localStorage, so boot.js and this answer without waiting (Brightspace's pages can see it,
        // but these are Brightspace's own version numbers).
        const keep = (v) => {
          try {
            localStorage.setItem('bsx.versions', JSON.stringify({ ...v, at: Date.now() }));
          } catch {}
          return v;
        };
        const ask = async (bg) => {
          const list = await get('/d2l/api/versions/', raw, bg);
          const latest = (code) => list.find((p) => p.ProductCode === code)?.LatestVersion;
          const found = { lp: latest('lp'), le: latest('le') };
          if (!good(found)) throw new Error('Brightspace did not report its lp and le API versions');
          setSiteFact('versions', found);
          return found;
        };
        try {
          const near = JSON.parse(localStorage.getItem('bsx.versions'));
          if (good(near)) {
            if (!(Date.now() - near.at < DAY)) ask(true).then(keep).catch(() => {}); // for the next page
            return { lp: near.lp, le: near.le };
          }
        } catch {}
        const known = await siteFact('versions');
        if (good(known)) {
          ask(true).then(keep).catch(() => {});
          return keep(known);
        }
        return keep(await ask(false));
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
    const ask = async (xsrf) => {
      try {
        const res = await fetch('/d2l/lp/auth/oauth2/token', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Csrf-Token': xsrf },
          body: 'scope=*:*:*',
        });
        return res.ok ? (await res.json())?.access_token || null : null;
      } catch {
        return null;
      }
    };
    let xsrf = null;
    try {
      xsrf = localStorage.getItem('XSRF.Token');
    } catch {}
    const bearer = xsrf ? await ask(xsrf) : null;
    if (bearer) return { xsrf, bearer };
    // None kept, or one from an earlier sign-in (Brightspace's own pages, which renew it, are not
    // loaded under the wrapper): ask for the current one, as those pages do.
    let current = null;
    try {
      const r = await fetch('/d2l/lp/auth/xsrf-tokens', { credentials: 'same-origin' });
      if (r.ok) current = (await r.json())?.referrerToken || null;
    } catch {}
    if (!current || current === xsrf) return { xsrf, bearer: null };
    return { xsrf: current, bearer: await ask(current) };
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
  const keep = (key, fetcher, opts) => get(`keep:${key}`, () => fetcher(), false, opts);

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
      keep: (key, fetcher, opts) => get(`keep:${key}`, () => fetcher(), true, opts),
      siteFact, setSiteFact,
      send: () => Promise.reject(new Error('Background requests do not write')),
      clear: () => {},
    };
  })();

  return { ApiError, lp, le, lpPath, lePath, lpBookmarked, leObjects, page, send, keep, clear, forget, onChange, busy, prune, noteFirst, siteFact, setSiteFact, background };
})();
