// Optional reader for Gradescope, where some courses keep work that never appears in
// Brightspace. Off unless the student switches it on. Read-only: it asks the background
// script to GET two kinds of page with the student's own Gradescope session (the one a
// course's Gradescope link in Brightspace creates) and reads the tables on them.
//
// Page structure, as used by the public gradescope-api project:
//   /account        div#account-show > .courseList > .courseList--term, then <a href="/courses/ID">
//                   with h3.courseBox--shortname and div.courseBox--name
//   /courses/ID     tr[role=row]: th = name (a[href] once submitted, or
//                   button.js-submitAssignment[data-assignment-id]), td = "8.0 / 10.0" or a status,
//                   td = time.submissionTimeChart--releaseDate / --dueDate [datetime]
BSX.gradescope = (() => {
  const ORIGIN = 'https://www.gradescope.com';
  const TTL = 5 * 60 * 1000;
  const cache = new Map();
  const accountCourses = new WeakMap(); // /account answer -> its courses
  const runtime = (globalThis.browser || globalThis.chrome)?.runtime;

  const signedOut = (res) => {
    if (!res) return false;
    if (res.status === 401) return true;
    try {
      const u = new URL(res.url);
      if (!/^(?:[^.]+\.)?gradescope\.com$/i.test(u.hostname)) return true;
      if (u.pathname === '/' || /^\/(login|saml|sso|auth|users\/sign_in)/i.test(u.pathname)) return true;
    } catch {}
    return false;
  };

  function page(path) {
    const hit = cache.get(path);
    if (hit && Date.now() - hit.at < TTL) return hit.promise;
    let entry;
    const promise = (async () => {
      if (!runtime || !runtime.sendMessage) throw new Error('Gradescope reading is not available here.');
      const res = await runtime.sendMessage({ type: 'bsx-gradescope', path });
      if (res && res.error === 'permission') throw Object.assign(new Error('Gradescope access is not allowed yet.'), { code: 'permission' });
      if (!res || res.error) throw new Error((res && res.error) || 'No answer from the extension.');
      if (signedOut(res)) {
        if (cache.get(path) === entry) cache.delete(path);
        return res;
      }
      if (res.status >= 400 || (typeof res.status === 'number' && (res.status < 200 || res.status >= 300))) {
        throw Object.assign(new Error(`Gradescope returned ${res.status}`), { code: 'http', status: res.status });
      }
      return res; // { status, url, html }
    })();
    entry = { at: Date.now(), promise };
    cache.set(path, entry);
    promise.catch(() => { if (cache.get(path) === entry) cache.delete(path); });
    return promise;
  }

  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const parse = (html) => new DOMParser().parseFromString(html, 'text/html');

  // "2026-11-16 23:59:00 -0500" -> ISO. Anything else is handed to Date.parse.
  function toIso(s) {
    if (!s) return null;
    const m = String(s).trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)\s*(Z|[+-]\d{2}):?(\d{2})?$/);
    const t = Date.parse(m ? `${m[1]}T${m[2]}${m[3] === 'Z' ? 'Z' : `${m[3]}:${m[4] || '00'}`}` : s);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }

  function parseCourses(html) {
    const doc = parse(html);
    const out = [];
    for (const a of doc.querySelectorAll('#account-show a[href^="/courses/"]')) {
      const id = (a.getAttribute('href').match(/^\/courses\/(\d+)/) || [])[1];
      const short = text(a.querySelector('.courseBox--shortname'));
      if (id && short) out.push({ id, short_name: short, name: text(a.querySelector('.courseBox--name')) });
    }
    return out;
  }

  function parseAssignments(html, courseId) {
    const doc = parse(html);
    const out = [];
    for (const row of doc.querySelectorAll('tr[role="row"]')) {
      const head = row.querySelector('th');
      const cells = row.querySelectorAll('td');
      if (!head || !cells.length) continue; // the header row has no td; the tail row has no th
      const link = head.querySelector('a[href]');
      const button = head.querySelector('button.js-submitAssignment');
      const name = text(head);
      if (!name) continue;
      const href = link ? link.getAttribute('href') : '';
      const id = (href.match(/\/assignments\/(\d+)/) || [])[1] || (button && button.getAttribute('data-assignment-id')) || name;
      const status = text(cells[0]);
      const points = status.match(/^\s*(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(?!(?:\d|\.\d|\s*\/))/);
      const due = cells[1] ? cells[1].querySelectorAll('.submissionTimeChart--dueDate') : [];
      out.push({
        id: String(id),
        name,
        status: points ? 'Graded' : status,
        score: points ? Number(points[1]) : null,
        max: points ? Number(points[2]) : null,
        due_at: toIso(due[0] && due[0].getAttribute('datetime')),
        late_due_at: toIso(due[1] && due[1].getAttribute('datetime')),
        url: href && href.startsWith('/') ? ORIGIN + href : `${ORIGIN}/courses/${courseId}`,
      });
    }
    return out;
  }

  // Subject and number, e.g. "MATH201" from "wl.202710.MATH.20100.102" or "MATH 20100".
  const TERM_WORDS = new Set(['FA', 'FALL', 'SP', 'SPR', 'SU', 'SUM', 'WI', 'WIN', 'TERM', 'SEM', 'FY', 'AY', 'YR', 'SEC', 'CRN']);
  const subjectKey = (s) => {
    const str = String(s || '').toUpperCase();
    for (const m of str.matchAll(/(?<![A-Z0-9])([A-Z]{2,5})[\s._-]?(\d{2,5})([A-Z])?(?![A-Z0-9])/g)) {
      if (TERM_WORDS.has(m[1])) continue;
      let num = m[2];
      if (num.length === 5 && num.endsWith('00')) num = num.slice(0, 3);
      return m[1] + num + (m[3] || '');
    }
    return null;
  };

  // The Gradescope course that belongs to a Brightspace course: same short name as the
  // course code, or failing that the same subject and number (newest term listed first).
  function match(course, gsCourses) {
    const code = String(course.course_code || '').toLowerCase();
    const exact = gsCourses.find((g) => g.short_name.toLowerCase() === code);
    if (exact) return exact;
    const key = subjectKey(course.course_code) || subjectKey(course.name);
    return (key && gsCourses.find((g) => subjectKey(g.short_name) === key || subjectKey(g.name) === key)) || null;
  }

  // Work for one Brightspace course. state: ok | signed_out | no_match | no_permission | error
  async function forCourse(course) {
    try {
      return await readCourse(course);
    } catch (e) {
      if (e && e.code === 'permission') return { state: 'no_permission', items: [] };
      if (e && e.code === 'http') return { state: 'error', items: [] };
      throw e;
    }
  }

  async function readCourse(course) {
    const account = await page('/account');
    if (signedOut(account)) return { state: 'signed_out', items: [] };
    // Every course reads the same account page: it is parsed once per fetch.
    if (!accountCourses.has(account)) accountCourses.set(account, parseCourses(account.html));
    const gs = match(course, accountCourses.get(account));
    if (!gs) return { state: 'no_match', items: [] };
    const res = await page(`/courses/${gs.id}`);
    if (signedOut(res)) return { state: 'signed_out', items: [] };
    const items = parseAssignments(res.html, gs.id).map((a, n) => {
      const submitted = a.score != null || (!/\b(no submission|not submitted|not graded|unsubmitted|unlinked)\b/i.test(a.status) && /\b(submitted|graded|late)\b/i.test(a.status));
      return {
        kind: 'external',
        source: 'Gradescope',
        source_id: `gs-${gs.id}-${a.id}`,
        course_id: course.id,
        name: a.name,
        due_at: a.due_at,
        late_due_at: a.late_due_at,
        points_possible: a.max,
        grade: a.score != null ? { score: a.score, points_possible: a.max, displayed: '', comment: '', graded_at: null } : null,
        submitted,
        status: a.status || 'No Submission',
        order: [0, n], // the order of Gradescope's own table
        html_url: a.url,
      };
    });
    return { state: 'ok', items, course_url: `${ORIGIN}/courses/${gs.id}` };
  }

  // Items across several courses; courses without a match contribute nothing.
  async function forCourses(courses) {
    const results = await Promise.all(courses.map((c) => forCourse(c).catch(() => ({ state: 'error', items: [] }))));
    return results.flatMap((r) => r.items);
  }

  return { forCourse, forCourses, parseCourses, parseAssignments, toIso, match, subjectKey, clear: () => cache.clear() };
})();
