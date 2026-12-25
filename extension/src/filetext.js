// Text inside course files, for search: PDFs (their text, or OCR when scanned) and images (OCR).
// The reading happens in a hidden extension page (ocr/ocr.html), where pdf.js and Tesseract can
// run; this side downloads each file with the student's own session and posts the bytes there.
// Text is kept in extension storage on this computer, keyed by the file's last change, so each
// file is read once. Nothing is sent anywhere else.
BSX.filetext = (() => {
  const api = globalThis.browser || globalThis.chrome;
  const store = api?.storage?.local;
  const KEY = `bsxText:${globalThis.location?.host || ''}`;
  const MAX_BYTES = 30e6; // larger files are skipped: too slow to download and read
  const MAX_CHARS = 100e3; // text kept per file
  const MAX_TOTAL = 20e6; // characters kept in all; the least recently read files go first
  const TIMEOUT = 3 * 60e3; // one file, OCR included
  const LOAD_TIMEOUT = 15e3; // reader iframe load + MessageChannel handshake
  const DOWNLOAD_TIMEOUT = 60e3; // single file download
  const IMAGE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
  const err = (msg, props) => Object.assign(new Error(msg), props);

  // 'pdf', 'image' or null, from the file's path (or title if the path has no extension).
  function kindOf(item) {
    if (!item) return null;
    const urlPath = String(item.url || '').split(/[?#]/)[0];
    const ext = (urlPath.match(/\.([a-z0-9]+)$/i) || String(item.title || '').trim().match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
    if (ext === 'pdf') return { kind: 'pdf', mime: 'application/pdf' };
    if (IMAGE[ext]) return { kind: 'image', mime: IMAGE[ext] };
    return null;
  }
  // A changed file gets a new key, so it is read again.
  const keyOf = (course, item) => `${course}:${item.id}:${item.updated_at || ''}`;

  let gen = 0;
  let resetGen = 0;
  const activeAborts = new Set();

  let saved = new Map(); // key -> { at, text, ocr }
  // Read when a search first needs it, not on every page: it can be many megabytes.
  let loading = null;
  const load = () => (loading ||= (async () => {
    try {
      const v = (await store?.get(KEY))?.[KEY];
      if (resetGen !== 0) return;
      if (v && typeof v === 'object') for (const [k, e] of Object.entries(v)) if (e && typeof e.text === 'string') saved.set(k, e);
    } catch {}
  })());

  const isQuotaError = (e) => e?.name === 'QuotaExceededError' || /QuotaExceeded|QUOTA_BYTES|quota/i.test(String(e?.message || e));
  function snapshot() {
    const out = {};
    let total = 0;
    for (const [k, e] of [...saved.entries()].sort((a, b) => b[1].at - a[1].at)) {
      if ((total += e.text.length) > MAX_TOTAL) break;
      out[k] = e;
    }
    return out;
  }
  async function flush(myReset) {
    if (!store || myReset !== resetGen) return;
    try {
      await store.set({ [KEY]: snapshot() });
    } catch (e) {
      if (!isQuotaError(e) || myReset !== resetGen || saved.size === 0) return;
      const oldest = [...saved.entries()].sort((a, b) => a[1].at - b[1].at);
      const drop = Math.max(1, Math.ceil(oldest.length * 0.25));
      for (let i = 0; i < drop; i++) saved.delete(oldest[i][0]);
      if (myReset !== resetGen) return;
      try {
        await store.set({ [KEY]: snapshot() });
      } catch {}
    }
  }
  let saveTimer = null;
  let saveAt = 0;
  function write(myReset = resetGen) {
    clearTimeout(saveTimer);
    saveTimer = null;
    saveAt = 0;
    flush(myReset);
  }
  // Writes all kept text (up to MAX_TOTAL characters) in one go, so while files are being read
  // a write happens at most every `delay` ms instead of after each file.
  function persist(delay = 1000) {
    const myReset = resetGen;
    if (saveTimer && saveAt <= Date.now() + delay) return; // a write due sooner saves this change too
    clearTimeout(saveTimer);
    saveAt = Date.now() + delay;
    saveTimer = setTimeout(() => write(myReset), delay);
  }
  // Leaving the page: write what is waiting now, so text read in the last few seconds is kept.
  if (typeof addEventListener === 'function') addEventListener('pagehide', () => saveTimer && write());
  function remember(course, item, entry) {
    const prefix = `${course}:${item.id}:`;
    for (const k of saved.keys()) if (k.startsWith(prefix)) saved.delete(k); // older versions of the file
    saved.set(keyOf(course, item), { at: Date.now(), ...entry });
    persist(10e3);
  }

  // ---- the reader frame ----------------------------------------------------------
  const src = api?.runtime?.getURL ? api.runtime.getURL('ocr/ocr.html') : '/ext/ocr/ocr.html';
  const origin = new URL(src, location.href).origin;
  let frame = null;
  let port = null;
  let frameReady = null;
  let framePending = null; // { resolve, reject, timer } while handshake is in flight
  const waiting = new Map(); // id -> { done, fail, timer }
  let nextId = 1;

  function destroyFrame() {
    if (port) {
      port.onmessage = null;
      try { port.postMessage({ type: 'bsx-close' }); } catch {}
      try { port.close(); } catch {}
      port = null;
    }
    if (frame) {
      frame.onload = null;
      frame.onerror = null;
      try { frame.remove(); } catch {}
      frame = null;
    }
    frameReady = null;
  }
  function failReader(f, error) {
    if (f && f !== frame) return;
    const p = framePending;
    framePending = null;
    if (p) clearTimeout(p.timer);
    destroyFrame();
    if (p) p.reject(error);
  }
  function handlePortMessage(myPort, ev) {
    if (myPort !== port || !ev.data) return;
    const m = ev.data;
    if (m.type === 'bsx-ready') {
      if (framePending) {
        const p = framePending;
        framePending = null;
        clearTimeout(p.timer);
        p.resolve();
      }
      return;
    }
    if (m.type !== 'bsx-text' || !waiting.has(m.id)) return;
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    clearTimeout(w.timer);
    if (m.error) w.fail(new Error(m.error));
    else w.done({ text: String(m.text || ''), ocr: Boolean(m.ocr), partial: Boolean(m.partial) });
  }
  function reader(myGen) {
    if (myGen !== gen) return Promise.reject(err('Cancelled.', { cancelled: true }));
    if (!frame) {
      const f = document.createElement('iframe');
      f.title = 'File text reader';
      f.setAttribute('aria-hidden', 'true');
      f.tabIndex = -1;
      f.style.cssText = 'position:fixed;width:1px;height:1px;left:-10px;top:-10px;border:0;opacity:0;pointer-events:none';
      frame = f;
      frameReady = new Promise((resolve, reject) => {
        const timer = setTimeout(() => failReader(f, err('File text reader took too long to load.', { transient: true })), LOAD_TIMEOUT);
        framePending = { resolve, reject, timer };
      });
      f.onload = () => {
        if (myGen !== gen || f !== frame || !f.contentWindow || port) return;
        try {
          const channel = new MessageChannel();
          const p = channel.port1;
          port = p;
          p.onmessage = (ev) => handlePortMessage(p, ev);
          f.contentWindow.postMessage({ type: 'bsx-init' }, origin, [channel.port2]);
        } catch {
          failReader(f, err('Could not start file text reader.', { transient: true }));
        }
      };
      f.onerror = () => failReader(f, err('Could not load file text reader.', { transient: true }));
      f.src = src;
      document.documentElement.append(f);
    }
    return frameReady;
  }
  async function read(bytes, kind, mime, myGen) {
    if (myGen !== gen) throw err('Cancelled.', { cancelled: true });
    await reader(myGen);
    if (myGen !== gen || !port) throw err('Cancelled.', { cancelled: true });
    const id = nextId++;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        fail(err('Reading the file took too long.', { transient: true }));
      }, TIMEOUT);
      waiting.set(id, { done, fail, timer });
      try {
        port.postMessage({ type: 'bsx-text', id, kind, mime, bytes }, [bytes]);
      } catch (e) {
        waiting.delete(id);
        clearTimeout(timer);
        fail(err(String(e?.message || e), { transient: true }));
      }
    });
  }

  async function download(url, myGen) {
    if (myGen !== gen) throw err('Cancelled.', { cancelled: true });
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    if (ac) activeAborts.add(ac);
    let timedOut = false;
    const timer = ac ? setTimeout(() => { timedOut = true; ac.abort(); }, DOWNLOAD_TIMEOUT) : null;
    try {
      const res = await fetch(url, ac ? { credentials: 'same-origin', signal: ac.signal } : { credentials: 'same-origin' });
      if (/\/d2l\/login/i.test(res.url || '') || res.status === 401) {
        throw err('Brightspace session expired (signed out).', { transient: true, signedOut: true });
      }
      if (res.status === 403 || res.status === 429 || res.status >= 500) {
        throw err(`Brightspace answered ${res.status}.`, { transient: true });
      }
      if (!res.ok) throw new Error(`Brightspace answered ${res.status}.`);
      const type = res.headers?.get?.('content-type') || '';
      if (/text\/html/i.test(type)) {
        throw err('Brightspace sent a page instead of the file (signed out?).', { transient: true, signedOut: true });
      }
      const size = Number(res.headers?.get?.('content-length'));
      if (size > MAX_BYTES) throw new Error('Too large to read.');
      const bytes = await res.arrayBuffer();
      if (myGen !== gen) throw err('Cancelled.', { cancelled: true });
      if (bytes.byteLength > MAX_BYTES) throw new Error('Too large to read.');
      return bytes;
    } catch (e) {
      if (myGen !== gen) throw err('Cancelled.', { cancelled: true });
      if (timedOut) throw err('Downloading the file took too long.', { transient: true });
      if (e?.name === 'AbortError') throw err('Cancelled.', { cancelled: true });
      if (e instanceof TypeError || e?.name === 'TypeError') throw err(e.message || 'Network error.', { transient: true });
      throw e;
    } finally {
      clearTimeout(timer);
      if (ac) activeAborts.delete(ac);
    }
  }

  // ---- for search ------------------------------------------------------------------
  // The kept text of a file, or null when it has not been read (yet).
  const textOf = (course, item) => saved.get(keyOf(course, item))?.text ?? null;

  // Reads every listed file that has no kept text yet, one at a time. `files` is
  // [{ course, item }]; onEach(course, item, text) is called as each one is done (text is '' for
  // a file that could not be read; it is not tried again until it changes).
  let running = null;
  async function index(files, { onEach = () => {}, onProgress = () => {} } = {}) {
    const myGen = gen;
    await load();
    if (myGen !== gen) return;
    const todo = files.filter(({ course, item }) => kindOf(item) && item.file_url && !saved.has(keyOf(course, item)));
    while (running) {
      await running.catch(() => {}); // one indexing run at a time
      if (myGen !== gen) return;
    }
    let run;
    let done = false;
    run = (async () => {
      // The next file downloads while this one is read (OCR is slow), so the two overlap.
      let ahead = null; // { item, bytes: Promise }
      const fetchAhead = (i) => {
        const next = todo[i];
        if (!next || myGen !== gen || saved.has(keyOf(next.course, next.item))) return null;
        const bytes = download(next.item.file_url, myGen);
        bytes.catch(() => {}); // handled when its turn comes (or dropped if the run stops)
        return { item: next.item, bytes };
      };
      let wroteAny = false;
      try {
        let n = 0;
        for (const [i, { course, item }] of todo.entries()) {
          if (myGen !== gen) return;
          onProgress(n++, todo.length, item);
          if (myGen !== gen) return;
          const pending = ahead && ahead.item === item ? ahead.bytes : null;
          ahead = null;
          const existing = saved.get(keyOf(course, item));
          if (existing) {
            if (myGen === gen) onEach(course, item, existing.text);
            continue; // read meanwhile by another run
          }
          const { kind, mime } = kindOf(item);
          let entry;
          try {
            const bytesP = pending || download(item.file_url, myGen);
            ahead = fetchAhead(i + 1);
            const bytes = await bytesP;
            if (myGen !== gen) return;
            const r = await read(bytes, kind, mime, myGen);
            if (myGen !== gen) return;
            entry = { text: r.text.slice(0, MAX_CHARS), ocr: r.ocr };
          } catch (e) {
            if (myGen !== gen || e?.cancelled) return;
            if (e?.signedOut || /signed out/i.test(e?.message || '')) throw e;
            if (e?.transient) continue;
            entry = { text: '', failed: String(e?.message || e).slice(0, 200) };
          }
          if (myGen !== gen) return;
          remember(course, item, entry);
          wroteAny = true;
          if (myGen !== gen) return;
          onEach(course, item, entry.text);
        }
        if (myGen !== gen) return;
        onProgress(todo.length, todo.length, null);
      } finally {
        if (wroteAny && myGen === gen) persist(1000); // save what was read soon after the run, not up to 10 s later
        done = true;
        if (running === run) running = null;
      }
    })();
    if (!done) running = run;
    return run;
  }

  // How many of these files can be read, and how many still need reading.
  async function status(files) {
    await load();
    const readable = files.filter(({ item }) => kindOf(item) && item.file_url);
    return { readable: readable.length, todo: readable.filter(({ course, item }) => !saved.has(keyOf(course, item))).length };
  }

  // Cancel any in-flight download or read and tear down the reader iframe.
  function stop() {
    gen++;
    for (const ac of activeAborts) {
      try { ac.abort(); } catch {}
    }
    activeAborts.clear();
    for (const w of waiting.values()) {
      clearTimeout(w.timer);
      w.fail(err('Cancelled.', { cancelled: true }));
    }
    waiting.clear();
    failReader(null, err('Cancelled.', { cancelled: true }));
  }

  // Signed out, or the student turned the feature off: drop all kept text.
  function forget() {
    resetGen++;
    stop();
    saved = new Map();
    clearTimeout(saveTimer);
    saveTimer = null;
    saveAt = 0;
    if (store) {
      try {
        Promise.resolve(store.set({ [KEY]: {} })).catch(() => {});
      } catch {}
    }
  }

  return { kindOf, textOf, index, status, stop, forget, get ready() { return load(); } };
})();
