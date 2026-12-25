// Data-layer test: runs client.js and data.js against a stubbed fetch. Usage: node tests/data.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ext = process.argv[2] || path.join(__dirname, '..', 'extension');
const soon = new Date(Date.now() + 2 * 864e5).toISOString();
const past = new Date(Date.now() - 2 * 864e5).toISOString();
const routes = {
  '/d2l/api/versions/': [{ ProductCode: 'lp', LatestVersion: '1.64' }, { ProductCode: 'le', LatestVersion: '1.100' }],
  '/d2l/api/lp/1.64/enrollments/myenrollments/': { PagingInfo: { Bookmark: 'b1', HasMoreItems: true }, Items: [
    { OrgUnit: { Id: 1, Type: { Code: 'Organization' }, Name: 'Org', Code: 'o' }, Access: { IsActive: true, CanAccess: true }, PinDate: null },
    { OrgUnit: { Id: 10, Type: { Code: 'Course Offering' }, Name: 'A', Code: 'a' }, Access: { IsActive: true, CanAccess: true, EndDate: null, LastAccessed: past }, PinDate: null }] },
  '/d2l/api/lp/1.64/enrollments/myenrollments/?bookmark=b1': { PagingInfo: { Bookmark: 'b2', HasMoreItems: false }, Items: [
    { OrgUnit: { Id: 11, Type: { Code: 'Course Offering' }, Name: 'B', Code: 'b' }, Access: { IsActive: true, CanAccess: true, EndDate: null, LastAccessed: past }, PinDate: past },
    { OrgUnit: { Id: 12, Type: { Code: 'Course Offering' }, Name: 'Old', Code: 'c' }, Access: { IsActive: true, CanAccess: true, EndDate: past }, PinDate: null },
    { OrgUnit: { Id: 70, Type: { Code: 'Group' }, Name: 'Team 7', Code: 'g7' }, Access: { IsActive: true, CanAccess: true }, PinDate: null },
    { OrgUnit: { Id: 71, Type: { Code: 'Group' }, Name: 'Lonely', Code: 'g8' }, Access: { IsActive: true, CanAccess: true }, PinDate: null }] },
  '/d2l/api/lp/1.64/10/groupcategories/': [{ GroupCategoryId: 3, Name: 'Projects' }],
  '/d2l/api/lp/1.64/10/groupcategories/3/groups/': [{ GroupId: 70, Name: 'Team 7', Enrollments: [42, 43] }, { GroupId: 99, Name: 'Not mine', Enrollments: [1] }],
  '/d2l/api/le/1.100/10/dropbox/folders/': [{ Id: 5, Name: 'HW1', DueDate: soon, IsHidden: false, Assessment: { ScoreDenominator: 10 }, GradeItemId: 100 }, { Id: 6, Name: 'Hidden', IsHidden: true }],
  '/d2l/api/le/1.100/11/dropbox/folders/': [{ Id: 20, Name: 'HW2', DueDate: soon, IsHidden: false }, { Id: 21, Name: 'HW3', DueDate: soon, IsHidden: false }, { Id: 22, Name: 'Draft', DueDate: soon, IsHidden: false }],
  '/d2l/api/le/1.100/11/dropbox/folders/21/submissions/mysubmissions/': [{ Status: 1, Submissions: [{ SubmissionDate: past, Files: [{ FileName: 'a.pdf' }] }] }],
  '/d2l/api/le/1.100/11/dropbox/folders/22/submissions/mysubmissions/': [{ Status: 2, Submissions: [{ SubmissionDate: past, Files: [] }] }],
  '/d2l/api/le/1.100/10/quizzes/': { Objects: [{ QuizId: 7, Name: 'Q1', DueDate: null, EndDate: past, GradeItemId: 101, IsActive: true }], Next: '/d2l/api/le/1.100/10/quizzes/?p=2' },
  '/d2l/api/le/1.100/10/quizzes/?p=2': { Objects: [{ QuizId: 8, Name: 'Q2', DueDate: null, EndDate: null, GradeItemId: null, IsActive: true }], Next: null },
  '/d2l/api/le/1.100/10/grades/values/myGradeValues/': [
    { GradeObjectIdentifier: '100', PointsNumerator: 8, PointsDenominator: 10, DisplayedGrade: '80 %', Comments: { Text: 'ok' } },
    { GradeObjectIdentifier: '101', PointsNumerator: 4, PointsDenominator: 5, DisplayedGrade: '80 %', Comments: { Text: '' } },
    { GradeObjectIdentifier: '50', PointsNumerator: 12, PointsDenominator: 15, DisplayedGrade: '80 %' }],
  '/d2l/api/le/1.100/10/grades/': [
    { Id: 100, Name: 'HW1', GradeType: 'Numeric', MaxPoints: 10, CategoryId: 50, Weight: 10, IsHidden: false },
    { Id: 101, Name: 'Q1', GradeType: 'Numeric', MaxPoints: 5, CategoryId: 50, Weight: 5, IsHidden: false },
    { Id: 102, Name: 'Final', GradeType: 'Numeric', MaxPoints: 100, CategoryId: 0, Weight: 50, IsHidden: false }],
  '/d2l/api/le/1.100/10/grades/categories/': [{ Id: 50, Name: 'Homework', Weight: 30 }],
  '/d2l/api/le/1.100/10/grades/setup/': { GradingSystem: 'Points' },
  '/d2l/api/le/1.100/overdueItems/myItems': { Objects: [{ ItemId: 1, ItemName: 'Late', OrgUnitId: 10, DueDate: past }], Next: null },
};
const calls = [];
const posts = [];
const ctx = {
  console, URL, Date, Math, JSON, Promise, Map, Set, encodeURIComponent, setTimeout, clearTimeout, Blob,
  localStorage: { getItem: (k) => (k === 'XSRF.Token' ? 'x1' : null) },
  location: { origin: 'https://x.brightspace.com', host: 'x.brightspace.com' },
  sessionStorage: { getItem: () => null, setItem() {} },
  fetch: async (p, opts = {}) => {
    calls.push(p);
    if (opts.method === 'POST') {
      posts.push({ p, opts });
      if (p === '/d2l/lp/auth/oauth2/token') return { ok: opts.headers['X-Csrf-Token'] === 'x1', json: async () => ({ access_token: 'tok' }) };
      return { ok: true, status: 200, text: async () => '{}' };
    }
    if (p.startsWith('/d2l/lms/')) return { ok: true, status: 200, url: p, text: async () => '<html><td>Attempts</td><td>Allowed - 2, Completed - 1</td><p>Due on 11/12/2026 11:59 PM</p></html>' };
    if (p.startsWith('/d2l/api/le/1.100/calendar/events/myEvents/')) {
      return { ok: true, json: async () => ({ Objects: [
        { CalendarEventId: 3, Title: 'HW1 - Available', OrgUnitId: 10, OrgUnitName: 'A', StartDateTime: past, EndDateTime: past, IsAssociatedWithEntity: true, AssociatedEntity: { AssociatedEntityType: 'Dropbox', AssociatedEntityId: 5, Link: '/x' } },
        { CalendarEventId: 1, Title: 'HW1 - Due', OrgUnitId: 10, OrgUnitName: 'A', StartDateTime: soon, EndDateTime: soon, IsAssociatedWithEntity: true, AssociatedEntity: { AssociatedEntityType: 'Dropbox', AssociatedEntityId: 5, Link: '/x' } },
        { CalendarEventId: 2, Title: 'Lecture', OrgUnitId: 10, OrgUnitName: 'A', StartDateTime: soon, EndDateTime: soon, IsAssociatedWithEntity: false }], Next: null }) };
    }
    if (!(p in routes)) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => routes[p] };
  },
};
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['src/client.js', 'src/data.js', 'src/gradescope.js', 'src/ed.js']) vm.runInContext(fs.readFileSync(path.join(ext, f), 'utf8'), ctx, { filename: f });

