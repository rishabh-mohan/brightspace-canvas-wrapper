// Runs first, before anything on the Brightspace page: decides whether the wrapper covers this
// page, and if so stops Brightspace's own page from loading underneath. Nobody sees that page, but
// its scripts would share the main thread and the network with the wrapper and hold both up.
// Showing the original page (the Brightspace button) loads it again: see `stopped` in ui-core.js.
globalThis.BSX = globalThis.BSX || {};

BSX.boot = (() => {
  // Never inside a frame. (BSX_DEV_FRAME is set only by the dev server's phone-width preview;
  // extension scripts run in their own world and never see it.)
  if (window.top !== window && !globalThis.BSX_DEV_FRAME) return null;

  // Which Brightspace page is this, and which wrapper page stands in for it?
  function detectEntry(p, search) {
    const ou = Number(new URLSearchParams(search).get('ou')) || null;
    let m = p.match(/^\/d2l\/home(?:\/(\d+))?\/?$/);
    if (m) return { kind: 'home', id: m[1] ? Number(m[1]) : null };
    if (/^\/d2l\/lms\/grades\/my_grades\/main\.d2l$/i.test(p)) return { kind: 'grades', id: ou };
    if (/^\/d2l\/lms\/dropbox\/(user\/folders_list|dropbox)\.d2l$/i.test(p)) return { kind: 'assignments', id: ou };
    if (/^\/d2l\/lms\/news\/main\.d2l$/i.test(p)) return { kind: 'announcements', id: ou };
    if (/^\/d2l\/lms\/quizzing\/user\/quizzes_list\.d2l$/i.test(p)) return { kind: 'quizzes', id: ou };
    if (/^\/d2l\/lms\/classlist\/classlist\.d2l$/i.test(p)) return { kind: 'people', id: ou };
    m = p.match(/^\/d2l\/le\/content\/(\d+)\/Home\/?$/i) || p.match(/^\/d2l\/le\/lessons\/(\d+)\/?$/i); // classic and newer Content
    if (m) return { kind: 'modules', id: Number(m[1]) };
    m = p.match(/^\/d2l\/le\/(\d+)\/discussions\/List\/?$/i);
    if (m) return { kind: 'discussions', id: Number(m[1]) };
    return null;
  }

  // Every other Brightspace page opens inside the wrapper, in a frame under Canvas's
  // navigation (see the "open" view). Sign-in pages, quiz pages (opened in their own tab,
  // see QUIZ_PAGE), and a page the student asked to see without the wrapper are left as they are.
  const RAW = /^\/d2l\/(login|logout|lp\/auth\/|api\/|lms\/quizzing\/user\/attempt\/)/i;
  // Brightspace's pages for taking a quiz (the summary with Start Quiz, and the attempt itself)
  // open in a new tab, so a timed attempt never shares a tab with the wrapper.
  const QUIZ_PAGE = /^\/d2l\/lms\/quizzing\/user\/(quiz_summary\.d2l|attempt\/)/i;
  const OFF = '#brightspace';
  let here = location.pathname + location.search;
  let entry = detectEntry(location.pathname, location.search);
  // Switched off with the Brightspace button: this tab stays on plain Brightspace, page after
  // page, until the student picks "Canvas view" again.
  let offMode = false;
  try {
    offMode = sessionStorage.getItem('bsx.off') === '1';
  } catch {}
  if (offMode && entry && location.hash !== OFF) history.replaceState(null, '', `${here}${OFF}`);

  const isHtml = document.contentType === 'text/html';
  let leaving = false; // on the way to the wrapper's own address
  if (!entry && location.pathname.startsWith('/d2l/') && !RAW.test(location.pathname) && !QUIZ_PAGE.test(location.pathname) && !offMode && location.hash !== OFF) {
    // Take the wrapper's own address, with this page in its frame. (A browser will not load a
    // frame at the same address as the page around it.) Changing the address in place saves
    // loading Brightspace's home page just to cover it; where that is not possible (a picture or
    // a text file, a page in a sandbox) the wrapper's address is loaded instead.
    const target = `/d2l/home#/open?u=${encodeURIComponent(here)}`;
    try {
      if (!isHtml) throw new Error('not a page');
      history.replaceState(null, '', target);
      here = location.pathname + location.search;
      entry = detectEntry(location.pathname, location.search);
    } catch {
      leaving = true;
      location.replace(target);
    }
  }

  let stopped = false;
  // (The dev server's pages carry the wrapper's scripts themselves, so they cannot be stopped.)
  if (entry && isHtml && location.hash !== OFF && !globalThis.BSX_DEV_PAGE) {
    // An empty page of the wrapper's own takes the place of Brightspace's, whose scripts then never
    // run; stop() ends the downloads already begun. In this order: stopping first leaves a page
    // without a body, and browsers draw nothing until there is one. Phones lay a page out at its
    // real width only when it says so, hence the viewport tag. Firefox does not let extensions open
    // the document, but there stopping first is fine, and a body can be added by hand.
    try {
      if (typeof cloneInto === 'function') { // a helper only Firefox gives content scripts
        window.stop();
        const html = document.documentElement || document.appendChild(document.createElement('html'));
        if (!document.head) html.append(document.createElement('head'));
        if (!document.body) html.append(document.createElement('body'));
        if (!document.querySelector('meta[name="viewport"]')) {
          const meta = document.createElement('meta');
          meta.name = 'viewport';
          meta.content = 'width=device-width, initial-scale=1';
          document.head.append(meta);
        }
      } else {
        document.open();
        document.write('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>');
        document.close();
        window.stop();
      }
      stopped = true;
    } catch {} // not possible here: Brightspace's page loads underneath, as it used to
  }
  // What every first page needs, asked for now so it arrives while the other scripts are still being
  // read: the preferences, what client.js and the smaller scripts start from, and the saved answers
  // this same address was drawn from last time (one read, so the page can be drawn whole at once).
  const api = globalThis.browser || globalThis.chrome;
  const FIRST = 'bsx.first'; // { address: the API addresses it was drawn from }, written by client.js
  const address = here + (location.hash === '#/' ? '' : location.hash);
  const EARLY = [`bsxSeen:${location.host}`, `bsxRead:${location.host}`, 'bsxNotify', 'bsxRemind'];
  const early = {
    stored: null, FIRST, address,
    known: false, // the answers this page was drawn from last time are part of the read
    // One stored value, from the early read when it was part of it.
    value: async (key) => {
      const v = early.stored && EARLY.includes(key) && (await early.stored);
      return (v || (await api.storage.local.get(key)))?.[key];
    },
  };
  if (entry && location.hash !== OFF) {
    try {
      const host = location.host;
      let answers = [];
      try {
        const first = JSON.parse(localStorage.getItem(FIRST)) || {};
        early.known = Boolean(first[address]);
        answers = (first[address] || first['*'] || []).map((p) => `bsxA:${host}:${p}`);
      } catch {}
      early.stored = Promise.resolve(api.storage.local.get(['bsx', `bsxUser:${host}`, `bsxSite:${host}`, `bsxCache:${host}`, ...EARLY, ...answers])).catch(() => null);
    } catch {}
  }
  return { early, detectEntry, RAW, QUIZ_PAGE, OFF, here, entry, leaving, stopped };
})();
