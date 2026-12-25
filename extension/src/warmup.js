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
    // Read last: topics without a due date (the Discussions page's unread counts) and graded quizzes
    // (their own page's attempt count).
    const later = [];
    const done = await Promise.allSettled([
      // Each piece of work's own state as soon as the list it is in has arrived.
      d.eachWork(ou, async (a) => {
        if (a.kind === 'quiz' && !a.grade) await d.quizAttempts(ou, a.source_id);
        else if (a.kind === 'quiz') later.push(a);
        else if (a.kind === 'discussion' && a.due_at) await d.discussion(ou, a.source_id);
        else if (a.kind === 'discussion') later.push(a);
        else if (a.kind === 'assignment') await d.submission(ou, a.source_id);
      }),
      // The pages read from HTML first: Brightspace takes several times as long over those.
      d.homeLinks(ou), d.grades(ou).then((g) => d.gradeScheme(ou, g.scheme_id)), d.announcements(ou), d.modules(ou), d.assignmentGroups(ou), d.syllabus(ou), d.syllabusLink(ou), d.notificationsLink(ou), d.courseTools(ou), d.people(ou),
    ]);
    done.push(...await Promise.allSettled(later.map((a) => (a.kind === 'quiz' ? d.quizAttempts(ou, a.source_id) : d.discussion(ou, a.source_id)))));
    const bad = done.find((r) => r.status === 'rejected' && fatal(r.reason));
    if (bad) throw bad.reason;
  }
  // A month of the calendar, as the Calendar page asks for it.
  const month = (d, courses, year, m) => {
    const off = new Set(ui.settings.calHidden || []);
    const [from, to] = ui.monthGrid(year, m);
    return d.calendar(ui.shownCourses(courses).filter((c) => !off.has(c.id)).map((c) => c.id), from.getTime(), to.getTime());
  };
  const allowed = () => ui.settings.preload !== false && !globalThis.navigator?.connection?.saveData; // saveData: the browser asked for less data
  const reader = () => (data = data || BSX.makeData(client.background));

  async function go(my, force) {
    if (!allowed()) return;
    if (!force && Date.now() - (await lastDone()) < AGAIN) return;
    await quiet(my);
    if (my !== run) return;
    reader();
    let all;
    let courses;
    try {
      all = await BSX.data.courses();
      courses = ui.focusCourses(all);
    } catch {
      return;
    }
    // Every course at once: the request queue decides the order, and the page being opened
    // always goes first (client.js), so there is no need to take courses one by one.
    let stopped = false;
    const now = new Date();
    const extra = [
      () => (ui.monthGrid ? month(data, all, now.getFullYear(), now.getMonth()) : null),
      () => data.groups(all),
      () => data.overdue(),
    ];
    await Promise.all([...courses.map((c) => () => course(data, c.id)), ...extra].map((read) => Promise.resolve().then(read).catch((e) => {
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
  // The months before and after the one on screen.
  function months(year, m) {
    if (!allowed()) return;
    BSX.data.courses()
      .then((all) => idle().then(() => Promise.all([month(reader(), all, year, m - 1), month(reader(), all, year, m + 1)])))
      .catch(() => {});
  }
  // Housekeeping for the saved answers, once the page has long been drawn (at most once a day).
  if (client.prune) setTimeout(() => idle().then(client.prune), 20000);
  return { start, stop, months, KEY };
})();