const assert = require('assert');
const { fakeStorage } = require('./fake-storage');
(async () => {
  const { data } = ctx.BSX;
  const courses = await data.courses();
  assert.deepStrictEqual(Array.from(courses, (c) => c.id), [11, 10], 'pinned first, ended and non-course dropped');
  assert.strictEqual(courses[0].image_url, '/d2l/api/lp/1.64/courses/11/image');

  const todo = await data.todo(courses);
  assert.deepStrictEqual(Array.from(todo, (t) => t.name), ['HW2', 'Draft'], 'graded and submitted work dropped, draft kept');
  assert.strictEqual(todo[0].context_name, 'B');
  assert.strictEqual((await data.submission(11, 21)).submitted, true);
  assert.strictEqual(courses[0].current_term, false);

  const late = await data.overdue();
  assert.strictEqual(late[0].title, 'Late');

  const as = await data.assignments(10);
  assert.deepStrictEqual(Array.from(as, (a) => a.name), ['HW1', 'Q1', 'Q2']);
  assert.strictEqual(as[0].grade.score, 8);
  assert.strictEqual(as[2].grade, null);

  const g = await data.grades(10); // final value route missing -> 404 -> not released
  assert.strictEqual(g.final, null);
  assert.strictEqual(g.system, 'Points');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(g.estimate)), { score: 12, points_possible: 15 });
  assert.strictEqual(g.groups.length, 2);
  assert.strictEqual(g.groups[0].name, 'Homework');
  assert.strictEqual(g.groups[0].value.score, 12);
  assert.strictEqual(g.groups[1].name, null);
  assert.strictEqual(g.groups[1].items[0].value, null);
  // A refused answer (the final grade, 404 here) is kept like any other until the cache expires.
  const beforeAgain = calls.length;
  await data.grades(10);
  assert.strictEqual(calls.length, beforeAgain, 'refused answers are not asked for again');
  // The newest real grade's date: category totals (type 9) and empty rows don't count, and
  // lastGraded reuses the grade values already read.
  assert.strictEqual(g.last_graded, null, 'no dates given');
  assert.strictEqual(await data.lastGraded(10), null);
  assert.strictEqual(calls.length, beforeAgain, 'lastGraded asks for nothing new');
  assert.strictEqual(data.newestGraded([
    { GradeObjectType: 1, PointsNumerator: 5, LastModified: '2026-10-01T10:00:00Z' },
    { GradeObjectType: 1, PointsNumerator: 7, LastModified: '2026-10-05T10:00:00Z' },
    { GradeObjectType: 9, PointsNumerator: 12, LastModified: '2026-10-09T10:00:00Z' },
    { GradeObjectType: 1, PointsNumerator: null, DisplayedGrade: '', LastModified: '2026-10-08T10:00:00Z' }]), '2026-10-05T10:00:00Z');
  // The grade scheme id comes from the setup (none given here); courseTotals rows carry it too.
  assert.strictEqual(g.scheme_id, null);
  assert.strictEqual(data.knownScheme(10, null), null);

  // What-If: HW1 8 -> 10, and a score for the ungraded Final (points gradebook).
  const hyp = data.estimate(g, new Map([[100, 10], [102, 90]]));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(hyp)), { score: 104, points_possible: 115 });
  // Weighted gradebook: only items with a reported weight share count.
  const w = { system: 'Weighted', groups: [{ items: [
    { id: 1, type: 'Numeric', value: { score: 8, points_possible: 10, weighted_possible: 20 } },
    { id: 2, type: 'Numeric', value: null, points_possible: 50 },
    { id: 3, type: 'Calculated', value: { score: 99, points_possible: 100, weighted_possible: 100 } }] }] };
  assert.deepEqual({ ...data.estimate(w) }, { score: 16, points_possible: 20 });
  assert.deepEqual({ ...data.estimate(w, new Map([[1, 5], [2, 50]])) }, { score: 10, points_possible: 20 });

  routes['/d2l/api/le/1.100/10/news/'] = [
    { Id: 1, Title: 'Old', Body: { Html: '<p>x</p>', Text: 'x' }, StartDate: past, IsHidden: false, IsPublished: true, IsPinned: false },
    { Id: 2, Title: 'Future', Body: {}, StartDate: soon, IsHidden: false, IsPublished: true },
    { Id: 3, Title: 'Pinned', Body: {}, StartDate: new Date(Date.now() - 20 * 864e5).toISOString(), IsPinned: true }];
  const news = await data.announcements(10);
  assert.deepStrictEqual(Array.from(news, (n) => n.title), ['Pinned', 'Old']);
  assert.deepStrictEqual(Array.from(await data.recentAnnouncements(courses), (n) => n.title), ['Old']);

  routes['/d2l/api/le/1.100/10/content/toc'] = { Modules: [
    { ModuleId: 1, Title: 'Week 1', IsHidden: false, Topics: [
      { TopicId: 11, Title: 'Slides', TypeIdentifier: 'File', Url: '/content/x.pdf' },
      { TopicId: 12, Title: 'Gradescope', TypeIdentifier: 'Link', Url: '/d2l/common/dialogs/quickLink/quickLink.d2l?ou=10&type=lti&rcode=abc' },
      { TopicId: 13, Title: 'Secret', IsHidden: true }],
      Modules: [{ ModuleId: 2, Title: 'Sub', Topics: [], Modules: [] }] },
    { ModuleId: 3, Title: 'Hidden', IsHidden: true, Topics: [], Modules: [] }] };
  const mods = await data.modules(10);
  assert.deepStrictEqual(Array.from(mods, (m) => `${m.depth}:${m.name}:${m.items.length}`), ['0:Week 1:2', '1:Sub:0']);
  assert.deepStrictEqual(Array.from(await data.externalTools(10), (t) => t.title), ['Gradescope']);

  const cal = await data.calendar([10], Date.now(), Date.now() + 5 * 864e5);
  assert.strictEqual(cal.length, 2, 'availability and due events for one item merged');
  assert.deepStrictEqual(Array.from(cal, (e) => e.id).sort(), [1, 2]);
  assert.strictEqual(cal.find((e) => e.id === 1).html_url, '/x');

  // Drop-lowest: the worst score in a category is left out.
  const dropped = { system: 'Points', groups: [{ drop_lowest: 1, items: [
    { id: 1, type: 'Numeric', points_possible: 10, value: { score: 2, points_possible: 10 } },
    { id: 2, type: 'Numeric', points_possible: 10, value: { score: 9, points_possible: 10 } },
    { id: 3, type: 'Numeric', points_possible: 10, value: { score: 7, points_possible: 10 } }] }] };
  assert.deepEqual({ ...data.estimate(dropped) }, { score: 16, points_possible: 20 });
  assert.deepStrictEqual(Array.from(data.dropped(dropped)), [1], 'the 2/10 is the one dropped');
  // Weighted: the dropped score's share goes to the kept ones, so Homework still counts for
  // its full 30 (not 20) next to the 50-point exam: (8+9 → 85% of 30) + 50 = 75.5 of 80.
  const wdrop = { system: 'Weighted', groups: [
    { weight: 30, drop_lowest: 1, items: [
      { id: 1, type: 'Numeric', value: { score: 2, points_possible: 10, weighted_possible: 10 } },
      { id: 2, type: 'Numeric', value: { score: 9, points_possible: 10, weighted_possible: 10 } },
      { id: 3, type: 'Numeric', value: { score: 8, points_possible: 10, weighted_possible: 10 } }] },
    { weight: 50, items: [{ id: 4, type: 'Numeric', value: { score: 50, points_possible: 50, weighted_possible: 50 } }] }] };
  const wd = data.estimate(wdrop);
  assert.ok(Math.abs(wd.score - 75.5) < 1e-9 && Math.abs(wd.points_possible - 80) < 1e-9, `weighted drop: got ${wd.score}/${wd.points_possible}`);
  // ...and What-If uses the same rule: raising the dropped one past another moves the drop.
  const wi = data.estimate(wdrop, new Map([[1, 10]]));
  assert.ok(Math.abs(wi.score - (((10 + 9) / 20) * 30 + 50)) < 1e-9, `what-if with drop: got ${wi.score}`);
  // Brightspace's own drop (a graded item it gives no weight) wins over working it out:
  // here it dropped the 9, not the lowest 2, and that is what counts until a What-If change.
  const marked = { system: 'Weighted', groups: [
    { weight: 30, drop_lowest: 1, items: [
      { id: 1, type: 'Numeric', weight: 33.33, group_weight: 30, value: { score: 2, points_possible: 10, weighted_possible: 10 } },
      { id: 2, type: 'Numeric', weight: 33.33, group_weight: 30, marked_dropped: true, value: { score: 9, points_possible: 10, weighted_possible: 0 } },
      { id: 3, type: 'Numeric', weight: 33.33, group_weight: 30, value: { score: 8, points_possible: 10, weighted_possible: 10 } }] }] };
  const md = data.dropInfo(marked);
  assert.deepStrictEqual([Array.from(md.dropped), Array.from(md.marked)], [[2], [2]], 'Brightspace’s drop is used');
  assert.deepStrictEqual(Array.from(data.dropInfo(marked, new Map([[3, 1]])).marked), [2], 'Brightspace’s drop stands when another score is changed');
  // Changing the dropped item itself brings it back, and the lowest score in play is dropped instead.
  const swapped = data.dropInfo(marked, new Map([[2, 10]]));
  assert.deepStrictEqual([Array.from(swapped.dropped), Array.from(swapped.marked)], [[1], []]);
  // results() gives estimate(), dropInfo() and groupResults() from one tally.
  for (const [book, ov] of [[marked, new Map([[2, 10]])], [wdrop, new Map([[1, 10]])], [wdrop, new Map()]]) {
    const r = data.results(book, ov, { allItems: true });
    assert.deepStrictEqual(r.estimate, data.estimate(book, ov, { allItems: true }));
    const di = data.dropInfo(book, ov, { allItems: true });
    assert.deepStrictEqual([Array.from(r.dropped), Array.from(r.marked)], [Array.from(di.dropped), Array.from(di.marked)]);
    assert.deepStrictEqual([...r.groups.values()], [...data.groupResults(book, ov, { allItems: true }).values()]);
  }

  // Brightspace drops with no lowest-N rule (attendance zeros marked "Dropped!"): editing another
  // score must not bring the zeros back as 0s.
  const zeros = { system: 'Weighted', groups: [
    { weight: 10, items: [
      { id: 1, type: 'Numeric', peer_wp: 5, marked_dropped: true, value: { score: 0, points_possible: 1, weighted_possible: 0 } },
      { id: 2, type: 'Numeric', peer_wp: 5, marked_dropped: true, value: { score: 0, points_possible: 1, weighted_possible: 0 } },
      { id: 3, type: 'Numeric', peer_wp: 5, value: { score: 1, points_possible: 1, weighted_possible: 5 } },
      { id: 4, type: 'Numeric', peer_wp: 5, value: { score: 1, points_possible: 1, weighted_possible: 5 } }] }] };
  const zBefore = data.estimate(zeros);
  const zAfter = data.estimate(zeros, new Map([[3, 1]]));
  assert.ok(Math.abs(zBefore.score / zBefore.points_possible - 1) < 1e-9 && Math.abs(zAfter.score / zAfter.points_possible - 1) < 1e-9, `zeros stay dropped: ${zBefore.score}/${zBefore.points_possible} then ${zAfter.score}/${zAfter.points_possible}`);
  // Lowest-2 rule, one graded 100, one 0 Brightspace dropped, one empty: the empty one is the
  // second drop once anything is edited, and editing the empty one keeps the weights as they were.
  for (const markedEmpty of [true, false]) {
    const mid = { system: 'Weighted', groups: [{ name: 'Midterm', weight: 15, drop_lowest: 2, value: { score: 15, points_possible: 15, weighted_score: 15, weighted_possible: 15 }, items: [
      { id: 1, type: 'Numeric', points_possible: 100, group_weight: 15, group_count: 3, distribution: 2, peer_wp: 15, value: { score: 100, points_possible: 100, weighted_score: 15, weighted_possible: 15 } },
      { id: 2, type: 'Numeric', points_possible: 100, group_weight: 15, group_count: 3, distribution: 2, peer_wp: 15, marked_dropped: true, value: { score: 0, points_possible: 100, weighted_score: 0, weighted_possible: 0 } },
      { id: 3, type: 'Numeric', points_possible: 100, group_weight: 15, group_count: 3, distribution: 2, peer_wp: 15, marked_dropped: markedEmpty, value: null }] }] };
    for (const [ov, want] of [[new Map([[1, 90]]), 0.9], [new Map([[3, 50]]), 1]]) {
      for (const allItems of [false, true]) {
        const e = data.estimate(mid, ov, { allItems });
        assert.deepStrictEqual(Array.from(data.dropped(mid, ov, { allItems })).sort(), [2, 3], `empty item dropped (marked ${markedEmpty}, allItems ${allItems})`);
        assert.ok(Math.abs(e.score / e.points_possible - want) < 1e-9, `midterm estimate ${e.score}/${e.points_possible}, want ${want}`);
      }
    }
  }
  // Brightspace's own weight achieved wins over score/points: participation at 23/27 that
  // Brightspace counts as the full 5 (a rule it applies but does not show students).
  const part = { system: 'Weighted', groups: [
    { name: 'Participation', weight: 5, value: { score: 23, points_possible: 27, weighted_score: 5, weighted_possible: 5 }, items: [
      { id: 7, type: 'Numeric', value: { score: 23, points_possible: 27, weighted_score: 5, weighted_possible: 5 } }] },
    { name: 'Exams', weight: 95, items: [{ id: 8, type: 'Numeric', value: { score: 80, points_possible: 100, weighted_score: 76, weighted_possible: 95 } }] }] };
  assert.deepEqual({ ...data.estimate(part) }, { score: 81, points_possible: 100 }, 'category figure used as is');
  // Changing the exam in What-If leaves participation on Brightspace's figure.
  assert.deepEqual({ ...data.estimate(part, new Map([[8, 100]])) }, { score: 100, points_possible: 100 });
  // Editing a score in a category with a Brightspace-dropped item: the dropped item (reported
  // with no share and no weight of its own) stays in play, and the rule still drops one.
  const bare = { system: 'Weighted', groups: [
    { weight: 30, drop_lowest: 1, items: [
      { id: 1, type: 'Numeric', peer_wp: 10, value: { score: 2, points_possible: 10, weighted_possible: 10 } },
      { id: 2, type: 'Numeric', peer_wp: 10, marked_dropped: true, value: { score: 1, points_possible: 10, weighted_possible: 0 } },
      { id: 3, type: 'Numeric', peer_wp: 10, value: { score: 8, points_possible: 10, weighted_possible: 10 } }] }] };
  const edited = data.dropInfo(bare, new Map([[3, 9]]));
  assert.deepStrictEqual(Array.from(edited.dropped), [2], 'still drops the lowest after an edit');
  const editedTotal = data.estimate(bare, new Map([[3, 9]]));
  assert.ok(Math.abs(editedTotal.score / editedTotal.points_possible - 0.55) < 1e-9, `kept 2 and 9 of 10: got ${editedTotal.score}/${editedTotal.points_possible}`);
  // A What-If score can change which one is dropped.
  assert.deepStrictEqual(Array.from(data.dropped(dropped, new Map([[3, 1]]))), [3]);
  assert.strictEqual(data.dropRule({ drop_lowest: 2, drop_highest: 1 }), 'lowest 2 dropped, highest 1 dropped');
  // What-If: MaxPoints missing from the item list is taken from the category's list; drop-down
  // grades count; an unweighted item in a weighted category gets an equal share; reasons given.
  routes['/d2l/api/le/1.100/15/grades/'] = [
    { Id: 1, Name: 'HW', GradeType: 'Numeric', CategoryId: 9, Weight: 0, IsHidden: false },
    { Id: 2, Name: 'Lab', GradeType: 'SelectBox', CategoryId: 9, Weight: 0, IsHidden: false },
    { Id: 3, Name: 'Attended', GradeType: 'PassFail', CategoryId: 9, Weight: 0, IsHidden: false }];
  routes['/d2l/api/le/1.100/15/grades/categories/'] = [{ Id: 9, Name: 'Work', Weight: 60, Grades: [{ Id: 1, MaxPoints: 10 }, { Id: 2, MaxPoints: 4 }, { Id: 3, MaxPoints: 1 }] }];
  routes['/d2l/api/le/1.100/15/grades/setup/'] = { GradingSystem: 'Weighted' };
  const wg = await data.grades(15);
  const [hw, lab, att] = wg.groups[0].items;
  assert.strictEqual(hw.points_possible, 10, 'MaxPoints filled in from the category');
  assert.strictEqual(data.estimable(wg, hw), true, 'unweighted item gets a share of its category');
  assert.strictEqual(data.estimable(wg, lab), true, 'drop-down grades count');
  assert.strictEqual(data.estimable(wg, att), false);
  assert.strictEqual(data.whyNot(wg, att), 'Pass/fail item');
  // The category counts for its whole 60: 75% of it.
  assert.deepEqual({ ...data.estimate(wg, new Map([[1, 5], [2, 4]])) }, { score: 45, points_possible: 60 });
  const wgCat = data.groupResults(wg, new Map([[1, 5], [2, 4]])).get(wg.groups[0]);
  assert.deepStrictEqual([wgCat.points, wgCat.points_possible, wgCat.computed], [9, 14, true], 'category points worked out from the What-If scores');

  // A score given only as display text is read from it; "treat ungraded as 0" is reported;
  // "not counted" items join the total when the student says so.
  routes['/d2l/api/le/1.100/16/grades/'] = [
    { Id: 1, Name: 'A', GradeType: 'Numeric', MaxPoints: 10, CategoryId: 0, IsHidden: false },
    { Id: 2, Name: 'B', GradeType: 'Numeric', MaxPoints: 10, CategoryId: 0, IsHidden: false, ExcludeFromFinalGradeCalculation: true }];
  routes['/d2l/api/le/1.100/16/grades/setup/'] = { GradingSystem: 'Points', IsNullGradeZero: true };
  routes['/d2l/api/le/1.100/16/grades/values/myGradeValues/'] = [
    { GradeObjectIdentifier: '1', PointsNumerator: null, PointsDenominator: 10, DisplayedGrade: '0 / 10' },
    { GradeObjectIdentifier: '2', PointsNumerator: 8, PointsDenominator: 10, DisplayedGrade: '8 / 10' }];
  const zg = await data.grades(16);
  assert.strictEqual(zg.null_is_zero, true);
  assert.strictEqual(zg.groups[0].items[0].value.score, 0, 'score read from "0 / 10"');
  assert.strictEqual(data.estimable(zg, zg.groups[0].items[1]), false, 'not counted by default');
  zg.count_excluded = true;
  assert.strictEqual(data.estimable(zg, zg.groups[0].items[1]), true);
  assert.deepEqual({ ...data.estimate(zg) }, { score: 8, points_possible: 20 });

  // A category whose items are hidden but whose total is released shows as one line and
  // counts; a category split by points weighs ungraded items by their points; a category
  // excluded from the final grade makes its items "not counted".
  routes['/d2l/api/le/1.100/17/grades/'] = [
    { Id: 1, Name: 'Hidden project', GradeType: 'Numeric', MaxPoints: 50, CategoryId: 8, IsHidden: true },
    { Id: 2, Name: 'HW big', GradeType: 'Numeric', MaxPoints: 30, CategoryId: 9, Weight: 0, IsHidden: false },
    { Id: 3, Name: 'HW small', GradeType: 'Numeric', MaxPoints: 10, CategoryId: 9, Weight: 0, IsHidden: false },
    { Id: 4, Name: 'Practice', GradeType: 'Numeric', MaxPoints: 10, CategoryId: 7, IsHidden: false }];
  routes['/d2l/api/le/1.100/17/grades/categories/'] = [
    { Id: 8, Name: 'Projects', Weight: 50, Grades: [] },
    { Id: 9, Name: 'Homework', Weight: 40, WeightDistributionType: 1, Grades: [] },
    { Id: 7, Name: 'Practice', Weight: 0, ExcludeFromFinalGrade: true, Grades: [] }];
  routes['/d2l/api/le/1.100/17/grades/setup/'] = { GradingSystem: 'Weighted' };
  routes['/d2l/api/le/1.100/17/grades/values/myGradeValues/'] = [
    { GradeObjectIdentifier: '8', PointsNumerator: 45, PointsDenominator: 50, WeightedNumerator: 45, WeightedDenominator: 50, GradeObjectType: 9 }];
  const cg = await data.grades(17);
  const projects = cg.groups.find((x) => x.name === 'Projects');
  assert.ok(projects, 'category with only a released total is shown');
  assert.strictEqual(projects.items[0].total, true);
  assert.strictEqual(projects.items[0].value.score, 45);
  const hwGroup = cg.groups.find((x) => x.name === 'Homework');
  assert.deepEqual({ ...data.estimate(cg, new Map([[2, 30], [3, 0]])) }, { score: 75, points_possible: 90 }, 'by points: 30 of 40 homework weight, 10 for the small one, plus projects 45 of 50');
  assert.strictEqual(hwGroup.items[0].distribution, 1);
  assert.strictEqual(cg.groups.find((x) => x.name === 'Practice').items[0].excluded, true, 'excluded category makes its items not counted');

  // Unticked "based only on graded assignments": ungraded items count as zero.
  const some = { system: 'Points', groups: [{ items: [
    { id: 1, type: 'Numeric', points_possible: 10, value: { score: 8, points_possible: 10 } },
    { id: 2, type: 'Numeric', points_possible: 10, value: null }] }] };
  assert.deepEqual({ ...data.estimate(some, new Map(), { allItems: true }) }, { score: 8, points_possible: 20 });
  // Weighted What-If on an ungraded item: its share is item weight x category weight.
  const wu = { system: 'Weighted', groups: [{ items: [
    { id: 1, type: 'Numeric', value: { score: 8, points_possible: 10, weighted_possible: 20 } },
    { id: 2, type: 'Numeric', value: null, points_possible: 50, weight: 25, group_weight: 40 }] }] };
  assert.strictEqual(data.estimable(wu, wu.groups[0].items[1]), true);
  assert.deepEqual({ ...data.estimate(wu, new Map([[2, 25]])) }, { score: 21, points_possible: 30 });

  // Quiz attempts: when the API refuses, Brightspace's quiz summary page is read instead.
  const sum = await data.quizAttempts(10, 7);
  assert.strictEqual(sum.known, true);
  assert.strictEqual(sum.attempts_used, 1);
  assert.strictEqual(sum.remaining, 1);
  const p = data.parseQuizSummary;
  assert.strictEqual(p('Completed on 11/12/2026').known, false, 'a date is not an attempt count');
  assert.deepStrictEqual([p('Attempts Allowed: 3 Attempts Remaining: 1').attempts_used, p('Attempts Allowed: 3 Attempts Remaining: 1').remaining], [2, 1]);
  assert.strictEqual(p('Allowed - Unlimited, Completed - 4').remaining, null);
  assert.strictEqual(p('<p>Nothing useful</p>').known, false);
  // Purdue's wording, from the probe: "<due date> PM Attempts Allowed - 1, Completed - 0".
  const purdue = p('<td>Due 11/12/2026 11:59 PM</td><td>Attempts</td><td>Allowed - 2, Completed - 1</td>');
  assert.deepStrictEqual([purdue.known, purdue.attempts_used, purdue.allowed, purdue.remaining], [true, 1, 2, 1]);
  routes['/d2l/api/le/1.100/10/quizzes/8/attempts/'] = { Objects: [{ AttemptId: 1, UserId: 42 }, { AttemptId: 2, UserId: 42 }], Next: null };
  const q = await data.quizAttempts(10, 8);
  assert.strictEqual(q.known, true);
  assert.strictEqual(q.attempts_used, 2);

  // Discussions: topics flattened out of forums and merged into the assignment list.
  routes['/d2l/api/le/1.100/12/discussions/forums/'] = [{ ForumId: 1, Name: 'Weekly', IsHidden: false }, { ForumId: 2, Name: 'Gone', IsHidden: true }];
  routes['/d2l/api/le/1.100/12/discussions/forums/1/topics/'] = [
    { TopicId: 31, Name: 'Week 1', DueDate: soon, ScoreOutOf: 5, IsHidden: false },
    { TopicId: 32, Name: 'Hidden', IsHidden: true }];
  const merged = await data.assignments(12);
  assert.deepStrictEqual(Array.from(merged, (a) => `${a.kind}:${a.name}:${a.forum}`), ['discussion:Week 1:Weekly']);
  assert.strictEqual(merged[0].html_url, '/d2l/le/12/discussions/topics/31/View');
  assert.strictEqual((await data.todo([{ id: 12, name: 'C' }])).length, 1);
  // Once the student has posted in the topic, it leaves To Do.
  routes['/d2l/api/lp/1.64/users/whoami'] = { Identifier: '42', FirstName: 'A' };
  routes['/d2l/api/le/1.100/12/discussions/forums/1/topics/31/posts/?sort=creationdate&pageSize=1000'] = [{ PostId: 1, PostingUserId: 42, DatePosted: past, Message: {} }];
  ctx.BSX.client.clear();
  assert.strictEqual((await data.todo([{ id: 12, name: 'C' }])).length, 0);
  assert.strictEqual((await data.discussion(12, 31)).posts[0].mine, true);

  // A module with its own text gets it as a first item under the module's name.
  routes['/d2l/api/le/1.100/14/content/toc'] = { Modules: [
    { ModuleId: 5, Title: 'Week 2', Description: { Text: 'Read chapter 2.', Html: '<p>Read chapter 2.</p>' }, Topics: [{ TopicId: 51, Title: 'Slides', TypeIdentifier: 'File', Url: '/x.pdf' }], Modules: [] },
    { ModuleId: 6, Title: 'Week 3', Description: { Text: ' ', Html: '<p> </p>' }, Topics: [], Modules: [] }] };
  const withText = await data.modules(14);
  assert.deepStrictEqual(Array.from(withText[0].items, (i) => `${i.type}:${i.title}`), ['Module overview:Week 2', 'File:Slides']);
  assert.strictEqual(withText[0].items[0].id, 1e9 + 5);
  assert.strictEqual(withText[1].items.length, 0, 'empty module text adds nothing');

  // Module items carry the address of the file itself, for the in-page viewer.
  assert.strictEqual(mods[0].items[0].file_url, '/d2l/api/le/1.100/10/content/topics/11/file?stream=true');

  // Quiz attempts: one handed in, one still open.
  routes['/d2l/api/le/1.100/10/quizzes/9/attempts/'] = { Objects: [{ AttemptId: 1, Completed: past }, { AttemptId: 2, Completed: null }], Next: null };
  const open = await data.quizAttempts(10, 9);
  assert.strictEqual(open.attempts_used, 1);
  assert.strictEqual(open.in_progress, 1);

  // Gradescope reader: date format and matching a Gradescope course to a Brightspace one.
  const gs = ctx.BSX.gradescope;
  assert.strictEqual(gs.toIso('2026-11-16 23:59:00 -0500'), '2026-11-17T04:59:00.000Z');
  assert.strictEqual(gs.toIso(''), null);
  const gsCourses = [{ id: '1', short_name: 'Other', name: 'Unrelated' }, { id: '2', short_name: 'wl.202710.MATH.20100.102', name: 'Calculus' }, { id: '3', short_name: 'CS 180', name: 'Programming' }];
  assert.strictEqual(gs.match({ course_code: 'WL.202710.MATH.20100.102', name: 'x' }, gsCourses).id, '2');
  assert.strictEqual(gs.match({ course_code: 'wl.202710.CS.18000.BLK', name: 'Fall 2026 CS 18000' }, gsCourses).id, '3');
  assert.strictEqual(gs.match({ course_code: 'wl.202710.ENGL.10600.Y12', name: 'English' }, gsCourses), null);

  await data.courses();
  const before = calls.length;
  await data.courses();
  assert.strictEqual(calls.length, before, 'second read served from cache');

  // Groups: memberships from enrolments; course, category and members where readable.
  const grp = await data.groups(courses);
  assert.deepStrictEqual(Array.from(grp, (g) => `${g.name}:${g.course_id}:${g.category}`), ['Team 7:10:Projects', 'Lonely:null:']);
  assert.deepStrictEqual(Array.from(grp[0].member_ids), ['42', '43']);
  assert.strictEqual(grp[1].member_ids, null);

  // Assignment detail: rubric, rubric results, feedback files, download addresses.
  routes['/d2l/api/le/1.100/13/dropbox/folders/'] = [{ Id: 5, Name: 'Essay', DueDate: soon, SubmissionType: 0, SubmissionsRule: 4, Availability: null, GradeItemId: null,
    Attachments: [{ FileId: 3, FileName: 'prompt.pdf', Size: 10 }],
    Assessment: { ScoreDenominator: 10, Rubrics: [{ RubricId: 9, Name: 'R', ScoringMethod: 1, CriteriaGroups: [{ Name: 'G', Levels: [{ Id: 1, Name: 'Good' }, { Id: 2, Name: 'Poor' }], Criteria: [{ Id: 91, Name: 'Clarity', Cells: [{ Points: 10, Description: { Text: 'clear' } }, { Points: 0, Description: { Text: 'unclear' } }] }] }], OverallLevels: [] }] } }];
  routes['/d2l/api/le/1.100/13/dropbox/folders/5/submissions/mysubmissions/'] = [{ Entity: { EntityId: 42, EntityType: 'User' }, Status: 3,
    Submissions: [{ Id: 8, SubmissionDate: past, Files: [{ FileId: 4, FileName: 'mine.pdf', Size: 5 }] }],
    Feedback: { Score: 10, IsGraded: true, Feedback: { Text: 'Nice' }, Files: [{ FileId: 6, FileName: 'notes.pdf', Size: 2 }], Links: [],
      RubricAssessments: [{ RubricId: 9, OverallOutcome: { Score: 10 }, CriteriaOutcome: [{ CriterionId: 91, LevelId: 1, Score: 10, Feedback: { Text: 'Well put' } }] }] } }];
  const essay = await data.assignment(13, 5);
  assert.strictEqual(essay.rubrics[0].criteria[0].levels[0].points, 10);
  assert.strictEqual(essay.rubrics[0].criteria[0].levels[1].description, 'unclear');
  assert.strictEqual(essay.feedback.rubrics[0].criteria[0].level_id, 1);
  assert.strictEqual(essay.feedback.rubrics[0].criteria[0].feedback, 'Well put');
  assert.strictEqual(essay.feedback.files[0].url, '/d2l/api/le/1.100/13/dropbox/folders/5/feedback/user/42/attachments/6');
  assert.strictEqual(essay.submissions[0].files[0].url, '/d2l/api/le/1.100/13/dropbox/folders/5/submissions/8/files/4');
  assert.strictEqual(essay.attachments[0].url, '/d2l/api/le/1.100/13/dropbox/folders/5/attachments/3');
  assert.strictEqual(data.canSubmit(essay).ok, false, 'only one submission allowed and already handed in');
  assert.strictEqual(data.canSubmit({ ...essay, submitted: false }).ok, true);
  assert.strictEqual(data.canSubmit({ ...essay, submitted: false, lock_at: past }).ok, false);
  assert.strictEqual(data.canSubmit({ ...essay, submitted: false, submission_type: 2 }).ok, false);

  // Handing in: token first, then one multipart/mixed POST with a JSON comment and the file.
  await data.submit(13, 5, new Blob(['hello'], { type: 'text/plain' }), 'my comment');
  assert.strictEqual(posts[0].p, '/d2l/lp/auth/oauth2/token');
  const sent = posts[1];
  assert.strictEqual(sent.p, '/d2l/api/le/1.100/13/dropbox/folders/5/submissions/mysubmissions/');
  assert.strictEqual(sent.opts.headers.Authorization, 'Bearer tok');
  assert.match(sent.opts.headers['Content-Type'], /^multipart\/mixed;boundary=/);
  const bodyText = await sent.opts.body.text();
  assert.match(bodyText, /Content-Type: application\/json\r\n\r\n\{"Text":"my comment","Html":null\}\r\n--/);
  assert.match(bodyText, /filename="file"[\s\S]*Content-Type: text\/plain\r\n\r\nhello\r\n--bsx\w+--/);

  // Ed reader: course matching (automatic, chosen, hidden) and lessons turned into work items.
  const edr = ctx.BSX.ed;
  const bsCourses = [{ id: 101, course_code: 'wl.202710.CS.25100.LE1', name: 'CS 25100' }, { id: 102, course_code: 'wl.202710.MA.26100.050', name: 'MA 26100' }];
  assert.strictEqual(edr.brightspaceFor({ id: 7, code: 'CS 251', name: 'DSA' }, bsCourses).id, 101);
  assert.strictEqual(edr.brightspaceFor({ id: 7, code: 'CS 251', name: 'DSA' }, bsCourses, { 7: 102 }).id, 102);
  assert.strictEqual(edr.brightspaceFor({ id: 7, code: 'CS 251', name: 'DSA' }, bsCourses, { 7: 0 }), null);
  assert.strictEqual(edr.brightspaceFor({ id: 8, code: 'ECE 100', name: 'Club' }, bsCourses), null);
  // Shapes as seen on a real Ed account: status unattempted/attempted/completed,
  // effective_due_at for the student's own date, unlisted lessons, named modules.
  const lessons = edr.lessonItems({ id: 7 }, { lessons: [
    { id: 1, title: 'HW 1', due_at: soon, status: 'completed', module_id: 3 },
    { id: 2, title: 'HW 2', due_at: past, effective_due_at: soon, status: 'unattempted', state: 'active' },
    { id: 3, title: 'Hidden', due_at: soon, is_hidden: true },
    { id: 4, title: 'Draft', due_at: soon, state: 'draft' },
    { id: 5, title: 'No date', status: 'unattempted' },
    { id: 6, title: 'Unlisted', due_at: soon, is_unlisted: true },
    { id: 7, title: 'HW 3', due_at: soon, status: 'attempted', submitted_at: past }], modules: [{ id: 3, name: 'Week 1' }] }, bsCourses[0], 'us');
  assert.deepStrictEqual(Array.from(lessons, (l) => `${l.name}:${l.submitted}`), ['HW 1:true', 'HW 2:false', 'No date:false', 'HW 3:true'], 'undated lessons are kept for the [Ed] module');
  assert.strictEqual(lessons[2].due_at, null);
  assert.strictEqual(lessons[1].due_at, soon, 'the student’s effective due date wins');
  assert.strictEqual(lessons[0].group, 'Week 1');
  assert.deepStrictEqual(Array.from(lessons[0].order), [0, 0], 'lessons keep their Ed index');
  assert.strictEqual(lessons[0].html_url, 'https://edstem.org/us/courses/7/lessons/1');
  assert.strictEqual(lessons[0].course_id, 101);

  // Posting in a discussion: one JSON POST in Brightspace's CreatePostData shape.
  posts.length = 0;
  await data.post(12, 1, 31, { parentId: 7, subject: 'Re: Week 1', message: 'Agreed.' });
  const pp = posts.find((x) => x.p.endsWith('/posts/'));
  assert.strictEqual(pp.p, '/d2l/api/le/1.100/12/discussions/forums/1/topics/31/posts/');
  assert.strictEqual(pp.opts.headers['Content-Type'], 'application/json');
  assert.deepStrictEqual(JSON.parse(pp.opts.body), { ParentPostId: 7, Subject: 'Re: Week 1', Message: { Content: 'Agreed.', Type: 'Text' }, IsAnonymous: false });

  // Saved answers: a new page draws from the last visit at once, then redraws when
  // Brightspace's real answer differs.
  const savedKey = 'bsxCache:x.brightspace.com';
  const stored = { [savedKey]: { entries: {
    '/d2l/api/versions/': { at: Date.now(), json: JSON.stringify([{ ProductCode: 'lp', LatestVersion: '1.64' }, { ProductCode: 'le', LatestVersion: '1.100' }]) },
    '/d2l/api/lp/1.64/users/whoami': { at: Date.now(), json: JSON.stringify({ Identifier: '42', FirstName: 'Old' }) } } } };
  const kept = fakeStorage(stored); // saved by version 1.7.1, as one value: moved to an entry per answer
  const ctx2 = { ...ctx, BSX: undefined, chrome: { storage: { local: kept } } };
  ctx2.globalThis = ctx2;
  vm.createContext(ctx2);
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/client.js'), 'utf8'), ctx2, { filename: 'client.js' });
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/data.js'), 'utf8'), ctx2, { filename: 'data.js' });
  let redraws = 0;
  ctx2.BSX.client.onChange(() => redraws++);
  assert.strictEqual((await ctx2.BSX.data.me()).name, 'Old', 'first answer comes from the saved copy');
  await new Promise((r) => setTimeout(r, 1500));
  assert.strictEqual(redraws, 1, 'one redraw once the real answer arrived');
  assert.strictEqual((await ctx2.BSX.data.me()).name, 'A');
  assert.ok(kept.answers()['/d2l/api/lp/1.64/users/whoami'].json.includes('"A"'), 'real answer saved for next time');
  assert.ok(kept.answers()['/d2l/api/versions/'], 'an unchanged answer stays saved');
  assert.strictEqual(kept.all['bsxUser:x.brightspace.com'].id, '42', 'whose answers they are is kept with them');
  assert.ok(!(savedKey in kept.all), 'the old single value is gone once moved');
  // A quiz summary page's attempt count is saved too, so it is not fetched again on every visit.
  const qs = await ctx2.BSX.data.quizAttempts(10, 7);
  assert.strictEqual(qs.attempts_used, 1);
  await new Promise((r) => setTimeout(r, 1100));
  assert.strictEqual(JSON.parse(kept.answers()['keep:quizsum:10:7'].json).attempts_used, 1, 'quiz summary kept');
  // Signing out drops the saved answers, the What's New snapshots, the reminder hand-off and
  // what the Edfinity reader kept.
  const others = ['bsxSeen:x.brightspace.com', 'bsxDeadlines', 'bsxNotified', 'bsxNotifyUrls', 'bsxEdfinity', 'bsxRead:x.brightspace.com', 'bsxWarm:x.brightspace.com'];
  for (const k of others) kept.all[k] = 1;
  assert.ok(Object.keys(kept.answers()).length > 0);
  ctx2.BSX.client.forget();
  assert.deepStrictEqual(kept.answers(), {}, 'every saved answer is void at once, before any is deleted');
  await new Promise((r) => setTimeout(r, 1100));
  assert.deepStrictEqual(Object.keys(kept.all).sort(), ['bsxSite:x.brightspace.com', 'bsxUser:x.brightspace.com'], 'and then deleted, with everything else about the student');
  assert.strictEqual(kept.all['bsxUser:x.brightspace.com'].id, null);

  // ---- withWhatIf: Points, Weighted (equal & by-points), drop rules, custom categories ----
  // 1) Points: adding custom item to existing group & creating custom category without mutating g.
  const ptsBase = {
    system: 'Points',
    groups: [
      { id: 50, name: 'Homework', weight: null, drop_lowest: 0, drop_highest: 0, value: null, items: [
        { id: 100, name: 'HW1', type: 'Numeric', points_possible: 10, value: { score: 8, points_possible: 10 } },
        { id: 101, name: 'HW2', type: 'Numeric', points_possible: 10, value: { score: 6, points_possible: 10 } },
      ] },
    ],
  };
  const ptsWi = data.withWhatIf(ptsBase, {
    groups: [{ id: 'wi-cat-1', name: 'Project', weight: null, drop_lowest: 0, drop_highest: 0 }],
    items: [
      { id: 'wi-hw', groupId: 50, name: 'HW3', points_possible: 10 },
      { id: 'wi-proj', groupId: 'wi-cat-1', name: 'Demo', points_possible: 50 },
      { id: 'wi-uncat', groupId: 0, name: 'Survey', points_possible: 5 },
    ],
  });
  assert.strictEqual(ptsBase.groups.length, 1, 'withWhatIf does not mutate original groups');
  assert.strictEqual(ptsBase.groups[0].items.length, 2, 'withWhatIf does not mutate original items');
  assert.strictEqual(ptsWi.groups[0].has_custom, true);
  assert.deepEqual({ ...data.estimate(ptsWi, new Map([['wi-hw', 10], ['wi-proj', 45], ['wi-uncat', 5]])) }, { score: 74, points_possible: 85 });

  // 2) Weighted equal-distribution category: custom item shares peer_wp equally and bypasses Brightspace subtotal.
  const wEqBase = {
    system: 'Weighted',
    groups: [
      { id: 1, name: 'Quizzes', weight: 30, drop_lowest: 0, drop_highest: 0, distribution: 2,
        value: { score: 18, points_possible: 20, weighted_score: 27, weighted_possible: 30 },
        items: [
          { id: 11, name: 'Q1', type: 'Numeric', points_possible: 10, group_weight: 30, distribution: 2, value: { score: 8, points_possible: 10, weighted_score: 12, weighted_possible: 15 } },
          { id: 12, name: 'Q2', type: 'Numeric', points_possible: 10, group_weight: 30, distribution: 2, value: { score: 10, points_possible: 10, weighted_score: 15, weighted_possible: 15 } },
        ] },
    ],
  };
  const wEqWi = data.withWhatIf(wEqBase, { items: [{ id: 'wi-q3', groupId: 1, name: 'Q3', points_possible: 20 }] });
  const wEqEst = data.estimate(wEqWi, new Map([['wi-q3', 10]])); // 80%, 100%, 50% equal -> 23 / 30
  assert.ok(Math.abs(wEqEst.score - 23) < 1e-9 && Math.abs(wEqEst.points_possible - 30) < 1e-9, `weighted equal custom: ${wEqEst.score}/${wEqEst.points_possible}`);

  // 3) Weighted by-points category + custom Weighted category + manual weight 0 check.
  const wPtsBase = {
    system: 'Weighted',
    groups: [
      { id: 2, name: 'Homework', weight: 40, drop_lowest: 0, drop_highest: 0, distribution: 1,
        items: [
          { id: 21, name: 'HW1', type: 'Numeric', points_possible: 10, group_weight: 40, distribution: 1, value: { score: 10, points_possible: 10, weighted_score: 40, weighted_possible: 40 } },
        ] },
    ],
  };
  const wPtsWi = data.withWhatIf(wPtsBase, {
    groups: [
      { id: 'wi-exams', name: 'Exams', weight: 60, distribution: 1 },
      { id: 'wi-man', name: 'Manual', weight: 10, distribution: 0 },
    ],
    items: [
      { id: 'wi-hw2', groupId: 2, name: 'HW2', points_possible: 30 },
      { id: 'wi-ex1', groupId: 'wi-exams', name: 'Final', points_possible: 100 },
      { id: 'wi-zero', groupId: 'wi-man', name: 'ZeroWt', points_possible: 10, weight: 0 },
    ],
  });
  const zeroItem = wPtsWi.groups.find((x) => x.id === 'wi-man').items[0];
  assert.strictEqual(data.estimable(wPtsWi, zeroItem), false, 'explicit manual weight 0 is not estimable');
  // HW: (10 + 15) / (10 + 30) * 40 = 25; Exams: (80 / 100) * 60 = 48 -> 73 / 100.
  const wPtsEst = data.estimate(wPtsWi, new Map([['wi-hw2', 15], ['wi-ex1', 80]]));
  assert.ok(Math.abs(wPtsEst.score - 73) < 1e-9 && Math.abs(wPtsEst.points_possible - 100) < 1e-9, `weighted by-points + custom cat: ${wPtsEst.score}/${wPtsEst.points_possible}`);

  // 4) withWhatIf in a drop-rule category: custom item participates in drop-lowest.
  const wDropWi = data.withWhatIf({
    system: 'Weighted',
    groups: [{ id: 3, name: 'Labs', weight: 30, drop_lowest: 1, distribution: 2, items: [
      { id: 31, name: 'L1', type: 'Numeric', points_possible: 10, group_weight: 30, distribution: 2, value: { score: 2, points_possible: 10, weighted_possible: 10 } },
      { id: 32, name: 'L2', type: 'Numeric', points_possible: 10, group_weight: 30, distribution: 2, value: { score: 9, points_possible: 10, weighted_possible: 10 } },
      { id: 33, name: 'L3', type: 'Numeric', points_possible: 10, group_weight: 30, distribution: 2, value: { score: 8, points_possible: 10, weighted_possible: 10 } },
    ] }],
  }, { items: [{ id: 'wi-l4', groupId: 3, name: 'L4', points_possible: 10 }] });
  assert.deepStrictEqual(Array.from(data.dropped(wDropWi, new Map([['wi-l4', 0]]))), ['wi-l4'], 'low custom item is dropped by rule');
  const wDropEst = data.estimate(wDropWi, new Map([['wi-l4', 10]])); // drops L1(2), keeps 9,8,10 -> 90% of 30 = 27
  assert.ok(Math.abs(wDropEst.score - 27) < 1e-9 && Math.abs(wDropEst.points_possible - 30) < 1e-9, `custom drop-rule estimate: ${wDropEst.score}/${wDropEst.points_possible}`);

  // 4b) The student's own rules: count or ignore a grade, other weights, a points course weighted.
  const near = (e, score, of, msg) => assert.ok(e && Math.abs(e.score - score) < 1e-9 && Math.abs(e.points_possible - of) < 1e-9, `${msg}: ${e && e.score}/${e && e.points_possible}`);
  const it = (id, score, extra = {}) => ({ id, name: `I${id}`, type: 'Numeric', points_possible: 10, group_weight: 30, distribution: 2, value: { score, points_possible: 10, weighted_score: score, weighted_possible: 10 }, ...extra });
  const labs = (items, drop = 1) => ({ system: 'Weighted', groups: [
    { id: 3, name: 'Labs', weight: 30, drop_lowest: drop, distribution: 2, items },
    { id: 4, name: 'Exams', weight: 70, drop_lowest: 0, distribution: 2, value: { score: 50, points_possible: 100, weighted_score: 35, weighted_possible: 70 }, items: [{ ...it(41, 50), points_possible: 100, group_weight: 70, value: { score: 50, points_possible: 100, weighted_score: 35, weighted_possible: 70 } }] },
  ] });
  const plainLabs = labs([it(31, 2), it(32, 9), it(33, 7)]);
  near(data.estimate(plainLabs), 24 + 35, 100, 'rule drops the 2');
  near(data.estimate(data.withWhatIf(plainLabs, { counted: { 31: true } })), 18 + 35, 100, 'counting the dropped one: nothing dropped in its place');
  const ignored = data.withWhatIf(plainLabs, { counted: { 32: false } });
  near(data.estimate(ignored), 21 + 35, 100, 'ignoring the 9: the rule still drops the 2');
  assert.strictEqual(data.whyNot({ ...ignored, count_excluded: true }, ignored.groups[0].items[1]), 'You left this out. Tick its box to count it.', 'ignored even when "not counted" items are counted');
  assert.strictEqual(plainLabs.groups[0].items[1].excluded, undefined, 'the gradebook itself is untouched');
  const byBs = labs([it(31, 2, { marked_dropped: true, peer_wp: 15, value: { score: 2, points_possible: 10, weighted_score: 0, weighted_possible: 0 } }), it(32, 9, { value: { score: 9, points_possible: 10, weighted_score: 13.5, weighted_possible: 15 } }), it(33, 7, { value: { score: 7, points_possible: 10, weighted_score: 10.5, weighted_possible: 15 } })]);
  near(data.estimate(byBs), 24 + 35, 100, 'Brightspace dropped the 2');
  near(data.estimate(data.withWhatIf(byBs, { counted: { 31: true } })), 18 + 35, 100, 'counting one Brightspace dropped, at its neighbours’ share');
  near(data.estimate(data.withWhatIf(byBs, { counted: { 31: false } })), 27 + 35, 100, 'ignoring the dropped one: the rule picks the next');
  const notCounted = labs([it(31, 2, { excluded: true }), it(32, 9), it(33, 7)], 0);
  near(data.estimate(data.withWhatIf(notCounted, { counted: { 31: true } })), 18 + 35, 100, 'a "not counted" grade counted');
  near(data.estimate(data.withWhatIf(plainLabs, { weights: { 3: 60, 4: 40 } })), 48 + 20, 100, 'other weights');
  near(data.estimate(data.withWhatIf(plainLabs, { weights: { 4: 0 } })), 24, 30, 'a weight of 0 leaves the category out');
  near(data.estimate(data.withWhatIf(plainLabs, { counted: { 31: false, 32: false, 33: false } })), 35, 70, 'a category with everything ignored');
  const ptsCourse = { system: 'Points', groups: [
    { id: 1, name: 'HW', weight: null, items: [it(1, 5, { group_weight: null }), it(2, 10, { group_weight: null })] },
    { id: 0, name: null, weight: null, items: [it(3, 8, { group_weight: null })] },
  ] };
  assert.deepEqual({ ...data.pointShares(ptsCourse) }, { 0: 33.3, 1: 66.7 });
  near(data.estimate(data.withWhatIf(ptsCourse, {})), 23, 30, 'points as they are');
  const asWeighted = data.withWhatIf(ptsCourse, { weigh: true, weights: { 1: 20, 0: 80 } });
  assert.strictEqual(asWeighted.system, 'Weighted');
  near(data.estimate(asWeighted), 15 + 64, 100, 'a points course weighted 20/80');
  const loose = { system: 'Weighted', groups: [{ id: 0, name: null, weight: null, items: [it(1, 5, { group_weight: null, distribution: null, weight: 40, value: { score: 5, points_possible: 10, weighted_score: 20, weighted_possible: 40 } }), it(2, 10, { group_weight: null, distribution: null, weight: 60, value: { score: 10, points_possible: 10, weighted_score: 60, weighted_possible: 60 } })] }] };
  near(data.estimate(data.withWhatIf(loose, { weights: { 'item:1': 10 } })), 65, 70, 'an item outside categories, weighted anew');
  near(data.estimate(data.withWhatIf(loose, { weights: { 'item:1': 0 } })), 60, 60, 'and left out at 0');

  // 5) Bonus items in Weighted without distortion (partial grading + drop scaling) and bonus-only group not erased.
  const wBonus = {
    system: 'Weighted',
    groups: [
      { id: 1, name: 'Homework', weight: 40, drop_lowest: 0, items: [
        { id: 1, type: 'Numeric', points_possible: 10, group_weight: 40, distribution: 1, value: { score: 8, points_possible: 10, weighted_score: 16, weighted_possible: 20 } },
        { id: 2, type: 'Numeric', points_possible: 10, group_weight: 40, distribution: 1, value: null },
        { id: 3, type: 'Numeric', points_possible: 2, group_weight: 40, distribution: 1, bonus: true, value: { score: 2, points_possible: 2, weighted_score: 4, weighted_possible: 4 } },
      ] },
      { id: 2, name: 'Extra Credit', weight: 0, items: [
        { id: 4, type: 'Numeric', points_possible: 5, bonus: true, value: { score: 3, points_possible: 5, weighted_score: 3, weighted_possible: 5 } },
      ] },
    ],
  };
  // HW regular: 8/10 -> 32/40 (norm=2 applied ONLY to regular), +4 unscaled bonus; Extra Credit: +3 unscaled -> 39 / 40.
  const wbEst = data.estimate(wBonus);
  assert.ok(Math.abs(wbEst.score - 39) < 1e-9 && Math.abs(wbEst.points_possible - 40) < 1e-9, `weighted bonus unscaled: ${wbEst.score}/${wbEst.points_possible}`);

  // 6) count_excluded toggle bypasses Brightspace category subtotal.
  const exclSub = {
    system: 'Weighted',
    count_excluded: false,
    groups: [
      { id: 1, name: 'Exams', weight: 50, value: { score: 80, points_possible: 100, weighted_score: 40, weighted_possible: 50 }, items: [
        { id: 1, type: 'Numeric', points_possible: 100, group_weight: 50, value: { score: 80, points_possible: 100, weighted_score: 40, weighted_possible: 50 } },
        { id: 2, type: 'Numeric', points_possible: 100, group_weight: 50, excluded: true, value: { score: 100, points_possible: 100, weighted_score: 50, weighted_possible: 50 } },
      ] },
    ],
  };
  assert.deepEqual({ ...data.estimate(exclSub) }, { score: 40, points_possible: 50 });
  exclSub.count_excluded = true;
  assert.deepEqual({ ...data.estimate(exclSub) }, { score: 45, points_possible: 50 }, 'count_excluded bypasses Brightspace subtotal');

  // 7) allItems: false drops lowest graded (not ungraded future item), and drop_highest does not wipe sole graded item.
  const futureDrop = {
    system: 'Points',
    groups: [{ drop_lowest: 1, items: [
      { id: 1, type: 'Numeric', points_possible: 10, value: { score: 2, points_possible: 10 } },
      { id: 2, type: 'Numeric', points_possible: 10, value: { score: 9, points_possible: 10 } },
      { id: 3, type: 'Numeric', points_possible: 10, value: { score: 8, points_possible: 10 } },
      { id: 4, type: 'Numeric', points_possible: 10, value: null },
    ] }],
  };
  assert.deepStrictEqual(Array.from(data.dropped(futureDrop, new Map(), { allItems: false })), [1], 'allItems:false drops lowest graded, not ungraded future item');
  assert.deepEqual({ ...data.estimate(futureDrop, new Map(), { allItems: false }) }, { score: 17, points_possible: 20 });
  assert.deepStrictEqual(Array.from(data.dropped(futureDrop, new Map(), { allItems: true })), [4], 'allItems:true drops the ungraded 0');

  const highDrop = {
    system: 'Points',
    groups: [{ drop_highest: 1, items: [
      { id: 1, type: 'Numeric', points_possible: 10, value: { score: 8, points_possible: 10 } },
      { id: 2, type: 'Numeric', points_possible: 10, value: null },
    ] }],
  };
  assert.deepStrictEqual(Array.from(data.dropped(highDrop, new Map(), { allItems: false })), [], 'drop_highest does not wipe out sole graded item');
  assert.deepEqual({ ...data.estimate(highDrop, new Map(), { allItems: false }) }, { score: 8, points_possible: 10 });

  // drop_highest with Brightspace marked_dropped: editing the marked highest drops the next highest.
  const markedHigh = {
    system: 'Points',
    groups: [{ drop_highest: 1, items: [
      { id: 1, type: 'Numeric', points_possible: 10, value: { score: 2, points_possible: 10 } },
      { id: 2, type: 'Numeric', points_possible: 10, marked_dropped: true, value: { score: 10, points_possible: 10 } },
      { id: 3, type: 'Numeric', points_possible: 10, value: { score: 8, points_possible: 10 } },
    ] }],
  };
  assert.deepStrictEqual(Array.from(data.dropped(markedHigh, new Map([[2, 5]]))), [3], 'editing marked highest drops next highest');

  // 8) Hidden-item weighted category subtotal with PointsNumerator: null; courseTotals honoring null_is_zero; comment-only rows.
  routes['/d2l/api/le/1.100/18/grades/'] = [
    { Id: 1, Name: 'Hidden', GradeType: 'Numeric', MaxPoints: 10, CategoryId: 80, IsHidden: true },
    { Id: 2, Name: 'Essay', GradeType: 'Numeric', MaxPoints: 10, CategoryId: 0, IsHidden: false },
    { Id: 3, Name: 'Unscored', GradeType: 'Numeric', MaxPoints: 10, CategoryId: 0, IsHidden: false },
  ];
  routes['/d2l/api/le/1.100/18/grades/categories/'] = [{ Id: 80, Name: 'SecretLab', Weight: 50, Grades: [] }];
  routes['/d2l/api/le/1.100/18/grades/setup/'] = { GradingSystem: 'Weighted', IsNullGradeZero: true };
  routes['/d2l/api/le/1.100/18/grades/values/myGradeValues/'] = [
    { GradeObjectIdentifier: '80', PointsNumerator: null, PointsDenominator: null, WeightedNumerator: 40, WeightedDenominator: 50, DisplayedGrade: '80 %', GradeObjectType: 9 },
    { GradeObjectIdentifier: '2', PointsNumerator: null, PointsDenominator: 10, DisplayedGrade: '', Comments: { Text: 'Needs revision' } },
  ];
  routes['/d2l/api/le/1.100/18/dropbox/folders/'] = [
    { Id: 81, Name: 'Essay', DueDate: soon, IsHidden: false, GradeItemId: 2, DropboxType: 1, AllowableFileType: 1 },
  ];
  const g18 = await data.grades(18);
  const secLab = g18.groups.find((x) => x.name === 'SecretLab');
  assert.ok(secLab && secLab.items[0].value.score === 40 && secLab.items[0].points_possible === 50, 'hidden weighted category shown even when PointsNumerator is null');
  const essayRow = g18.groups.find((x) => x.name == null).items.find((x) => x.id === 2);
  assert.strictEqual(essayRow.value.comment, 'Needs revision', 'comment stays readable on Grades');
  const as18 = await data.assignments(18);
  assert.strictEqual(as18[0].grade, null, 'comment-only grade row does not mark assignment as graded');
  assert.strictEqual(as18[0].is_group, true, 'DropboxType 1 mapped to is_group');
  assert.strictEqual(as18[0].allowable_file_type, 1);
  assert.deepStrictEqual(Array.from(as18[0].allowed_extensions), ['.pdf'], 'AllowableFileType 1 maps to .pdf');
  assert.strictEqual(data.canSubmit(as18[0]).ok, false, 'canSubmit rejects group folders');
  assert.match(data.canSubmit(as18[0]).why, /Group assignments/i);
  assert.strictEqual((await data.todo([{ id: 18, name: 'Course 18' }])).length, 1, 'comment-only ungraded assignment stays in To Do');

  // courseTotals honors null_is_zero (course 16 has IsNullGradeZero: true).
  routes['/d2l/api/le/1.100/19/grades/'] = [
    { Id: 1, Name: 'G1', GradeType: 'Numeric', MaxPoints: 10, CategoryId: 0, IsHidden: false },
    { Id: 2, Name: 'G2', GradeType: 'Numeric', MaxPoints: 10, CategoryId: 0, IsHidden: false },
  ];
  routes['/d2l/api/le/1.100/19/grades/categories/'] = [];
  routes['/d2l/api/le/1.100/19/grades/setup/'] = { GradingSystem: 'Points', IsNullGradeZero: true };
  routes['/d2l/api/le/1.100/19/grades/values/myGradeValues/'] = [{ GradeObjectIdentifier: '1', PointsNumerator: 8, PointsDenominator: 10 }];
  const totals19 = await data.courseTotals([{ id: 19 }]);
  assert.deepEqual({ ...totals19[0].estimate }, { score: 8, points_possible: 20 }, 'courseTotals counts ungraded as 0 when null_is_zero');

  // 9) RFC 5987 filename* encoding and ASCII-safe fallback in submit().
  posts.length = 0;
  const trickyFile = Object.assign(new Blob(['abc'], { type: 'text/plain' }), { name: "café's (final)*v1.txt" });
  await data.submit(13, 5, trickyFile, '');
  const trickyBody = await posts[1].opts.body.text();
  assert.match(trickyBody, /filename="caf_'s \(final\)\*v1\.txt"/, 'ASCII-safe fallback filename');
  assert.match(trickyBody, /filename\*=UTF-8''caf%C3%A9%27s%20%28final%29%2Av1\.txt/, 'RFC 5987 encodes quote, parens, asterisk');

  // 10) All-day calendar events & " - Due" beating later " - Availability Ends".
  const later = new Date(Date.now() + 4 * 864e5).toISOString();
  const calCtx = {
    ...ctx,
    BSX: undefined,
    fetch: async (p) => {
      if (p === '/d2l/api/versions/') return { ok: true, status: 200, json: async () => routes[p] };
      if (p.startsWith('/d2l/api/le/1.100/calendar/events/myEvents/')) {
        return { ok: true, status: 200, json: async () => ({ Objects: [
          { CalendarEventId: 10, Title: 'Lab 1 - Due', OrgUnitId: 10, OrgUnitName: 'A', StartDateTime: soon, EndDateTime: soon, IsAssociatedWithEntity: true, AssociatedEntity: { AssociatedEntityType: 'Dropbox', AssociatedEntityId: 9, Link: '/due' } },
          { CalendarEventId: 11, Title: 'Lab 1 - Availability Ends', OrgUnitId: 10, OrgUnitName: 'A', StartDateTime: later, EndDateTime: later, IsAssociatedWithEntity: true, AssociatedEntity: { AssociatedEntityType: 'Dropbox', AssociatedEntityId: 9, Link: '/lock' } },
          { CalendarEventId: 12, Title: 'Holiday', OrgUnitId: 10, OrgUnitName: 'A', StartDateTime: null, EndDateTime: null, StartDay: '2026-12-05', EndDay: '2026-12-05', IsAllDayEvent: true, IsAssociatedWithEntity: false },
        ], Next: null }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
  calCtx.globalThis = calCtx;
  vm.createContext(calCtx);
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/client.js'), 'utf8'), calCtx, { filename: 'client.js' });
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/data.js'), 'utf8'), calCtx, { filename: 'data.js' });
  const cal2 = await calCtx.BSX.data.calendar([10], Date.now(), Date.now() + 10 * 864e5);
  assert.strictEqual(cal2.length, 2, 'all-day event kept and associated events deduplicated');
  assert.strictEqual(cal2.find((e) => e.id === 10).title, 'Lab 1 - Due', 'Due event beats later Availability Ends');
  const hol = cal2.find((e) => e.id === 12);
  assert.strictEqual(hol.all_day, true);
  assert.strictEqual(hol.start_at, '2026-12-05');

  // 11) Duplicate-title files across modules are kept; syllabus attachment_url included.
  routes['/d2l/api/le/1.100/20/content/toc'] = { Modules: [
    { ModuleId: 1, Title: 'Week 1', IsHidden: false, Topics: [{ TopicId: 101, Title: 'Slides.pdf', TypeIdentifier: 'File', Url: '/w1/Slides.pdf' }], Modules: [] },
    { ModuleId: 2, Title: 'Week 2', IsHidden: false, Topics: [{ TopicId: 102, Title: 'Slides.pdf', TypeIdentifier: 'File', Url: '/w2/Slides.pdf' }], Modules: [] },
  ] };
  const dupFiles = await data.files(20);
  assert.deepStrictEqual(Array.from(dupFiles, (f) => `${f.id}:${f.module}`), ['101:Week 1', '102:Week 2'], 'duplicate-title files kept by id');
  routes['/d2l/api/le/1.100/20/overview'] = { Description: { Html: '<p>Hi</p>', Text: 'Hi' }, HasAttachment: true };
  assert.strictEqual((await data.syllabus(20)).attachment_url, '/d2l/api/le/1.100/20/overview/attachment');

  // 12) client.js: send() throws 401 & calls forget() on login redirect / text/html; 429 retries; token fallback; lpBookmarked guard; user change.
  let forgottenWrites = [];
  let retryCount = 0;
  let xsrfFetched = false;
  let bookmarkPages = 0;
  let whoamiResp = { Identifier: '99', FirstName: 'NewUser' };
  const cStore = {
    [savedKey]: {
      userId: '42',
      entries: {
        '/d2l/api/versions/': { at: Date.now(), json: JSON.stringify(routes['/d2l/api/versions/']) },
        '/d2l/api/lp/1.64/users/whoami': { at: Date.now(), json: JSON.stringify({ Identifier: '42', FirstName: 'OldUser' }) },
        '/d2l/api/le/1.100/secret': { at: Date.now(), json: JSON.stringify({ private: true }) },
      },
    },
  };
  const cKept = fakeStorage(cStore);
  const cCtx = {
    ...ctx,
    BSX: undefined,
    localStorage: { getItem: () => null },
    chrome: { storage: { local: {
      ...cKept,
      set: async (o) => { forgottenWrites.push(o); return cKept.set(o); },
    } } },
    fetch: async (p, opts = {}) => {
      if (p === '/d2l/api/versions/') return { ok: true, status: 200, json: async () => routes[p] };
      if (p === '/d2l/lp/auth/xsrf-tokens') { xsrfFetched = true; return { ok: true, status: 200, json: async () => ({ referrerToken: 'fb-xsrf' }) }; }
      if (p === '/d2l/lp/auth/oauth2/token') return { ok: opts.headers['X-Csrf-Token'] === 'fb-xsrf', status: 200, json: async () => ({ access_token: 'fb-tok' }) };
      if (opts.method === 'POST' && p.endsWith('/login-html')) {
        return { ok: true, status: 200, url: 'https://x.brightspace.com/d2l/login?sessionExpired=1', headers: { get: (k) => (/content-type/i.test(k) ? 'text/html; charset=utf-8' : null) }, text: async () => '<html>Sign in</html>' };
      }
      if (opts.method === 'POST' && p.endsWith('/html-only')) {
        return { ok: true, status: 200, url: p, headers: { get: (k) => (/content-type/i.test(k) ? 'text/html' : null) }, text: async () => '<html>Login</html>' };
      }
      if (p === '/d2l/api/le/1.100/rate-limited') {
        retryCount++;
        if (retryCount < 3) return { ok: false, status: 429, headers: { get: (k) => (/retry-after/i.test(k) ? '0' : null) }, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (p.startsWith('/d2l/api/lp/1.64/loop/')) {
        bookmarkPages++;
        return { ok: true, status: 200, json: async () => ({ PagingInfo: { Bookmark: 'same', HasMoreItems: true }, Items: [{ n: bookmarkPages }] }) };
      }
      if (p === '/d2l/api/lp/1.64/users/whoami') return { ok: true, status: 200, json: async () => whoamiResp };
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
  cCtx.globalThis = cCtx;
  vm.createContext(cCtx);
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/client.js'), 'utf8'), cCtx, { filename: 'client.js' });
  // 429 retries up to 2 times and succeeds on attempt 3.
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await cCtx.BSX.client.le('rate-limited'))), { ok: true });
  assert.strictEqual(retryCount, 3, '429 retried twice before succeeding');
  // lpBookmarked stops on repeated bookmark.
  const looped = await cCtx.BSX.client.lpBookmarked('loop/');
  assert.strictEqual(looped.length, 2, 'lpBookmarked stops when bookmark repeats');
  // send() throws 401 on login redirect HTML and uses xsrf-tokens fallback; calls forget() immediately.
  await assert.rejects(() => cCtx.BSX.client.send('login-html', { body: '{}', type: 'application/json' }), (e) => e.status === 401);
  assert.strictEqual(xsrfFetched, true, 'token() fell back to /d2l/lp/auth/xsrf-tokens');
  assert.ok(forgottenWrites.some((w) => w['bsxUser:x.brightspace.com'] && w['bsxUser:x.brightspace.com'].id === null), 'forget() voided the saved answers immediately');
  await assert.rejects(() => cCtx.BSX.client.send('html-only', { body: '{}', type: 'application/json' }), (e) => e.status === 401);

  // Shared-browser user change triggers forget() when fresh whoami returns a different Identifier.
  const uWrites = [];
  let uRedraws = 0;
  const uKept = fakeStorage(cStore);
  const uCtx = {
    ...cCtx,
    BSX: undefined,
    chrome: { storage: { local: {
      ...uKept,
      set: async (o) => { uWrites.push(o); return uKept.set(o); },
    } } },
  };
  uCtx.globalThis = uCtx;
  vm.createContext(uCtx);
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/client.js'), 'utf8'), uCtx, { filename: 'client.js' });
  uCtx.BSX.client.onChange(() => uRedraws++);
  assert.strictEqual((await uCtx.BSX.client.lp('users/whoami')).Identifier, '42');
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(uWrites.some((w) => w['bsxUser:x.brightspace.com']?.id === null), 'user change voided the saved answers at once');
  await new Promise((r) => setTimeout(r, 1100));
  assert.ok(!Object.keys(uKept.all).some((k) => k.endsWith('/secret')), 'the earlier student\'s answers are deleted');
  assert.strictEqual(uKept.all['bsxUser:x.brightspace.com'].id, '99');
  assert.ok(uKept.answers()['/d2l/api/lp/1.64/users/whoami'].json.includes('NewUser'), 'the new student\'s are kept');
  assert.strictEqual((await uCtx.BSX.client.lp('users/whoami')).Identifier, '99', 'new user cached after forget');
  assert.ok(uRedraws >= 1, 'listeners notified on user change');

  // 13) Gradescope & Ed: subjectKey edge cases, non-200 error state without caching, region-keyed Ed cache.
  assert.strictEqual(gs.subjectKey('CS-180'), 'CS180');
  assert.strictEqual(gs.subjectKey('CS 61A'), 'CS61A');
  assert.strictEqual(gs.subjectKey('PHYS 201L'), 'PHYS201L');
  assert.notStrictEqual(gs.subjectKey('MA 16010'), gs.subjectKey('MA 16020'), '5-digit non-00 numbers do not collide');
  assert.strictEqual(gs.subjectKey('Fall 2026 CS 18000'), 'CS180', 'term prefix skipped');
  assert.strictEqual(edr.subjectKey('CS-61A'), 'CS61A');
  assert.notStrictEqual(edr.subjectKey('MA 16010'), edr.subjectKey('MA 16020'));

  let gsCalls = 0;
  let gsResp = { status: 500, url: 'https://www.gradescope.com/account', html: 'Error' };
  let edCalls = 0;
  const intCtx = {
    console, URL, Date, Math, JSON, Promise, Map, Set, BSX: {},
    chrome: { runtime: { sendMessage: async (m) => {
      if (m.type === 'bsx-gradescope') { gsCalls++; return gsResp; }
      if (m.type === 'bsx-ed') { edCalls++; return { json: { courses: [{ course: { id: edCalls, code: 'CS 180', name: 'Intro', status: 'active' } }] } }; }
      return {};
    } } },
  };
  intCtx.globalThis = intCtx;
  vm.createContext(intCtx);
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/gradescope.js'), 'utf8'), intCtx, { filename: 'gradescope.js' });
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/ed.js'), 'utf8'), intCtx, { filename: 'ed.js' });
  assert.strictEqual((await intCtx.BSX.gradescope.forCourse({ id: 1, course_code: 'CS 180', name: 'CS 180' })).state, 'error', 'HTTP 500 yields error state');
  gsResp = { status: 200, url: 'https://www.gradescope.com/', html: 'Home' };
  assert.strictEqual((await intCtx.BSX.gradescope.forCourse({ id: 1, course_code: 'CS 180', name: 'CS 180' })).state, 'signed_out', '500 was not cached; redirect to / is signed_out');
  gsResp = { status: 200, url: 'https://idp.purdue.edu/saml', html: 'SSO' };
  assert.strictEqual((await intCtx.BSX.gradescope.forCourse({ id: 1, course_code: 'CS 180', name: 'CS 180' })).state, 'signed_out', 'SSO redirect is signed_out');
  assert.strictEqual(gsCalls, 3, 'error and signed_out responses were not cached');

  // Gradescope parseAssignments & submitted check (trailing "Late" badge, "Unlinked"/"-" not submitted).
  intCtx.DOMParser = class {
    parseFromString(html) {
      if (html === 'ACC') {
        const a = { getAttribute: () => '/courses/5', querySelector: (s) => ({ textContent: s.includes('shortname') ? 'CS-180' : 'Intro' }) };
        return { querySelectorAll: () => [a] };
      }
      const mkRow = (title, status) => ({
        querySelector: (s) => (s === 'th' ? { textContent: title, querySelector: () => null } : null),
        querySelectorAll: (s) => (s === 'td' ? [{ textContent: status }, { querySelectorAll: () => [] }] : []),
      });
      return { querySelectorAll: () => [mkRow('HW1', '8.0 / 10.0 Late'), mkRow('HW2', 'Unlinked'), mkRow('HW3', '-'), mkRow('HW4', 'Submitted'), mkRow('HW5', 'Not Graded')] };
    }
  };
  let gsStep = 0;
  intCtx.chrome.runtime.sendMessage = async (m) => {
    if (m.type === 'bsx-gradescope') {
      gsStep++;
      if (m.path === '/account') return { status: 200, url: 'https://www.gradescope.com/account', html: 'ACC' };
      return { status: 200, url: 'https://www.gradescope.com/courses/5', html: 'COURSE' };
    }
    edCalls++;
    return { json: { courses: [{ course: { id: edCalls, code: 'CS 180', name: 'Intro', status: 'active' } }] } };
  };
  const gsOk = await intCtx.BSX.gradescope.forCourse({ id: 1, course_code: 'CS 180', name: 'CS 180' });
  assert.strictEqual(gsOk.state, 'ok');
  assert.strictEqual(gsOk.items[0].grade.score, 8, 'score parsed with trailing Late text');
  assert.strictEqual(gsOk.items[0].submitted, true);
  assert.strictEqual(gsOk.items[1].submitted, false, 'Unlinked is not submitted');
  assert.strictEqual(gsOk.items[2].submitted, false, 'dash is not submitted');
  assert.strictEqual(gsOk.items[3].submitted, true, 'Submitted is submitted');
  assert.strictEqual(gsOk.items[4].submitted, false, 'Not Graded is not submitted');

  const usCourses = await intCtx.BSX.ed.courses('us');
  const auCourses = await intCtx.BSX.ed.courses('au');
  assert.notStrictEqual(usCourses[0].id, auCourses[0].id, 'Ed caches separately per region');
  assert.strictEqual(edCalls, 2);
  intCtx.BSX.ed.clear();
  await intCtx.BSX.ed.courses('us');
  assert.strictEqual(edCalls, 3, 'Ed clear() invalidates region cache');

  // 14) 401/429 errors surface through courseTotals/perCourse instead of being swallowed.
  const errCtx = {
    ...ctx,
    BSX: undefined,
    fetch: async (p) => {
      if (p === '/d2l/api/versions/') return { ok: true, status: 200, json: async () => routes[p] };
      return { ok: false, status: 401, json: async () => ({}) };
    },
  };
  errCtx.globalThis = errCtx;
  vm.createContext(errCtx);
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/client.js'), 'utf8'), errCtx, { filename: 'client.js' });
  vm.runInContext(fs.readFileSync(path.join(ext, 'src/data.js'), 'utf8'), errCtx, { filename: 'data.js' });
  await assert.rejects(() => errCtx.BSX.data.courseTotals([{ id: 10 }]), (e) => e.status === 401, 'courseTotals rethrows 401');
  await assert.rejects(() => errCtx.BSX.data.recentAnnouncements([{ id: 10, name: 'A' }]), (e) => e.status === 401, 'perCourse rethrows 401');

  console.log('data tests ok,', calls.length, 'requests');
})().catch((e) => { console.error('DATA TESTS FAILED', e); process.exit(1); });
