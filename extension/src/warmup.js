// Preloading: once the first page is drawn and the browser is idle, read every current
// course's pages in the background (home, announcements, modules, assignments with each one's
// submission or attempt state, grades, syllabus, people), so opening any of them later shows at
// once from the saved answers, even on a first visit or right after Refresh.
// The reads go through a second copy of data.js built on client.background: same cache and
// saved answers, but every request waits behind the page being opened (see client.js).
globalThis.BSX = globalThis.BSX || {};

BSX.warmup = (() => {
  const { client, ui } = BSX;
  if (!client || !ui || !BSX.makeData) return null; // no wrapper here (a frame, a raw page)
  const store = (globalThis.browser || globalThis.chrome)?.storage?.local;
  const KEY = `bsxWarm:${globalThis.location?.host || ''}`;
  // A full preload is repeated at most this often (saved answers stay for a week; pages
  // check them against Brightspace when opened). Refresh always preloads again.
  const AGAIN = 30 * 60 * 1000;
  let data = null;
  let run = 0;
  let started = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const idle = () =>
    new Promise((resolve) => (globalThis.requestIdleCallback ? requestIdleCallback(() => resolve(), { timeout: 3000 }) : setTimeout(resolve, 500)));
  // Wait while the page being shown still has requests waiting.
  async function quiet(my) {
    while (my === run && client.busy()) await sleep(250);
    if (my === run) await idle();
  }
  const fatal = (e) => e instanceof client.ApiError && (e.status === 401 || e.status === 429);

  async function lastDone() {
    try {
      const v = (await store?.get(KEY))?.[KEY];
      return typeof v === 'number' ? v : 0;
    } catch {
      return 0;
    }
  }
  function markDone() {
    try {
      Promise.resolve(store?.set({ [KEY]: Date.now() })).catch(() => {});
    } catch {}
  }

  // Everything a course's pages ask for. Throws on signed-out or throttled answers.
  async function course(d, ou) {
    // The lists that lead to more requests come first, then what they lead to (some of it leads
    // further still: a discussion's posts), then the course's other pages.
    const work = await d.assignments(ou).catch((e) => {
      if (fatal(e)) throw e;
      return [];
    });
    // Longest chains first, as the queue is first come, first served: a quiz's attempts can lead
    // to its summary page (a slow HTML page) where attempts are refused, then discussion
    // posts, then submissions; then the course's pages, the ones read from HTML first.
    const of = (kind, ok) => work.filter((a) => a.kind === kind && ok(a));
    const reads = [
      ...of('quiz', (a) => !a.grade).map((a) => d.quizAttempts(ou, a.source_id)),
      ...of('discussion', (a) => a.due_at && !a.grade).map((a) => d.discussion(ou, a.source_id)),
      ...of('assignment', () => true).map((a) => d.submission(ou, a.source_id)),
      d.homeLinks(ou), d.grades(ou), d.announcements(ou), d.modules(ou), d.assignmentGroups(ou), d.syllabus(ou), d.syllabusLink(ou), d.notificationsLink(ou), d.courseTools(ou), d.people(ou),
    ];
    const out = await Promise.allSettled(reads);
    const bad = out.find((r) => r.status === 'rejected' && fatal(r.reason));
    if (bad) throw bad.reason;
  }

  async function go(my, force) {
    if (ui.settings.preload === false) return;
    if (globalThis.navigator?.connection?.saveData) return; // the browser asked for less data
    if (!force && Date.now() - (await lastDone()) < AGAIN) return;
    await quiet(my);
    if (my !== run) return;
    data = data || BSX.makeData(client.background);
    let courses;
    try {
      courses = ui.focusCourses(await BSX.data.courses());
    } catch {
      return;
    }
    // Every course at once: the request queue decides the order, and the page being opened
    // always goes first (client.js), so there is no need to take courses one by one.
    let stopped = false;
    await Promise.all(courses.map((c) => course(data, c.id).catch((e) => {
      if (fatal(e)) stopped = true; // signed out or throttled: try again on the next page load
    })));
    if (my === run && !stopped && ui.settings.preload !== false) markDone();
  }

  // Called after each page is drawn: preloads once per page load. { force: true } (Refresh,
  // or switching it on) starts again regardless.
  function start({ force = false } = {}) {
    if (started && !force) return;
    started = true;
    const my = ++run;
    go(my, force).catch(() => {});
  }
  function stop() {
    run++;
  }
  return { start, stop, KEY };
})();
