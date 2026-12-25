// Layer 3, part 3: everything inside a course.
(() => {
  const ui = BSX.ui;
  if (!ui) return;
  const { data } = BSX;
  const { h, ic, settings, nameOf, when, num, pct, courseHref, itemHref, bs, prose } = ui;

  const LABEL = { home: 'Home', announcements: 'Announcements', assignments: 'Assignments', discussions: 'Discussions', grades: 'Grades', people: 'People', files: 'Files', syllabus: 'Syllabus', quizzes: 'Quizzes', modules: 'Modules' };
  const KIND = {
    assignment: { icon: 'assignment', label: 'Assignment', group: 'Assignments' },
    quiz: { icon: 'quiz', label: 'Quiz', group: 'Quizzes' },
    discussion: { icon: 'discussion', label: 'Discussion', group: 'Discussions' },
  };
  const TYPE_ICON = { File: 'file', Link: 'link', 'External tool': 'external', Assignment: 'assignment', Quiz: 'quiz', Discussion: 'discussion', 'Course home': 'home', Syllabus: 'syllabus', 'Module overview': 'module' };
  const VIEWABLE = new Set(['File', 'Link', 'External tool', 'Course home', 'Module overview']); // module items with a page inside the wrapper

  // The course's content plus a first "Course Home" module: the instructor's Brightspace
  // homepage (shown in a frame, so its widgets and welcome text stay as they made them)
  // and the syllabus when there is one.
  // A "Pinned" module comes first of all when the student has pinned entries (see pinMenu).
  async function courseModules(course, { withPinned = true } = {}) {
    // Outside work for text-id pins is asked for now, alongside the modules; the 4 s wait
    // below still starts only once the modules are in.
    const outsideWork = withPinned && pinsOf(course.id).some((id) => typeof id === 'string')
      ? ui.externalWork([course]).then((kept) => [...kept, ...[...(ui.folded.get(course.id)?.values() || [])].flat()]).catch(() => [])
      : null;
    const list = await data.modules(course.id);
    const items = [{ id: 0, title: 'Course homepage', type: 'Course home', unread: false, locked: false, url: bs.home(course.id), html_url: bs.home(course.id) }];
    // Always listed: the syllabus page shows the school's syllabus tool or the course overview.
    items.push({ id: -1, title: 'Syllabus', type: 'Syllabus', unread: false, locked: false, url: '', html_url: courseHref(course.id, 'syllabus') });
    const all = [{ id: 'home', name: 'Course Home', depth: 0, locked: false, items }, ...list];
    if (!withPinned) return all;
    // Pinned entries, in the order they were pinned, found wherever they sit now. An entry
    // that no longer exists simply drops out. Pinned outside work (Ed, Gradescope; its pin is
    // its text id) is looked up on those sites, waiting a few seconds at most.
    const byId = new Map(all.flatMap((m) => m.items.map((i) => [i.id, i])));
    if (outsideWork) {
      const outside = await Promise.race([
        outsideWork,
        new Promise((r) => setTimeout(() => r([]), 4000)),
      ]);
      for (const x of outside) byId.set(x.source_id, { id: x.source_id, title: x.name, type: x.source, external: x });
    }
    const found = pinsOf(course.id).map((id) => byId.get(id)).filter(Boolean);
    return found.length ? [{ id: 'pinned', name: 'Pinned', depth: 0, locked: false, items: found }, ...all] : all;
  }

  // ---- pins --------------------------------------------------------------------
  const pinsOf = (courseId) => (settings.pins && Array.isArray(settings.pins[courseId]) ? settings.pins[courseId] : []);
  function setPinned(courseId, itemId, on) {
    settings.pins = settings.pins || {};
    const now = pinsOf(courseId).filter((id) => id !== itemId);
    settings.pins[courseId] = on ? [...now, itemId] : now;
    if (!settings.pins[courseId].length) delete settings.pins[courseId];
    ui.saveSettings();
    ui.flash(on ? 'Pinned to the top of this course.' : 'Unpinned.');
    ui.render();
  }
  // The ⋮ menu on the left of a module entry.
  const pinMenu = (courseId, i) => {
    const pinned = pinsOf(courseId).includes(i.id);
    return ui.menu(`More for ${i.title}`, [{ label: pinned ? 'Unpin' : 'Pin', onclick: () => setPinned(courseId, i.id, !pinned) }]);
  };
  // ---- module order ------------------------------------------------------------
  // The student's own order for the course's modules (src/modorder.js), on the Modules page and
  // course Home. Previous/Next on an item keep Brightspace's order.
  const orderOf = (courseId) => (settings.moduleOrder && Array.isArray(settings.moduleOrder[courseId]) ? settings.moduleOrder[courseId] : []);
  // ids: the new order ([] = Brightspace's own). moved: the module to keep in view, if any.
  async function setModuleOrder(courseId, ids, moved = null) {
    settings.moduleOrder = settings.moduleOrder || {};
    if (ids.length) settings.moduleOrder[courseId] = ids;
    else delete settings.moduleOrder[courseId];
    ui.saveSettings();
    await ui.render();
    if (moved == null) return ui.flash('Modules are back in the course’s order.');
    // Back on the moved module's ⋮, so it can move again straight away.
    const btn = ui.appEl()?.querySelector(`details.group[data-module="${CSS.escape(String(moved))}"] > summary .gmenu .iconbtn`);
    if (btn) {
      btn.focus({ preventScroll: true });
      btn.scrollIntoView({ block: 'nearest' });
    }
  }
  // A module's ⋮ menu (in its header): Move up / down / to top / to bottom among the modules
  // beside it. `list` is Brightspace's order, `shown` the order on the page. Null (no ⋮) when
  // the module cannot move: Pinned, or the only module at its level.
  function moduleMenu(courseId, list, shown, m) {
    const place = BSX.modorder ? BSX.modorder.placeOf(shown, m.id) : null;
    const move = (where, label) => ({ label, onclick: () => {
      const ids = BSX.modorder.moveModule(list, orderOf(courseId), m.id, where);
      if (ids) setModuleOrder(courseId, ids, m.id);
    } });
    const items = !place ? [] : [
      place.at > 0 ? move('up', 'Move up') : null,
      place.at < place.of - 1 ? move('down', 'Move down') : null,
      place.at > 0 ? move('top', 'Move to top') : null,
      place.at < place.of - 1 ? move('bottom', 'Move to bottom') : null,
    ].filter(Boolean);
    if (!items.length) return null;
    const menu = ui.menu(`More for ${m.name}`, items);
    const icon = menu.querySelector('.ic');
    if (icon) icon.style.transform = 'none'; // a closed module turns the icons in its header
    const stop = (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    // Clicks stay in the menu, so they don't open or close the module. Inline styles (not a
    // sheet): the header is bold, and the button should not make it taller.
    return h('span', { class: 'gmenu', style: 'font-weight:400;margin:-8px -6px -8px 0;display:inline-flex', onclick: stop, onkeydown: (ev) => (ev.key === ' ' || ev.key === 'Enter') && ev.stopPropagation() }, menu);
  }
  const whatIf = { on: false, courseId: null, overrides: new Map(), allItems: undefined, solver: undefined, addedGroups: [], addedItems: [], counted: {}, weights: {}, weigh: false, saved: null, nextId: 1 };
  let wiFocus = null;
  const hasEdToken = () => Boolean(settings.ed?.hasToken || settings.ed?.token);

  // ---- course navigation -----------------------------------------------------
  // The wrapper's own sections, then "See more" for the rest: Brightspace's tool groups (Course
  // Tools ends with Brightspace Home) and the course's external tools. Whether that part is open
  // is kept in settings.navMore; it opens anyway when the page on screen is one of its links.
  function courseNav(course, current) {
    // Is this link the page on screen: a wrapper page, or the Brightspace page in the frame view?
    const here = (href) => {
      const hash = location.hash;
      if (href.startsWith('#')) return hash === href;
      if (!hash.startsWith('#/open?u=')) return false;
      try {
        return decodeURIComponent(hash.slice('#/open?u='.length)) === href;
      } catch {
        return false;
      }
    };
    const more = h('div', { id: 'bsx-navmore' });
    const tools = h('div', { id: 'bsx-navtools' });
    let open = false;
    const show = (on) => {
      open = on;
      more.hidden = tools.hidden = !on;
      toggle.setAttribute('aria-expanded', String(on));
      toggle.replaceChildren(on ? 'See less' : 'See more', ic('down', 14));
    };
    const toggle = h('button', { class: 'navmore', type: 'button', 'aria-controls': 'bsx-navmore bsx-navtools', onclick: () => {
      show(!open);
      settings.navMore = open;
      ui.saveSettings();
    } });
    // The lists arrive later: "See more" shows only when there is something behind it.
    const fill = (box, nodes) => {
      box.replaceChildren(...nodes);
      if (nodes.some((n) => n.classList.contains('on'))) show(true);
      toggle.hidden = !more.childElementCount && !tools.childElementCount;
    };
    // Brightspace's Course Tools and the rest of its navigation bar (Class Progress and so
    // on). These are Brightspace pages; a click opens them inside the wrapper.
    // Grouped the way Brightspace's navigation bar groups them; loose links under "Course Tools".
    // Same-named groups are one group (case aside), shown with Brightspace's spelling.
    // Brightspace's own course home ends Course Tools (a group of its own, first, if there is none).
    const groupNodes = (list) => {
      let groups = new Map();
      for (const t of list) {
        const label = t.group || 'Course Tools';
        const key = label.toLowerCase();
        if (!groups.has(key)) groups.set(key, { label, items: [] });
        const g = groups.get(key);
        if (t.group) g.label = t.group;
        g.items.push(t);
      }
      if (!groups.has('course tools')) groups = new Map([['course tools', { label: 'Course Tools', items: [] }], ...groups]);
      groups.get('course tools').items.push({ title: 'Brightspace Home', url: bs.home(course.id), tip: 'The original Brightspace course home' });
      return [...groups.values()].flatMap((g) => [h('div', { class: 'sep' }, g.label), ...g.items.map((t) => h('a', { href: t.url, title: t.tip || `${t.title} (Brightspace)`, class: here(t.url) ? 'on' : null }, t.title))]);
    };
    show(Boolean(settings.navMore));
    fill(more, groupNodes([]));
    data.courseTools(course.id)
      .then((list) => fill(more, groupNodes(list)))
      .catch(() => {});
    data.externalTools(course.id)
      .then((list) => {
        const links = list.slice(0, 8).map((t) => {
          const href = courseHref(course.id, 'modules', t.id);
          return h('a', { href, class: here(href) ? 'on' : null }, t.title, ' ', ic('external', 13));
        });
        fill(tools, links.length ? [h('div', { class: 'sep' }, 'External tools'), ...links] : []);
      })
      .catch(() => {});
    return h('nav', { class: 'cnav', 'aria-label': 'Course navigation' },
      Object.keys(LABEL).map((key) => h('a', { href: courseHref(course.id, key === 'home' ? null : key), class: current === key ? 'on' : null }, LABEL[key])),
      toggle,
      more,
      tools);
  }

  ui.courseNav = courseNav; // also beside Brightspace pages shown in the frame view

  const metaBar = (pairs) => h('dl', { class: 'meta' }, pairs.filter((p) => p && p[1] != null && p[1] !== '').map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v))));
  const outButton = (label, href) => h('a', { class: 'btn primary', href }, label, ' ', ic('external', 14));
  const notFound = (what, id, section) => ({ body: [ui.empty(`That ${what} is no longer available.`), h('a', { href: courseHref(id, section) }, `Back to ${LABEL[section]}`)] });

  // ---- modules ---------------------------------------------------------------
  // `work` is the course's assignment list. A module item that is an assignment, quiz or
  // discussion with the same name opens the wrapper's page for it, with its due date.
  function workMatcher(work) {
    const byName = new Map();
    for (const a of work) {
      const k = `${a.kind}:${a.name.trim().toLowerCase()}`;
      byName.set(k, byName.has(k) ? null : a); // an ambiguous name matches nothing
    }
    return (i) => byName.get(`${i.type.toLowerCase()}:${i.title.trim().toLowerCase()}`) || null;
  }

  function moduleList(courseId, list, work) {
    const match = workMatcher(work);
    // Sub-modules are placed inside their parent, so collapsing a module hides everything under it.
    // Shown in the student's own order when they set one (see moduleMenu).
    const shown = BSX.modorder ? BSX.modorder.applyModuleOrder(list, orderOf(courseId)) : list;
    const roots = [];
    const stack = [];
    shown.forEach((m, at) => {
      const hasChildren = shown[at + 1] && shown[at + 1].depth > m.depth;
      const el = moduleBox(courseId, m, match, hasChildren, moduleMenu(courseId, list, shown, m));
      while (stack.length && stack[stack.length - 1].depth >= m.depth) stack.pop();
      if (stack.length) stack[stack.length - 1].el.append(el);
      else roots.push(el);
      stack.push({ depth: m.depth, el });
    });
    if (orderOf(courseId).length) roots.push(h('p', { class: 'small' }, h('button', { class: 'linkbtn', type: 'button', onclick: () => setModuleOrder(courseId, []) }, 'Reset module order')));
    return roots;
  }

  function moduleBox(courseId, m, match, hasChildren, menu = null) {
    return h('details', { class: 'group', open: true, 'data-module': String(m.id) },
        h('summary', null, ic('down', 16), h('span', { class: 'gname' }, m.name), m.locked ? ui.tag('locked') : null, menu),
        !m.items.length && hasChildren ? null : m.items.length
          ? m.items.map((i) => {
              if (i.external) return outsideRow(courseId, i.external);
              const a = match(i);
              const sub = a ? [a.due_at ? `Due ${when(a.due_at)}` : null, a.grade ? `${num(a.grade.score)}/${num(a.grade.points_possible)} pts` : a.points_possible != null ? `${num(a.points_possible)} pts` : null].filter(Boolean).join('  |  ') || i.type : i.type;
              return h('div', { class: 'irow' },
                pinMenu(courseId, i),
                h('span', { class: a ? 'iic ok' : 'iic' }, ic(TYPE_ICON[i.type] || 'item', 22)),
                h('div', { class: 'imid' }, h('a', { class: i.unread ? 't' : 't read', href: a ? itemHref(courseId, a) : VIEWABLE.has(i.type) ? courseHref(courseId, 'modules', i.id) : i.html_url }, i.title), h('div', { class: 'muted small' }, sub)),
                i.locked ? h('span', { class: 'muted' }, ic('lock', 16)) : a && a.grade ? h('span', { class: 'ok', title: 'Graded' }, ic('check', 18)) : i.unread ? h('span', { class: 'newdot', title: 'Not viewed yet' }) : null);
            })
          : h('div', { class: 'irow muted small' }, 'No items in this module.'));
  }

  // An outside site's own modules, arranged for the [Ed] module: "Other" (lessons with no
  // module) first, then exams, projects, homework, lessons, and anything else (such as
  // "Week 1") last. Modules that differ only by a number ("Homework 1",
  // "Homework 2") gathered under one parent named for them ("Homework"), in number order.
  // groups: [[module name, items]]. Returns [{ name, list } | { name, children: [[name, items]] }].
  const KIND_ORDER = [
    ['exams', /\b(exams?|midterms?|finals?|tests?)\b/i],
    ['projects', /\b(projects?|proj)\b/i],
    ['homework', /\b(homeworks?|hw\d*|hwk|problem sets?|psets?|assignments?)\b/i],
    ['lessons', /\b(lessons?|lectures?|readings?)\b/i],
  ];
  const kindRank = (name) => {
    if (/^other$/i.test(String(name).trim())) return 0;
    const at = KIND_ORDER.findIndex(([, re]) => re.test(name));
    return at < 0 ? KIND_ORDER.length + 1 : at + 1; // names of no known kind go last
  };
  // "Homework 3: Graphs" -> "Homework"; a name without a number is its own namesake.
  const namesake = (name) => {
    const m = String(name).match(/^(.*?)\s*(?:#|no\.?\s*)?\d+\b/i);
    return m && m[1].trim() ? m[1].trim().replace(/[\s:–-]+$/, '') : null;
  };
  // One collator each instead of a new one per localeCompare call in a sort.
  const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
  const byTitle = new Intl.Collator(undefined, { numeric: true }).compare;
  // A group's name in the plural: "Homework" -> "Homeworks", "Quiz" -> "Quizzes",
  // "Activity" -> "Activities"; a name already ending in s is left alone.
  const plural = (word) => {
    const w = String(word);
    if (/s$/i.test(w)) return w;
    if (/(x|z|ch|sh)$/i.test(w)) return `${w}${/z$/i.test(w) && !/zz$/i.test(w) ? 'z' : ''}es`;
    if (/[^aeiou]y$/i.test(w)) return `${w.slice(0, -1)}ies`;
    return `${w}s`;
  };
  function arrangeModules(groups) {
    const families = new Map();
    for (const [name, list] of groups) {
      const base = namesake(name);
      const key = base ? base.toLowerCase() : `\u0000${name}`;
      if (!families.has(key)) families.set(key, { base: base || name, members: [] });
      families.get(key).members.push([name, list]);
    }
    const entries = [...families.values()].map((f) =>
      f.members.length > 1
        ? { name: plural(f.base), children: f.members.sort(([a], [b]) => byName(a, b)) }
        : { name: f.members[0][0], list: f.members[0][1] });
    return entries.sort((a, b) => kindRank(a.name) - kindRank(b.name) || byName(a.name, b.name));
  }

  // One piece of outside work as a module entry, with the same ⋮ (Pin) as course entries.
  // Its pin is its text id (such as "ed-777-12"), so it never clashes with a Brightspace id.
  function outsideRow(courseId, x) {
    const done = Boolean(x.submitted || (x.grade && x.grade.score != null));
    const late = !done && x.due_at && Date.parse(x.due_at) < Date.now();
    const sub = [x.source, x.due_at ? `Due ${when(x.due_at)}` : 'No due date', x.grade ? `${num(x.grade.score)}/${num(x.grade.points_possible)} pts` : null, x.into ? `Shown with “${x.into}”` : null].filter(Boolean).join('  |  ');
    return h('div', { class: 'irow' },
      pinMenu(courseId, { id: x.source_id, title: x.name }),
      h('span', { class: done ? 'iic ok' : 'iic' }, ic('assignment', 22)),
      h('div', { class: 'imid' }, ui.itemLink(x), h('div', { class: 'muted small' }, sub)),
      h('span', { class: `small nowrap ${done ? 'ok' : late ? 'bad' : 'muted'}` }, x.status || ''));
  }

  // Work imported from outside sites, as one module per site ("[Ed]", "[Gradescope]") after
  // the course's own modules. Items folded into a Brightspace assignment are listed too,
  // marked with the assignment they are shown as. Loads on its own, so a slow site never
  // holds up the page.
  function sourceModules(course) {
    return ui.lazy(ui.externalWork([course]).catch(() => []), (kept) => {
      const folded = [...(ui.folded.get(course.id)?.values() || [])].flat();
      const bySource = new Map();
      for (const x of [...kept, ...folded]) {
        if (!bySource.has(x.source)) bySource.set(x.source, []);
        bySource.get(x.source).push(x);
      }
      const row = (x) => outsideRow(course.id, x);
      // The site's own order (Ed: its modules, then lessons by index; Gradescope: its table),
      // falling back to due date for anything without one.
      const dueMs = new Map([...kept, ...folded].map((x) => [x, Date.parse(x.due_at || 8.64e15)]));
      const byOrder = (a, b) => {
        const x = a.order || [Infinity, Infinity];
        const y = b.order || [Infinity, Infinity];
        return x[0] - y[0] || x[1] - y[1] || dueMs.get(a) - dueMs.get(b);
      };
      const box = (name, kids, count) => h('details', { class: 'group', open: true },
        h('summary', null, ic('down', 16), h('span', { class: 'gname' }, name), h('span', { class: 'count' }, count)), kids);
      return [...bySource.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([source, items]) => {
        items.sort(byOrder);
        // Sites with their own modules (Ed) get them as sub-modules, arranged by kind.
        if (!items.some((x) => x.group)) return box(`[${source}]`, items.map(row), items.length);
        const groups = new Map();
        for (const x of items) {
          const name = x.group || 'Other';
          if (!groups.has(name)) groups.set(name, []);
          groups.get(name).push(x);
        }
        return box(`[${source}]`, arrangeModules([...groups.entries()]).map((e) =>
          e.children
            ? box(e.name, e.children.map(([n, list]) => box(n, list.map(row), list.length)), e.children.reduce((s, [, list]) => s + list.length, 0))
            : box(e.name, e.list.map(row), e.list.length)), items.length);
      });
    }, '');
  }

  // One module item shown inside the wrapper: a file in a viewer, an external tool in a
  // frame, or a link. Each keeps a button to the original, in case the frame stays blank.
  async function moduleItem(course, r) {
    const [list, work] = await Promise.all([courseModules(course, { withPinned: false }), data.assignments(course.id).catch(() => [])]); // Previous/Next follow the course's own order
    const match = workMatcher(work);
    const flat = list.flatMap((m) => m.items.map((i) => ({ ...i, module: m.name })));
    const at = flat.findIndex((i) => i.id === r.itemId);
    if (at < 0) return notFound('item', course.id, 'modules');
    const i = flat[at];
    const stepHref = (x) => {
      const a = match(x);
      return a ? itemHref(course.id, a) : VIEWABLE.has(x.type) ? courseHref(course.id, 'modules', x.id) : x.html_url;
    };
    const step = (j, label, icon, after) => (flat[j] ? h('a', { class: 'btn', href: stepHref(flat[j]), title: flat[j].title }, after ? null : ic(icon, 14), label, after ? ic(icon, 14) : null) : h('span'));
    const frame = (src, title) => h('iframe', { class: 'viewer', src, title, loading: 'lazy', referrerpolicy: 'same-origin' });

    let view;
    let open;
    if (i.type === 'Module overview') {
      // The module's own text and images, as the instructor wrote them (sanitised).
      view = h('div', { class: 'detail', style: 'margin-top:12px' }, prose(i.description_html, i.description));
      open = [];
    } else if (i.type === 'Course home') {
      view = frame(i.url, `${nameOf(course)} homepage`);
      const rawHome = i.html_url.includes('#brightspace') ? i.html_url : `${i.html_url}#brightspace`;
      open = [h('a', { class: 'btn', href: rawHome }, 'Open in Brightspace ', ic('external', 14))];
    } else if (i.type === 'File') {
      view = frame(i.file_url, i.title);
      open = [h('a', { class: 'btn', href: i.file_url.replace('?stream=true', ''), download: true, title: 'Save a copy' }, 'Download'), h('a', { class: 'btn', href: i.html_url }, 'Open in Brightspace ', ic('external', 14))];
    } else if (i.type === 'External tool') {
      const inside = ui.safeHref(i.url);
      const web = !inside ? ui.webHref(i.url) : null;
      const fallback = ui.safeHref(i.html_url);
      const launch = inside || fallback;
      if (launch) {
        view = [h('div', { class: 'banner' }, 'This tool is shown inside the page. If it stays blank, the tool does not allow that: use the button to open it in a new tab.'), frame(launch, i.title)];
        open = [h('a', { class: 'btn primary', href: web || launch, target: '_blank', rel: 'noopener noreferrer' }, 'Open in a new tab ', ic('external', 14))];
      } else if (web) {
        view = h('div', { class: 'linkcard' }, ic('external', 28), h('div', null, h('div', { class: 't' }, i.title), h('div', { class: 'muted small', style: 'overflow-wrap:anywhere' }, web)),
          h('a', { class: 'btn primary', href: web, target: '_blank', rel: 'noopener noreferrer' }, 'Open in a new tab ', ic('external', 14)));
        open = [h('a', { class: 'btn primary', href: web, target: '_blank', rel: 'noopener noreferrer' }, 'Open in a new tab ', ic('external', 14))];
      } else {
        view = ui.empty('This external tool has no valid launch address.');
        open = [];
      }
    } else {
      const inside = ui.safeHref(i.url);
      const outside = !inside ? ui.webHref(i.url) : null;
      const bsLink = ui.safeHref(i.html_url);
      view = h('div', { class: 'linkcard' }, ic('link', 28), h('div', null, h('div', { class: 't' }, i.title), h('div', { class: 'muted small', style: 'overflow-wrap:anywhere' }, outside || 'A page in Brightspace')),
        outside ? h('a', { class: 'btn primary', href: outside, target: '_blank', rel: 'noopener noreferrer' }, 'Open link ', ic('external', 14)) : (inside || bsLink) ? h('a', { class: 'btn primary', href: inside || bsLink }, 'Open in Brightspace') : null);
      open = bsLink ? [h('a', { class: 'btn', href: bsLink }, 'Open in Brightspace ', ic('external', 14))] : [];
    }
    return {
      crumb: i.title,
      body: h('article', { class: 'detail' },
        h('div', { class: 'dhead' }, h('div', null, h('h1', null, i.title), h('div', { class: 'muted small' }, `${i.type} · ${i.module}`)), h('div', { class: 'row' }, open)),
        view,
        h('div', { class: 'pager' }, step(at - 1, 'Previous', 'left', false), step(at + 1, 'Next', 'right', true))),
    };
  }

  async function modules(course, r) {
    if (r && r.itemId != null) return moduleItem(course, r);
    const [list, work] = await Promise.all([courseModules(course), data.assignments(course.id).catch(() => [])]);
    return { body: [list.length ? moduleList(course.id, list, work) : ui.empty('No content in this course yet.'), sourceModules(course), h('p', { class: 'small' }, h('a', { href: bs.content(course.id) }, 'Open Content in Brightspace'))] };
  }

  // ---- home ------------------------------------------------------------------
  async function home(course) {
    const [news, list, work] = await Promise.all([data.announcements(course.id), courseModules(course), data.assignments(course.id).catch(() => [])]);
    const recent = news.filter((a) => a.posted_at && Date.now() - Date.parse(a.posted_at) < 14 * ui.DAY).slice(0, 2);
    return {
      body: [
        recent.length
          ? h('div', { class: 'notice' }, h('div', { class: 'nhead' }, ic('announcement', 18), ' Recent Announcements'),
              recent.map((a) => h('a', { class: 'nrow', href: courseHref(course.id, 'announcements', a.id) }, h('span', { class: 't' }, a.title), h('span', { class: 'muted small' }, ui.clip(ui.plainOf(a.message_html, a.message), 110)), h('span', { class: 'muted small nowrap' }, when(a.posted_at)))))
          : null,
        list.length ? moduleList(course.id, list, work) : ui.empty('No content in this course yet.'),
      ],
      side: [
        h('div', { class: 'sidebtns' },
          h('a', { class: 'btn wide', href: courseHref(course.id, 'stream') }, ic('announcement', 16), 'View Course Stream'),
          h('a', { class: 'btn wide', href: '#/calendar' }, ic('calendar', 16), 'View Course Calendar'),
          // Shown only once the notification settings link is found on the Brightspace page.
          ui.lazy(data.notificationsLink(course.id).catch(() => null), (href) => (href ? h('a', { class: 'btn wide', href }, ic('inbox', 16), 'View Course Notifications') : null), '')),
        ui.todoSide([course], { labels: false, gradesHref: courseHref(course.id, 'grades'), only: course.id }),
      ],
    };
  }

  // ---- announcements -----------------------------------------------------------
  async function announcements(course, r) {
    const list = await data.announcements(course.id);
    if (r.itemId != null) {
      const a = list.find((x) => x.id === r.itemId);
      if (!a) return notFound('announcement', course.id, 'announcements');
      return { crumb: a.title, body: h('article', { class: 'detail' }, h('h1', null, a.title), h('div', { class: 'muted small' }, a.posted_at ? `Posted ${when(a.posted_at)}` : ''), prose(a.message_html, a.message),
        a.attachments.length ? [h('h2', { class: 'sect' }, 'Attachments'), h('ul', { class: 'filelist' }, a.attachments.map(fileItem))] : null) };
    }
    // Ed announcements for this course, when the Ed reader is on; they open on Ed.
    const fromEd = ui.lazy(ui.outsideAnnouncements([course]), (eds) => eds.length
      ? [h('h2', { class: 'sect' }, 'From Ed Discussion'), h('div', { class: 'rows' }, eds.map((a) => h('a', { class: 'arow', href: ui.webHref(a.html_url) || '#/', target: '_blank', rel: 'noopener noreferrer' },
          h('span', { class: 'avatar sm' }, ic('announcement', 18)),
          h('div', { class: 'imid' }, h('div', { class: 't' }, a.title, ' ', ic('external', 12), a.pinned ? ui.tag('pinned') : null, a.unread ? h('span', { class: 'newdot inline', title: 'Unread on Ed' }) : null), h('div', { class: 'muted small' }, ui.clip(a.message, 200))),
          h('div', { class: 'muted small nowrap' }, a.posted_at ? `Posted on ${when(a.posted_at)}` : ''))))]
      : null, '');
    if (!list.length) return { body: [ui.empty('No announcements in this course.'), fromEd] };
    const rows = list.map((a) => {
      const text = ui.plainOf(a.message_html, a.message);
      const el = h('a', { class: 'arow', href: courseHref(course.id, 'announcements', a.id) },
        h('span', { class: 'avatar sm' }, ic('announcement', 18)),
        h('div', { class: 'imid' }, h('div', { class: 't' }, a.title, a.pinned ? ui.tag('pinned') : null), h('div', { class: 'muted small' }, ui.clip(text, 200))),
        h('div', { class: 'muted small nowrap' }, a.posted_at ? `Posted on ${when(a.posted_at)}` : ''));
      return [el, `${a.title} ${text}`];
    });
    return { body: [h('div', { class: 'toolbar' }, ui.filterBox('Search announcements', rows)), h('div', { class: 'rows' }, rows.map((x) => x[0])), fromEd, h('p', { class: 'small' }, h('a', { href: bs.news(course.id) }, 'Open Announcements in Brightspace'))] };
  }

  // ---- assignments, quizzes, discussions (lists) -------------------------------
  // Where a piece of work stands, as Canvas labels it: 'late' (handed in after the due
  // date), 'missing' (past due, not graded, not handed in / attempted / posted), 'submitted',
  // or 'open' (not due yet). Null when it cannot be told.
  async function workState(courseId, a) {
    const due = a.due_at ? Date.parse(a.due_at) : null;
    const past = due != null && due < Date.now();
    if (a.kind === 'assignment') {
      const s = await data.submission(courseId, a.source_id);
      if (s.submitted) return due != null && s.submitted_at && Date.parse(s.submitted_at) > due ? 'late' : 'submitted';
      return a.grade ? null : past ? 'missing' : 'open';
    }
    if (a.grade) return null;
    if (a.kind === 'quiz') {
      const q = await data.quizAttempts(courseId, a.source_id);
      if (!q.known) return null;
      return q.attempts_used > 0 ? 'submitted' : past ? 'missing' : 'open';
    }
    if (a.kind === 'discussion') {
      if (due == null) return null;
      const posted = (await data.discussion(courseId, a.source_id))?.posts.some((p) => p.mine);
      return posted ? 'submitted' : past ? 'missing' : 'open';
    }
    return null;
  }
  // A small "missing" or "late" tag that fills in once the state is known.
  function stateTag(courseId, a) {
    const box = h('span');
    workState(courseId, a).then((st) => {
      if (st === 'missing' || st === 'late') box.replaceChildren(ui.tag(st, 'badt'));
    }).catch(() => {});
    return box;
  }

  // `unread`: also count the topic's unread posts (Discussions list only, as it reads each topic's
  // posts); the row then carries that count as a promise.
  function workRow(course, a, unread = false) {
    const courseId = course.id;
    const now = Date.now();
    const status = h('span', { class: 'small nowrap' });
    const fresh = h('span');
    const count = unread && a.kind === 'discussion'
      ? data.discussion(courseId, a.source_id).then((d) => {
          const n = data.unreadPosts(d?.posts);
          if (n) {
            fresh.title = `${n} unread post${n === 1 ? '' : 's'} in this topic`;
            fresh.append(ui.tag(`${n} unread`));
          }
          return n;
        }).catch(() => 0)
      : null;
    const show = (done, text) => {
      status.textContent = text;
      status.className = `small nowrap ${done ? 'ok' : a.due_at && Date.parse(a.due_at) < now ? 'bad' : 'muted'}`;
    };
    if (a.grade) show(true, 'Graded');
    workState(courseId, a).then((st) => {
      if (!st) return;
      if (st === 'late') {
        status.textContent = a.grade ? 'Graded · Late' : 'Late';
        status.className = 'small nowrap bad';
      } else if (!a.grade) show(st === 'submitted', { submitted: a.kind === 'quiz' ? 'Attempted' : a.kind === 'discussion' ? 'Posted' : 'Submitted', missing: 'Missing', open: a.kind === 'quiz' ? 'Not attempted' : a.kind === 'discussion' ? 'Not posted' : 'Not submitted' }[st]);
    }).catch(() => {});
    const possible = a.grade ? a.grade.points_possible : a.points_possible;
    const score = a.grade ? `${num(a.grade.score)}/${num(possible)} pts` : possible != null ? `-/${num(possible)} pts` : null;
    const sub = [a.forum, a.due_at ? h('span', null, h('b', null, 'Due'), ` ${when(a.due_at)}`) : 'No due date', score].filter(Boolean);
    const el = h('div', { class: 'irow' },
      h('span', { class: 'iic ok' }, ic(KIND[a.kind].icon, 22)),
      h('div', { class: 'imid' }, h('a', { class: 't', href: itemHref(courseId, a) }, a.name, fresh), h('div', { class: 'muted small' }, sub.map((s, i) => [i ? '  |  ' : null, s]), ui.alsoChips(course, a))),
      status);
    return [el, a.name, count];
  }

  function groupBox(title, rows) {
    if (!rows.length) return null;
    return h('details', { class: 'group', open: true }, h('summary', null, ic('down', 16), h('span', { class: 'gname' }, title), h('span', { class: 'count' }, rows.length)), rows.map((x) => x[0]));
  }

  async function workList(course, kind) {
    const section = kind ? ui.PLURAL[kind] : 'assignments';
    const [everything, groups] = await Promise.all([data.assignments(course.id), kind ? null : data.assignmentGroups(course.id).catch(() => new Map())]);
    const all = everything.filter((a) => !kind || a.kind === kind);
    const now = Date.now();
    const dueMs = new Map(all.map((a) => [a, Date.parse(a.due_at)])); // parsed once, not per comparison
    const byDue = (a, b) => dueMs.get(a) - dueMs.get(b);
    const rows = [];
    const make = (a) => {
      const row = workRow(course, a, kind === 'discussion');
      rows.push(row);
      return row;
    };

    let boxes;
    if (!kind && settings.asgBy === 'type') {
      const buckets = new Map();
      for (const a of all) {
        const name = (a.grade_item_id != null && groups.get(String(a.grade_item_id))) || KIND[a.kind].group;
        if (!buckets.has(name)) buckets.set(name, []);
        buckets.get(name).push(a);
      }
      boxes = [...buckets.entries()].map(([name, items]) => groupBox(name, items.sort((a, b) => (a.due_at && b.due_at ? byDue(a, b) : a.due_at ? -1 : b.due_at ? 1 : 0)).map(make)));
    } else {
      const label = kind ? KIND[kind].group : 'Assignments';
      boxes = [
        groupBox(`Upcoming ${label}`, all.filter((a) => a.due_at && dueMs.get(a) >= now).sort(byDue).map(make)),
        groupBox(`Undated ${label}`, all.filter((a) => !a.due_at).map(make)),
        groupBox(`Past ${label}`, all.filter((a) => a.due_at && dueMs.get(a) < now).sort(byDue).reverse().map(make)),
      ];
    }

    // Work that is graded outside Brightspace (Gradescope, publisher sites) shows as links.
    const external = kind
      ? null
      : ui.lazy(data.externalTools(course.id), (tools) =>
          tools.length
            ? h('details', { class: 'group', open: true }, h('summary', null, ic('down', 16), h('span', { class: 'gname' }, 'External Tools'), h('span', { class: 'count' }, tools.length)),
                tools.map((t) => h('div', { class: 'irow' }, h('span', { class: 'iic' }, ic('external', 22)), h('div', { class: 'imid' }, h('a', { class: 't', href: courseHref(course.id, 'modules', t.id) }, t.title), h('div', { class: 'muted small' }, 'Work and grades for this tool live outside Brightspace.')))))
            : null, '');

    const pick = (key, text) => h('button', { type: 'button', class: settings.asgBy === key ? 'on' : null, onclick: () => { settings.asgBy = key; ui.saveSettings(); ui.render(); } }, text);
    const original = { assignments: bs.assignments, quizzes: bs.quizzes, discussions: bs.discussions }[section](course.id);
    // Discussions list: the unread posts across all its topics, once every row has counted.
    const unreadTotal = kind === 'discussion'
      ? ui.lazy(Promise.all(rows.map((r) => r[2])).then((ns) => ns.reduce((s, n) => s + (n || 0), 0)), (n) => (n ? h('span', { class: 'muted small' }, `${n} unread post${n === 1 ? '' : 's'}`) : null), '')
      : null;
    return {
      body: [
        h('div', { class: 'toolbar' }, ui.filterBox(`Search ${LABEL[section].toLowerCase()}`, rows, () => {
          // A group with nothing left after filtering is hidden rather than shown empty.
          for (const box of boxes) if (box) box.hidden = !box.querySelector('.irow:not([hidden])');
        }), kind ? null : h('div', { class: 'seg' }, pick('date', 'Show by Date'), pick('type', 'Show by Type')), unreadTotal),
        all.length ? boxes : ui.empty(`No ${LABEL[section].toLowerCase()} in this course.`),
        kind ? null : gradescopeGroup(course),
        external,
        h('p', { class: 'small' }, h('a', { href: original }, `Open ${LABEL[section]} in Brightspace`)),
      ],
    };
  }

  // ---- Gradescope (optional) ----------------------------------------------------
  // Resolves to null when the reader is off or the course has no Gradescope link.
  async function gradescopeFor(course) {
    if (!settings.gradescope || !BSX.gradescope) return null;
    const tool = (await data.externalTools(course.id)).find((t) => /gradescope/i.test(t.title));
    if (!tool) return null;
    try {
      return { ...(await BSX.gradescope.forCourse(course)), launch: tool.html_url };
    } catch (e) {
      return { state: 'error', items: [], launch: tool.html_url, why: e.message || String(e) };
    }
  }

  const gradescopeNote = (g) =>
    g.state === 'signed_out' ? ['You are not signed in to Gradescope in this browser. ', h('a', { href: g.launch }, 'Open Gradescope from this course'), ' once, then press Refresh.']
    : g.state === 'no_permission' ? ['Your browser has not allowed this extension on gradescope.com yet. ', h('button', { class: 'btn', type: 'button', onclick: () => (globalThis.browser || globalThis.chrome)?.runtime?.sendMessage({ type: 'bsx-grant' }) }, 'Allow Gradescope access'), ' then press Refresh.']
    : g.state === 'no_match' ? 'No Gradescope course matching this one was found on your Gradescope account.'
    : g.state === 'error' ? `Gradescope could not be read. ${g.why || ''}`
    : null;

  const edNote = (state) =>
    state === 'no_permission' ? ['Your browser has not allowed this extension on edstem.org yet. ', h('button', { class: 'btn', type: 'button', onclick: () => (globalThis.browser || globalThis.chrome)?.runtime?.sendMessage({ type: 'bsx-grant', site: 'ed' }) }, 'Allow Ed access'), ' then press Refresh.']
    : state === 'bad_token' ? ['Ed did not accept your API token. ', h('a', { href: '#/connections' }, 'Replace it'), '.']
    : null;

  // Outside work for a course, one group per site, without the items folded into others.
  function gradescopeGroup(course) {
    const sources = Promise.all([gradescopeFor(course), ui.externalWork([course]).catch(() => [])]);
    return ui.lazy(sources, ([g, kept]) => {
      const now = Date.now();
      const groups = [];
      const ed = settings.ed?.on && hasEdToken() ? ui.edStatus() : null;
      const edDated = kept.filter((i) => i.source === 'Ed' && i.due_at);
      if (ed && (ed.state !== 'ok' || edDated.length)) {
        const note = edNote(ed.state);
        // Dated lessons only here; undated readings and slides are in the [Ed] module.
        const rows = edDated.map((i) => h('div', { class: 'irow' },
          h('span', { class: 'iic ok' }, ic('assignment', 22)),
          h('div', { class: 'imid' }, ui.itemLink(i), h('div', { class: 'muted small' }, i.due_at ? [h('b', null, 'Due'), ` ${when(i.due_at)}`] : 'No due date')),
          h('span', { class: `small nowrap ${i.submitted ? 'ok' : i.due_at && Date.parse(i.due_at) < now ? 'bad' : 'muted'}` }, i.status)));
        groups.push(h('details', { class: 'group', open: true },
          h('summary', null, ic('down', 16), h('span', { class: 'gname' }, 'Ed Discussion'), h('span', { class: 'count' }, rows.length)),
          note ? h('div', { class: 'irow muted small' }, h('span', null, note)) : null,
          rows));
      }
      // Edfinity: the course's assignments with their scores, and a note when they could not be read.
      const edf = settings.edfinity?.on ? ui.edfinityStatus() : null;
      if (edf && kept.some((i) => i.source === 'Edfinity')) {
        const rows = kept.filter((i) => i.source === 'Edfinity').map((i) => h('div', { class: 'irow' },
          h('span', { class: `iic ${i.submitted ? 'ok' : ''}` }, ic('assignment', 22)),
          h('div', { class: 'imid' }, ui.itemLink(i), h('div', { class: 'muted small' }, i.due_at ? [h('b', null, 'Due'), ` ${when(i.due_at)}`] : 'No due date')),
          h('span', { class: `small nowrap ${i.submitted ? 'ok' : i.due_at && Date.parse(i.due_at) < now ? 'bad' : 'muted'}` }, i.grade ? `${i.grade.score} / ${i.grade.points_possible ?? '–'}` : i.status)));
        groups.push(h('details', { class: 'group', open: true },
          h('summary', null, ic('down', 16), h('span', { class: 'gname' }, 'Edfinity'), h('span', { class: 'count' }, rows.length)),
          edf.stale ? h('div', { class: 'irow muted small' }, h('span', null, 'Read some time ago. ', h('a', { href: 'https://edfinity.com/registrations', target: '_blank', rel: 'noopener noreferrer' }, 'Open Edfinity'), ' to bring it up to date, then press Refresh.')) : null,
          rows));
      }
      if (!g) return groups;
      const shown = new Set(kept.filter((i) => i.source === 'Gradescope').map((i) => i.source_id));
      g = { ...g, items: g.items.filter((i) => shown.has(i.source_id)) };
      const note = gradescopeNote(g);
      const rows = g.items.map((i) => {
        const late = i.due_at && Date.parse(i.due_at) < now && !i.submitted;
        const score = i.grade ? `${num(i.grade.score)}/${num(i.grade.points_possible)} pts` : null;
        return h('div', { class: 'irow' },
          h('span', { class: 'iic ok' }, ic('assignment', 22)),
          h('div', { class: 'imid' }, ui.itemLink(i), h('div', { class: 'muted small' }, [i.due_at ? h('span', null, h('b', null, 'Due'), ` ${when(i.due_at)}`) : 'No due date', score].filter(Boolean).map((s, n) => [n ? '  |  ' : null, s]))),
          h('span', { class: `small nowrap ${i.submitted ? 'ok' : late ? 'bad' : 'muted'}` }, i.status));
      });
      return [h('details', { class: 'group', open: true },
        h('summary', null, ic('down', 16), h('span', { class: 'gname' }, 'Gradescope'), h('span', { class: 'count' }, g.items.length)),
        note ? h('div', { class: 'irow muted small' }, h('span', null, note)) : null,
        rows,
        !note && !rows.length ? h('div', { class: 'irow muted small' }, 'No other assignments in Gradescope.') : null), ...groups];
    }, '');
  }

  function gradescopeTable(course) {
    return ui.lazy(gradescopeFor(course), (g) => {
      if (!g) return null;
      const note = gradescopeNote(g);
      return [
        h('h2', { class: 'sect' }, 'Gradescope'),
        note ? h('p', { class: 'muted' }, note) : null,
        g.items.length
          ? h('div', { class: 'tablewrap' }, h('table', { class: 'grid' },
              h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Due'), h('th', { class: 'num' }, 'Score'), h('th', { class: 'num' }, 'Out of'), h('th', { class: 'num' }, '%'))),
              h('tbody', null, g.items.map((i) => h('tr', null,
                h('td', null, ui.itemLink(i), i.grade ? null : ui.tag(i.status)),
                h('td', { class: 'muted small nowrap' }, i.due_at ? when(i.due_at) : ''),
                h('td', { class: 'num' }, i.grade ? num(i.grade.score) : '–'),
                h('td', { class: 'num' }, i.points_possible != null ? num(i.points_possible) : ''),
                h('td', { class: 'num' }, i.grade ? pct(i.grade.score, i.grade.points_possible) : ''))))))
          : null,
        g.state === 'ok' ? h('p', { class: 'muted small' }, 'Read from Gradescope. These scores are not part of the Brightspace total above unless your instructor also posts them there.') : null,
      ];
    }, '');
  }

  // ---- assignment, quiz, discussion (detail) ------------------------------------
  function gradePanel(grade, possible) {
    return ui.sideSection('Grade', grade
      ? [h('div', { class: 'bigscore' }, num(grade.score), h('span', { class: 'muted' }, ` / ${num(grade.points_possible ?? possible)}`)), grade.displayed ? h('div', { class: 'muted small' }, grade.displayed) : null, grade.comment ? h('div', { class: 'quote small' }, grade.comment) : null]
      : h('div', { class: 'muted small pad' }, possible != null ? `Not graded yet. ${num(possible)} points possible.` : 'Not graded yet.'));
  }

  const SUBMIT_KIND = { 0: 'a file upload', 1: 'a text entry', 2: 'on paper', 3: 'in person', 4: 'a file upload or text entry' };
  const fileItem = (f) => h('li', null, ic('file', 16), ' ', f.url ? h('a', { href: f.url, download: f.name, title: `Download ${f.name}` }, f.name) : f.name, f.size != null ? h('span', { class: 'muted small' }, ` ${ui.bytes(f.size)}`) : null);
  const linkItem = (l) => {
    const href = ui.safeHref(l.url) || ui.webHref(l.url);
    return href ? h('li', null, ic('link', 16), ' ', h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, l.name)) : null;
  };

  // A rubric as Canvas shows it: one row per criterion, its ratings side by side, and
  // (once assessed) the chosen rating highlighted with the points and any comment.
  function rubricTable(rubric, result) {
    const outcome = new Map((result?.criteria || []).map((c) => [c.id, c]));
    // Group names are shown only when the criteria come from more than one group.
    const mixedGroups = new Set(rubric.criteria.map((c) => c.group)).size > 1;
    let total = 0;
    let max = 0;
    const rows = rubric.criteria.map((c) => {
      const o = outcome.get(c.id);
      const top = Math.max(0, ...c.levels.map((l) => l.points || 0));
      max += top;
      const chosen = o && o.level_id != null ? c.levels.find((l) => l.id === o.level_id) : null;
      const got = o ? o.score ?? chosen?.points ?? null : null;
      if (got != null) total += got;
      return h('tr', null,
        h('th', { scope: 'row' }, c.name, c.group && mixedGroups ? h('div', { class: 'muted small' }, c.group) : null),
        h('td', { class: 'ratings' }, c.levels.map((l) => h('div', { class: l === chosen ? 'rating on' : 'rating' },
          rubric.points && l.points != null ? h('div', { class: 'rpts' }, `${num(l.points)} pts`) : null,
          h('div', null, h('b', null, l.name)),
          l.description ? h('div', { class: 'muted small' }, l.description) : null)),
          o && o.feedback ? h('div', { class: 'cfb', style: 'flex-basis:100%;padding:0 10px 8px' }, o.feedback) : null),
        rubric.points ? h('td', { class: 'num' }, got != null ? `${num(got)} / ${num(top)} pts` : `${num(top)} pts`) : null);
    });
    const overall = result && result.level_id != null ? rubric.overall.find((l) => l.id === result.level_id) : null;
    return [
      h('div', { class: 'tablewrap' }, h('table', { class: 'rubric' },
        h('thead', null, h('tr', null, h('th', { colspan: rubric.points ? '3' : '2' }, rubric.name))),
        h('thead', null, h('tr', null, h('th', null, 'Criteria'), h('th', null, 'Ratings'), rubric.points ? h('th', { class: 'num' }, 'Pts') : null)),
        h('tbody', null, rows),
        rubric.points ? h('tfoot', null, h('tr', null, h('th', { colspan: '2' }, overall ? `Overall: ${overall.name}` : ''), h('th', { class: 'num' }, result ? `Total: ${num(result.score ?? total)} / ${num(max)}` : `Total points: ${num(max)}`))) : null)),
      result && result.feedback ? h('p', { class: 'cfb' }, result.feedback) : null,
    ];
  }

  // Canvas's "Start Assignment": choose a file, add a comment, submit. Brightspace takes one
  // file per submission; it is sent only when the student presses Submit.
  function submitBox(course, a, onDone) {
    // Brightspace takes one file per submission. Where it keeps every submission (rule 2),
    // several files are sent one after another, each as its own submission.
    const several = a.submissions_rule === 2;
    const allowedExt = a.allowed_extensions && a.allowed_extensions.length
      ? new Set(a.allowed_extensions.map((x) => String(x).trim().toLowerCase().replace(/^\./, '')).filter(Boolean))
      : null;
    const isAllowed = (name) => {
      const low = String(name || '').toLowerCase();
      for (const ext of allowedExt) if (low.endsWith(`.${ext}`)) return true;
      return false;
    };
    const file = h('input', { type: 'file', class: 'txt', multiple: several ? true : null, 'aria-label': several ? 'Files to submit' : 'File to submit', accept: a.allowed_extensions ? a.allowed_extensions.map((x) => (x.startsWith('.') ? x : `.${x}`)).join(',') : null });
    const uploaded = new Set();
    const fileKey = (f) => `${f.name}:${f.size}:${f.lastModified}`;
    file.addEventListener('change', () => uploaded.clear());
    const comment = h('textarea', { class: 'txt', rows: '3', 'aria-label': 'Comment' });
    const msg = h('div', { class: 'msg', role: 'status' });
    const go = h('button', { type: 'button', class: 'btn primary' }, 'Submit Assignment');
    const box = h('section', { class: 'submitbox', hidden: true },
      h('h2', null, a.submitted ? 'New Attempt' : 'File Upload'),
      h('label', null, several ? 'Files' : 'File', file),
      several ? h('div', { class: 'muted small' }, 'You can choose several files; each is handed in as its own submission.') : null,
      a.allowed_extensions ? h('div', { class: 'muted small' }, `Allowed: ${a.allowed_extensions.join(', ')}`) : null,
      a.submission_type === 4 ? h('div', { class: 'muted small' }, 'To submit a text entry instead, ', h('a', { href: a.html_url }, 'use Brightspace’s page'), '.') : null,
      h('label', null, 'Comment (optional)', comment),
      a.submissions_rule === 3 && a.submitted ? h('div', { class: 'muted small' }, 'This replaces your earlier submission.') : null,
      a.submissions_rule === 4 ? h('div', { class: 'muted small' }, 'Only one submission is allowed for this assignment.') : null,
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => (box.hidden = true) }, 'Cancel'), go),
      msg);
    go.addEventListener('click', async () => {
      const chosen = [...(file.files || [])];
      if (!chosen.length) {
        msg.className = 'msg bad';
        msg.textContent = 'Choose a file first.';
        return;
      }
      if (allowedExt && allowedExt.size) {
        const bad = chosen.filter((f) => !isAllowed(f.name));
        if (bad.length) {
          msg.className = 'msg bad';
          msg.textContent = `File type not allowed: ${bad.map((f) => f.name).join(', ')}. Allowed: ${a.allowed_extensions.join(', ')}.`;
          return;
        }
      }
      go.disabled = true;
      const pending = chosen.filter((f) => !uploaded.has(fileKey(f)));
      let sent = chosen.length - pending.length;
      try {
        let s = { submitted: true };
        for (const f of pending) {
          msg.className = 'msg';
          msg.textContent = chosen.length > 1 ? `Submitting ${f.name} (${sent + 1} of ${chosen.length})…` : `Submitting ${f.name}…`;
          s = await data.submit(course.id, a.source_id, f, sent ? '' : comment.value.trim());
          uploaded.add(fileKey(f));
          sent++;
        }
        msg.className = 'msg ok';
        msg.textContent = s.submitted ? `Submitted ${chosen.map((f) => f.name).join(', ')}.` : 'Sent. Brightspace has not listed it yet; check again in a moment.';
        ui.flash(s.submitted ? `Submission successful: ${a.name}` : `Sent ${a.name}. Brightspace has not listed it yet.`, 'ok');
        if (s.submitted && ui.confetti) ui.confetti(ui.colorOf ? [ui.colorOf(course.id)] : undefined); // in the course's colour
        setTimeout(() => { if (box.isConnected) onDone(); }, 600);
      } catch (e) {
        go.disabled = false;
        msg.className = 'msg bad';
        msg.replaceChildren(
          sent ? `${sent} of ${chosen.length} files were handed in before this one failed. ` : '',
          e && e.status === 403 ? 'Brightspace refused the submission (not permitted). ' : e && e.status === 401 ? 'Your Brightspace session has ended; sign in again. ' : `Brightspace did not accept the submission${e && e.status ? ` (${e.status})` : ''}. ${e && e.detail ? e.detail + ' ' : ''}`,
          h('a', { href: a.html_url }, 'Submit in Brightspace instead'), '.');
      }
    });
    return box;
  }

  async function assignmentDetail(course, r) {
    const a = await data.assignment(course.id, r.itemId);
    if (!a) return notFound('assignment', course.id, 'assignments');
    const late = a.due_at && Date.parse(a.due_at) < Date.now();
    const statusLine = a.submitted
      ? h('div', { class: 'substat ok' }, ic('check', 18), ' Submitted', a.submitted_at ? h('div', { class: 'muted small' }, when(a.submitted_at)) : null)
      : a.status === 'draft'
        ? h('div', { class: 'substat' }, 'Draft saved, not submitted')
        : h('div', { class: late ? 'substat bad' : 'substat' }, late ? 'Missing' : 'Not submitted');
    const files = a.submissions.flatMap((s) => s.files);
    const fb = a.feedback;
    const can = data.canSubmit(a);
    const box = can.ok ? submitBox(course, a, () => ui.reload()) : null;
    const head = can.ok
      ? h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn primary', onclick: () => { box.hidden = false; box.querySelector('input[type=file]').focus(); } }, a.submitted ? 'New Attempt' : 'Start Assignment'),
          h('a', { class: 'btn', href: a.html_url, title: 'Open the assignment in Brightspace' }, ic('external', 14)))
      : outButton(a.submitted ? 'View in Brightspace' : 'Open in Brightspace', a.html_url);
    // Rubric results without the rubric itself (not every folder lists it) still show their scores.
    const shown = new Set(a.rubrics.map((x) => x.id));
    const orphanResults = (fb?.rubrics || []).filter((x) => !shown.has(x.rubric_id));
    return {
      crumb: a.name,
      body: h('article', { class: 'detail' },
        h('div', { class: 'dhead' }, h('h1', null, a.name), head),
        metaBar([['Due', a.due_at ? when(a.due_at) : 'No due date'], ['Points', a.points_possible != null ? num(a.points_possible) : null], ['Submitting', SUBMIT_KIND[a.submission_type] || null], ['Available until', a.lock_at ? when(a.lock_at) : null]]),
        !can.ok && a.submission_type !== 2 && a.submission_type !== 3 ? h('div', { class: 'banner' }, can.why) : null,
        box,
        prose(a.description_html, a.description) || h('p', { class: 'muted' }, 'No additional details were added for this assignment.'),
        a.attachments.length || a.links.length ? [h('h2', { class: 'sect' }, 'Attached files'), h('ul', { class: 'filelist' }, a.attachments.map(fileItem), a.links.map(linkItem))] : null,
        a.rubrics.map((rb) => rubricTable(rb, (fb?.rubrics || []).find((x) => x.rubric_id === rb.id))),
        orphanResults.length ? [h('h2', { class: 'sect' }, 'Rubric results'), orphanResults.map((x) => h('p', null, x.score != null ? `Score: ${num(x.score)}` : '', x.feedback ? h('div', { class: 'cfb' }, x.feedback) : null))] : null),
      side: [
        ui.sideSection('Submission', [statusLine, files.length ? h('ul', { class: 'filelist' }, files.map(fileItem)) : null]),
        ui.lazy(ui.alsoOn(course, a), (list) => (list.length ? ui.sideSection('Also on', [list.map((x) => h('div', { class: 'todo' }, h('span', { class: 'todoic' }, ic('external', 18)), h('div', { class: 'tmid' }, h('a', { class: 't', href: ui.webHref(x.html_url) || '#/', target: '_blank', rel: 'noopener noreferrer' }, `${x.source}: ${x.name}`), h('div', { class: 'm' }, [x.status, x.auto ? 'matched automatically' : 'linked by you'].filter(Boolean).join(' · '))))), h('a', { class: 'sidelink small', href: '#/connections' }, 'Change matches')]) : null), ''),
        gradePanel(a.grade || (fb && fb.score != null ? { score: fb.score, points_possible: a.points_possible, displayed: '', comment: '' } : null), a.points_possible),
        fb && (fb.comment_html || fb.comment || fb.files.length || fb.links.length)
          ? ui.sideSection('Feedback', [prose(fb.comment_html, fb.comment), fb.files.length || fb.links.length ? h('ul', { class: 'filelist' }, fb.files.map(fileItem), fb.links.map(linkItem)) : null])
          : null,
      ],
    };
  }

  async function quizDetail(course, r) {
    const q = await data.quiz(course.id, r.itemId);
    if (!q) return notFound('quiz', course.id, 'quizzes');
    const allowed = q.attempts.allowed ?? q.allowed_attempts;
    const remaining = q.attempts.remaining ?? (allowed != null && q.attempts.known ? Math.max(0, allowed - q.attempts.attempts_used) : null);
    const attempts = q.attempts.known
      ? [h('div', null, h('b', null, `${q.attempts.attempts_used}`), allowed != null ? ` of ${allowed}` : '', ' completed'),
         q.attempts.in_progress ? h('div', { class: 'muted small' }, `${q.attempts.in_progress} in progress`) : null,
         h('div', { class: 'muted small' }, remaining != null ? `${remaining} remaining` : 'Unlimited attempts')]
      : null;
    const closed = q.lock_at && Date.parse(q.lock_at) < Date.now();
    const notOpen = q.unlock_at && Date.parse(q.unlock_at) > Date.now();
    return {
      crumb: q.name,
      body: h('article', { class: 'detail' },
        h('div', { class: 'dhead' }, h('h1', null, q.name), outButton(closed || notOpen ? 'View in Brightspace' : 'Take the Quiz in Brightspace', q.html_url)),
        metaBar([
          ['Due', q.real_due_at ? when(q.real_due_at) : 'No due date'],
          ['Points', q.grade ? num(q.grade.points_possible) : null],
          ['Available', q.unlock_at || q.lock_at ? `${q.unlock_at ? when(q.unlock_at) : 'now'} – ${q.lock_at ? when(q.lock_at) : 'no end'}` : null],
          ['Time Limit', q.time_limit != null ? `${q.time_limit} Minutes` : 'None'],
          ['Allowed Attempts', allowed != null ? String(allowed) : 'Unlimited'],
        ]),
        notOpen ? h('div', { class: 'banner' }, ic('lock', 16), ` This quiz is locked until ${when(q.unlock_at)}.`) : closed ? h('div', { class: 'banner' }, ic('lock', 16), ` This quiz closed ${when(q.lock_at)}.`) : null,
        q.description_html || q.description ? [h('h2', { class: 'sect' }, 'Description'), prose(q.description_html, q.description)] : null,
        q.instructions_html || q.instructions ? [h('h2', { class: 'sect' }, 'Instructions'), prose(q.instructions_html, q.instructions)] : null),
      side: [
        ui.sideSection('Attempts', h('div', { class: 'pad' }, attempts || h('span', { class: 'muted small' }, 'Brightspace does not report attempts for this quiz.'))),
        gradePanel(q.grade, null),
      ],
    };
  }

  // Canvas's reply box: a message (and a subject for a new thread), posted to Brightspace
  // only when the student presses Post Reply.
  function replyBox(course, d, parent) {
    const baseSubj = parent ? parent.subject || d.name : '';
    const replySubj = baseSubj ? (/^re:\s*/i.test(baseSubj) ? baseSubj : `Re: ${baseSubj}`) : '';
    const subject = h('input', { class: 'txt', type: 'text', 'aria-label': 'Subject', placeholder: 'Subject', value: replySubj });
    const message = h('textarea', { class: 'txt', rows: '5', 'aria-label': parent ? `Reply to ${parent.author}` : 'Reply', placeholder: 'Write a reply…' });
    const msg = h('div', { class: 'msg', role: 'status' });
    const go = h('button', { class: 'btn primary', type: 'button' }, 'Post Reply');
    const box = h('div', { class: 'replybox' },
      parent ? null : h('label', null, 'Subject', subject),
      h('label', null, parent ? `Reply to ${parent.author}` : 'Message', message),
      h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => box.remove() }, 'Cancel'), go),
      msg);
    go.addEventListener('click', async () => {
      const text = message.value.trim();
      if (!text) {
        msg.className = 'msg bad';
        msg.textContent = 'Write something first.';
        return;
      }
      go.disabled = true;
      msg.className = 'msg';
      msg.textContent = 'Posting…';
      try {
        await data.post(course.id, d.forum_id, d.source_id, { parentId: parent ? parent.id : null, subject: parent ? subject.value : subject.value.trim() || d.name, message: text });
        ui.flash(parent ? `Replied to ${parent.author}.` : 'Your post is up.');
        ui.reload();
      } catch (e) {
        go.disabled = false;
        msg.className = 'msg bad';
        msg.textContent = e && e.status === 403 ? 'Brightspace did not allow posting here (the topic may be locked).' : `Brightspace did not accept the post${e && e.status ? ` (${e.status})` : ''}. ${e && e.detail ? e.detail : ''}`;
      }
    });
    setTimeout(() => message.focus(), 0);
    return box;
  }

  function thread(posts, onReply) {
    const ids = new Set(posts.map((p) => p.id));
    const kids = new Map();
    const roots = [];
    for (const p of posts) {
      if (p.parent_id != null && ids.has(p.parent_id)) {
        if (!kids.has(p.parent_id)) kids.set(p.parent_id, []);
        kids.get(p.parent_id).push(p);
      } else roots.push(p);
    }
    const draw = (p, depth) => [
      h('div', { class: p.unread ? 'post unread' : 'post', style: `margin-left:${Math.min(depth, 5) * 28}px` },
        h('div', { class: 'phead' }, h('span', { class: 'avatar sm' }, (p.author || '?').slice(0, 1).toUpperCase()), h('div', null, h('div', { class: 't' }, p.author, p.mine ? ui.tag('you') : null, p.unread ? h('span', { class: 'newdot inline', title: 'Unread' }) : null), h('div', { class: 'muted small' }, when(p.posted_at)))),
        depth === 0 && p.subject ? h('div', { class: 'psub' }, p.subject) : null,
        prose(p.message_html, p.message),
        onReply ? h('button', { class: 'linkbtn', type: 'button', onclick: (ev) => { const post = ev.currentTarget.closest('.post'); if (!post.querySelector('.replybox')) post.append(onReply(p)); } }, ic('discussion', 14), ' Reply') : null),
      (kids.get(p.id) || []).map((k) => draw(k, depth + 1)),
    ];
    return roots.map((p) => draw(p, 0));
  }

  async function discussionDetail(course, r) {
    const d = await data.discussion(course.id, r.itemId);
    if (!d) return notFound('discussion', course.id, 'discussions');
    const canPost = !d.locked;
    const slot = h('div');
    // Collapsed like Canvas's "Reply" field until clicked.
    const opener = canPost ? h('button', { class: 'replyopen', type: 'button', onclick: () => { opener.hidden = true; const b = replyBox(course, d, null); b.querySelector('.btn:not(.primary)').addEventListener('click', () => (opener.hidden = false)); slot.append(b); } }, ic('discussion', 16), ' Reply') : null;
    return {
      crumb: d.name,
      body: h('article', { class: 'detail' },
        h('div', { class: 'dhead' }, h('h1', null, d.name), h('div', { class: 'row', style: 'align-items:center' }, d.locked ? ui.tag('locked') : null, d.html_url ? h('a', { class: 'btn', href: d.html_url }, 'Open in Brightspace ', ic('external', 14)) : null)),
        metaBar([['Forum', d.forum], ['Due', d.due_at ? when(d.due_at) : null], ['Points', d.points_possible != null ? num(d.points_possible) : null]]),
        prose(d.description_html, d.description),
        opener, slot,
        h('h2', { class: 'sect' }, d.posts.length ? `${d.posts.length} ${d.posts.length === 1 ? 'post' : 'posts'}` : 'Posts', d.posts.some((p) => p.unread) ? h('span', { class: 'muted small' }, ` · ${d.posts.filter((p) => p.unread).length} unread`) : null),
        d.posts.length ? thread(d.posts, canPost ? (p) => replyBox(course, d, p) : null) : ui.empty(d.must_post_first ? 'Post first to see your classmates’ replies.' : 'No posts yet. Be the first to reply.')),
    };
  }

  // ---- grades ------------------------------------------------------------------
  async function grades(course) {
    const id = course.id;
    if (whatIf.courseId !== id) {
      Object.assign(whatIf, { on: false, courseId: id, overrides: new Map(), allItems: undefined, solver: undefined, addedGroups: [], addedItems: [], counted: {}, weights: {}, weigh: false, saved: settings.gradePlans?.[id] || null, nextId: 1 });
      wiFocus = null;
    }
    // Outside sites are asked at once, alongside the gradebook (requests are shared, not repeated).
    const outsideWork = settings.gradescope || (settings.ed?.on && hasEdToken()) ? ui.externalWork([course]).catch(() => []) : null;
    const [g, work, courses] = await Promise.all([data.grades(id), data.assignments(id).catch(() => []), data.courses()]);
    // Switch between courses without leaving Grades, as Canvas's course menu does.
    const listed = ui.shownCourses(courses);
    const choices = listed.includes(course) || !courses.includes(course) ? listed : [...listed, course];
    const picker = h('select', { class: 'txt pick', 'aria-label': 'Course' }, choices.map((c) => h('option', { value: String(c.id), selected: c.id === id }, nameOf(c))));
    picker.addEventListener('change', () => (location.hash = courseHref(Number(picker.value), 'grades')));
    const byItem = new Map(work.filter((a) => a.grade_item_id != null).map((a) => [String(a.grade_item_id), a]));
    // Scores Brightspace has not posted but an outside copy has (Gradescope, folded into the
    // Brightspace assignment): used in their place, scaled to the item's points, and tagged.
    // Waits at most a few seconds (counted from here) for the outside sites.
    const outside = new Map();
    if (outsideWork) {
      await Promise.race([outsideWork, new Promise((r) => setTimeout(r, 4000))]);
      const bag = ui.folded.get(id);
      for (const group of g.groups) {
        for (const i of group.items) {
          if (i.value && i.value.score != null) continue;
          const a = byItem.get(String(i.id));
          const copy = a && (bag?.get(a.id) || []).find((c) => c.grade && c.grade.score != null);
          if (!copy) continue;
          const pp = i.value?.points_possible ?? i.points_possible;
          const score = pp > 0 && copy.grade.points_possible > 0 ? (copy.grade.score / copy.grade.points_possible) * pp : copy.grade.score;
          outside.set(i.id, { score, source: copy.source });
        }
      }
    }
    const base = new Map([...outside].map(([k, o]) => [k, o.score]));
    const canEstimate = g.system === 'Points' || g.system === 'Weighted';
    // The student's changes from an earlier visit (settings.gradePlans). A score typed for work
    // that has been graded, or graded differently, since then no longer stands.
    const realScore = (i) => (i.value && i.value.score != null ? i.value.score : outside.has(i.id) ? +outside.get(i.id).score.toFixed(2) : null);
    if (whatIf.saved) {
      const p = whatIf.saved;
      const scores = new Map();
      for (const i of g.groups.flatMap((x) => x.items)) {
        const o = p.overrides[i.id];
        if (o && (o.was ?? null) === realScore(i)) scores.set(i.id, o.s);
      }
      const used = [...p.groups, ...p.items].map((x) => Number(String(x.id).split('-').pop())).filter(Number.isFinite);
      Object.assign(whatIf, { saved: null, overrides: scores, addedGroups: p.groups.map((x) => ({ ...x })), addedItems: p.items.map((x) => ({ ...x })), counted: { ...p.counted }, weights: { ...p.weights }, weigh: p.weigh, nextId: Math.max(0, ...used) + 1 });
    }
    // Keep them: called after every change, writes only when something differs.
    const keepPlan = () => {
      const scoreOf = new Map(g.groups.flatMap((x) => x.items).map((i) => [i.id, realScore(i)]));
      const plan = BSX.gradetools.cleanPlan({ overrides: Object.fromEntries([...whatIf.overrides].map(([k, s]) => [k, { s, was: scoreOf.get(k) ?? null }])), counted: whatIf.counted, weights: whatIf.weights, weigh: whatIf.weigh, groups: whatIf.addedGroups, items: whatIf.addedItems });
      if (JSON.stringify(plan) === JSON.stringify(settings.gradePlans?.[id] || null)) return;
      settings.gradePlans = { ...(settings.gradePlans || {}) };
      if (plan) settings.gradePlans[id] = plan;
      else delete settings.gradePlans[id];
      ui.saveSettings();
    };
    // A points gradebook tried with weights (a syllabus that gives percentages) acts as a weighted one.
    const weighing = g.system === 'Points' && whatIf.on && whatIf.weigh;
    const weighted = g.system === 'Weighted' || weighing;
    const points = g.system === 'Points' && !weighing;
    // Items Brightspace marks "not counted" join the totals when the student says so.
    const anyExcluded = g.groups.some((x) => x.items.some((i) => i.excluded));
    g.count_excluded = Boolean(settings.countExcluded);
    if (g.count_excluded || base.size) g.estimate = data.estimate(g, base);
    const buildViewG = () => {
      const next = whatIf.on && canEstimate && data.withWhatIf
        ? data.withWhatIf(g, {
            groups: whatIf.addedGroups.map((cg) => ({ ...cg, name: (cg.name || '').trim() || 'New category' })),
            items: whatIf.addedItems,
            counted: whatIf.counted,
            weights: whatIf.weights,
            weigh: whatIf.weigh,
          })
        : g;
      next.count_excluded = g.count_excluded;
      return next;
    };
    let curG = buildViewG();
    const inputs = () => {
      const m = new Map([...base, ...(whatIf.on ? whatIf.overrides : [])]);
      if (whatIf.on) {
        for (const it of whatIf.addedItems) {
          if (it.score != null && Number.isFinite(it.score) && it.score >= 0) m.set(it.id, it.score);
        }
      }
      return m;
    };
    const hasWhatIfChanges = () => whatIf.on && (whatIf.weigh || Object.keys(whatIf.counted).length > 0 || Object.keys(whatIf.weights).length > 0 || whatIf.overrides.size > 0 || whatIf.addedGroups.length > 0 || whatIf.addedItems.length > 0);
    // In a course that counts an empty grade as 0, the total does too, unless the student
    // ticks "based only on graded assignments".
    // What-If works as in Canvas: a blank grade stays out of the total until a score is typed
    // into it (that option decides, not What-If). In a category with a drop rule, blanks are
    // dropped first, as Brightspace does.
    const allItems = BSX.gradetools.countsBlanks({ option: whatIf.allItems, nullIsZero: g.null_is_zero, canEstimate });
    const totalBox = h('div', { class: 'totalbox' });
    // The same total above the table, shown instead of the sidebar's on narrow screens.
    const totalTop = h('div', { class: 'totalbox top' });
    let drawSolver = null; // set once the "What do I need?" panel is built; follows What-If
    const blank = g.null_is_zero ? '0' : '–';
    const scoreText = (v, i) => (v && v.score != null ? num(v.score) : i && outside.has(i.id) ? num(outside.get(i.id).score) : blank);
    const weightsHost = weighted ? h('div') : null;
    function drawWeights() {
      if (!weightsHost) return;
      const named = curG.groups.filter((x) => x.name);
      if (!named.some((x) => x.weight != null)) {
        weightsHost.replaceChildren();
        return;
      }
      const sum = named.reduce((s, x) => s + (x.weight || 0), 0);
      const off = whatIf.on && Math.abs(sum - 100) > 0.05;
      weightsHost.replaceChildren(
        ui.sideSection('Assignments are weighted by group', [
          h('table', { class: 'grid tight' },
            h('thead', null, h('tr', null, h('th', null, 'Group'), h('th', { class: 'num' }, 'Weight'))),
            h('tbody', null, named.map((x) => h('tr', null, h('td', null, x.name, x.custom ? ui.tag('What-If') : null), h('td', { class: 'num' }, x.weight != null ? `${num(x.weight)}%` : ''))),
              whatIf.on ? h('tr', null, h('td', { class: 't dark' }, 'Total'), h('td', { class: 'num t dark' }, `${num(sum)}%`)) : null)),
          off ? h('p', { class: 'muted small' }, 'These don’t add up to 100%, so each counts in proportion.') : null])
      );
    }
    function refreshViewG() {
      curG = buildViewG();
      drawTotal();
      drawWeights();
    }
    const resetBtn = h('button', { type: 'button', class: 'btn wi-addbtn', title: 'Remove every What-If score, category, weight and count or ignore choice in this course', onclick: () => {
      Object.assign(whatIf, { overrides: new Map(), addedGroups: [], addedItems: [], counted: {}, weights: {}, weigh: false });
      keepPlan();
      ui.render();
    } }, 'Clear my changes');
    function drawTotal() {
      if (whatIf.on) keepPlan();
      resetBtn.hidden = !hasWhatIfChanges();
      // One tally gives the total, the drops and the groups on each What-If keystroke.
      const res = data.results(curG, inputs(), { allItems });
      const hyp = hasWhatIfChanges() || allItems ? res.estimate : null;
      const pair = (t) => (points ? h('div', { class: 'muted small' }, `${num(t.score)} / ${num(t.points_possible)} points`) : null);
      let kids;
      if (hyp) {
        const actual = g.final ? g.final.displayed || pct(g.final.score, g.final.points_possible) : g.estimate ? pct(g.estimate.score, g.estimate.points_possible) : 'not released';
        kids = [h('div', { class: 'tlabel' }, whatIf.on ? 'What-If Total' : g.null_is_zero ? 'Total (this course counts ungraded work as 0)' : 'Total, counting ungraded work as 0'), h('div', { class: 'bigscore hyp' }, pct(hyp.score, hyp.points_possible)), pair(hyp), h('div', { class: 'muted small' }, `Actual: ${actual}`)];
      } else if (g.final) {
        kids = [h('div', { class: 'tlabel' }, 'Total'), h('div', { class: 'bigscore' }, g.final.displayed || pct(g.final.score, g.final.points_possible) || '–'), g.final.points_possible ? h('div', { class: 'muted small' }, `${num(g.final.score)} / ${num(g.final.points_possible)}`) : null, h('div', { class: 'muted small' }, 'Released by the instructor')];
      } else if (g.estimate) {
        kids = [h('div', { class: 'tlabel' }, 'Total'), h('div', { class: 'bigscore' }, pct(g.estimate.score, g.estimate.points_possible)), pair(g.estimate), h('div', { class: 'muted small' }, 'Estimate from graded items, with dropped scores applied. Not official.')];
      } else {
        kids = [h('div', { class: 'tlabel' }, 'Total'), h('div', { class: 'muted' }, 'Not released by the instructor.')];
      }
      // Brightspace can apply calculations it does not show students (formulas, caps, attendance
      // rules), so an estimate here can be slightly off.
      if (!g.final && (hyp || g.estimate)) kids.push(h('div', { class: 'muted small tnote' }, 'Brightspace may apply calculations it doesn’t show students, so this can be slightly off. Your instructor’s gradebook and syllabus come first.'));
      kids = kids.filter(Boolean);
      totalBox.replaceChildren(...kids);
      totalTop.replaceChildren(...kids.map((n) => n.cloneNode(true)));
      markDropped(res);
      drawGroups(res);
      if (drawSolver) drawSolver();
    }
    // Scores a category's drop rule leaves out are struck through and tagged, as Canvas does.
    // Worked out again on every What-If change, since a new score can change what is dropped.
    const rowById = new Map(); // item id -> { tr, tag: its .droptag }
    function markDropped({ dropped, marked }) {
      for (const [itemId, { tr, tag, count, auto }] of rowById) {
        const on = dropped.has(itemId);
        if (count) count.checked = auto && !on;
        tr.classList.toggle('dropped', on);
        if (tag) {
          tag.hidden = !on;
          tag.title = marked.has(itemId) ? 'Dropped by Brightspace' : 'Dropped by this group’s rule (worked out here)';
        }
      }
    }

    // Category rows follow What-If and grading options: kept points and the category's grade as the total uses it.
    const groupCells = [];
    function drawGroups(res) {
      const results = canEstimate && (whatIf.on || allItems || g.count_excluded || base.size > 0) ? res.groups : null;
      const byGroupId = new Map();
      if (results) for (const [grp, r] of results) byGroupId.set(grp.id, r);
      for (const { groupId, cells, actual } of groupCells) {
        const r = byGroupId.get(groupId);
        const texts = r && r.computed ? [num(r.points), num(r.points_possible), pct(r.score, r.possible)] : actual;
        cells.forEach((c, n) => {
          c.textContent = texts[n];
          c.classList.toggle('hyp', Boolean(r && r.computed));
        });
      }
    }

    const nextItemName = () => {
      let n = whatIf.addedItems.length + 1;
      const used = new Set(whatIf.addedItems.map((x) => x.name));
      while (used.has(`What-If item ${n}`)) n++;
      return `What-If item ${n}`;
    };
    const isManualGroup = (grp) => !grp.name || grp.weight == null || grp.distribution === 0 || (grp.distribution == null && grp.items.some((x) => x.distribution === 0));
    const defaultPointsFor = (grp) => {
      if (!grp || !grp.items.length) return 100;
      const counts = new Map();
      let best = 100;
      let bestCount = 0;
      for (const item of grp.items) {
        const pp = item.value?.points_possible ?? item.points_possible;
        if (!(pp > 0)) continue;
        const c = (counts.get(pp) || 0) + 1;
        counts.set(pp, c);
        if (c >= bestCount) {
          bestCount = c;
          best = pp;
        }
      }
      return best;
    };
    const addCategory = () => {
      const sumW = curG.groups.reduce((s, grp) => s + (grp.name && grp.weight > 0 ? grp.weight : 0), 0);
      const weight = weighted ? (Math.max(0, Math.round((100 - sumW) * 100) / 100) || 10) : null;
      const cg = { id: `wi-g-${whatIf.nextId++}`, name: 'New category', weight, drop_lowest: 0, drop_highest: 0, distribution: 1 };
      whatIf.addedGroups.push(cg);
      whatIf.addedItems.push({ id: `wi-i-${whatIf.nextId++}`, groupId: cg.id, name: nextItemName(), score: 0, points_possible: 100, weight: null, bonus: false });
      if ((settings.gradeSort || 'group') !== 'group') {
        settings.gradeSort = 'group';
        ui.saveSettings();
      }
      wiFocus = cg.id;
      ui.render();
    };
    const addItemTo = (groupId) => {
      const grp = curG.groups.find((x) => x.id === groupId) || null;
      const manual = !grp || isManualGroup(grp);
      const item = { id: `wi-i-${whatIf.nextId++}`, groupId, name: nextItemName(), score: 0, points_possible: defaultPointsFor(grp), weight: weighted && manual ? 10 : null, bonus: false };
      whatIf.addedItems.push(item);
      wiFocus = item.id;
      ui.render();
    };

    // A weight the student can change: `key` as in whatIf.weights, `now` what is used, `real` the
    // course's own (typing that again, or nothing, takes the change back).
    const weightInput = (key, now, real, name) => {
      const input = h('input', { class: 'wi wi-wt', type: 'number', min: '0', max: '100', step: 'any', value: now != null ? String(now) : '', placeholder: real != null ? String(real) : '0', title: real != null ? `This course’s own weight: ${num(real)}%` : 'Weight', 'aria-label': `Weight percent for ${name}` });
      const mark = () => input.classList.toggle('changed', whatIf.weights[key] != null);
      input.addEventListener('input', () => {
        const n = input.value === '' ? null : Number(input.value);
        if (n != null && !(Number.isFinite(n) && n >= 0)) return;
        if (n == null || n === real) delete whatIf.weights[key];
        else whatIf.weights[key] = n;
        mark();
        refreshViewG();
      });
      mark();
      return h('label', { class: 'wi-meta wi-desktop' }, 'Weight', input, '%');
    };
    const shares = weighing ? data.pointShares(g) : {};
    const realWeight = new Map(g.groups.map((x) => [x.id, weighing ? shares[String(x.id)] : x.weight]));
    // The box that counts a grade or leaves it out. It shows what happens now (dropped and "not
    // counted" grades are unticked); a tick that only says the same is not kept as a choice.
    const countBox = (i) => {
      if (!whatIf.on || !canEstimate || data.whyNot(curG, { ...i, ignored: false, excluded: false })) return null;
      const input = h('input', { type: 'checkbox', class: 'wi-count', 'data-wi-focus': `count-${i.id}`, title: 'Count this grade in the total', 'aria-label': `Count ${i.name} in the total` });
      input.addEventListener('change', () => {
        const want = input.checked;
        delete whatIf.counted[i.id];
        const plain = buildViewG();
        const own = plain.groups.flatMap((x) => x.items).find((x) => x.id === i.id);
        const auto = Boolean(own) && (!own.excluded || plain.count_excluded) && !data.dropped(plain, inputs(), { allItems }).has(i.id);
        if (auto !== want) whatIf.counted[i.id] = want;
        keepPlan();
        wiFocus = `count-${i.id}`;
        ui.render();
      });
      return input;
    };

    const sortMode = settings.gradeSort || 'group';
    const rows = [];
    const flat = [];
    for (const group of curG.groups) {
      if (group.name || group.custom) {
        const v = group.value;
        const rule = data.dropRule(group);
        const cells = [h('td', { class: 'num' }, v ? num(v.score) : ''), h('td', { class: 'num' }, v ? num(v.points_possible) : ''), h('td', { class: 'num' }, v ? pct(v.score, v.points_possible) : '')];
        groupCells.push({ groupId: group.id, cells, actual: cells.map((c) => c.textContent) });
        if (group.custom) {
          const cg = whatIf.addedGroups.find((x) => x.id === group.id);
          const ruleSpan = h('span', { class: 'muted small wi-rule' }, rule ? `· ${rule}` : '');
          const nameIn = h('input', { class: 'wi-name', type: 'text', value: cg ? cg.name : group.name || '', 'data-wi-focus': group.id, 'aria-label': 'Category name', placeholder: 'Category name' });
          nameIn.addEventListener('input', () => {
            if (!cg) return;
            cg.name = nameIn.value;
            const live = curG.groups.find((x) => x.id === cg.id);
            if (live) live.name = cg.name.trim() || 'New category';
            keepPlan();
            drawWeights();
          });
          nameIn.addEventListener('blur', () => {
            if (!cg || cg.name.trim()) return;
            cg.name = 'New category';
            nameIn.value = cg.name;
            const live = curG.groups.find((x) => x.id === cg.id);
            if (live) live.name = cg.name;
            drawWeights();
          });
          let wtWrap = null;
          if (weighted && cg) {
            const wtIn = h('input', { class: 'wi wi-wt', type: 'number', min: '0', max: '100', step: 'any', value: cg.weight != null ? String(cg.weight) : '', 'aria-label': `Weight percent for ${cg.name || 'category'}` });
            wtIn.addEventListener('input', () => {
              const n = wtIn.value === '' ? null : Number(wtIn.value);
              if (n == null) {
                cg.weight = 0;
                refreshViewG();
              } else if (Number.isFinite(n) && n >= 0) {
                cg.weight = n;
                refreshViewG();
              }
            });
            wtWrap = h('label', { class: 'wi-meta wi-desktop' }, 'Weight', wtIn, '%');
          }
          let dropWrap = null;
          if (cg) {
            const dropIn = h('input', { class: 'wi wi-drop', type: 'number', min: '0', step: '1', value: String(cg.drop_lowest || 0), title: 'Drop lowest N scores', 'aria-label': `Drop lowest scores for ${cg.name || 'category'}` });
            dropIn.addEventListener('input', () => {
              const n = dropIn.value === '' ? 0 : Number(dropIn.value);
              if (!Number.isFinite(n) || n < 0) return;
              cg.drop_lowest = Math.floor(n);
              const nextRule = data.dropRule(cg);
              ruleSpan.textContent = nextRule ? `· ${nextRule}` : '';
              refreshViewG();
            });
            dropWrap = h('label', { class: 'wi-meta wi-desktop', title: 'Drop lowest N scores' }, 'Drop lowest', dropIn);
          }
          const rmBtn = h('button', {
            type: 'button',
            class: 'iconbtn xs wi-rm',
            title: 'Remove category',
            'aria-label': `Remove category ${cg?.name || ''}`,
            onclick: () => {
              whatIf.addedGroups = whatIf.addedGroups.filter((x) => x.id !== group.id);
              whatIf.addedItems = whatIf.addedItems.filter((x) => x.groupId !== group.id);
              keepPlan();
              ui.render();
            },
          }, ic('close', 14));
          rows.push(h('tr', { class: 'grouprow wi-custom' },
            h('td', { colspan: '2' }, h('div', { class: 'wi-ghead' }, nameIn, ui.tag('What-If'), ruleSpan, wtWrap, dropWrap, h('button', { type: 'button', class: 'btn wi-addbtn wi-desktop', onclick: () => addItemTo(group.id) }, '+ Add item'), rmBtn)),
            ...cells));
        } else {
          const ruleSpan = rule ? h('span', { class: 'muted small wi-rule' }, ` · ${rule}`) : null;
          const headCell = whatIf.on && canEstimate
            ? h('div', { class: 'wi-ghead' }, h('span', null, group.name, ruleSpan), weighted ? weightInput(String(group.id), group.weight, realWeight.get(group.id) ?? null, group.name) : null, h('button', { type: 'button', class: 'btn wi-addbtn wi-desktop', onclick: () => addItemTo(group.id) }, '+ Add item'))
            : [group.name, ruleSpan];
          rows.push(h('tr', { class: 'grouprow' }, h('td', { colspan: '2' }, headCell), ...cells));
        }
      }
      for (const i of group.items) {
        if (i.custom) {
          const it = whatIf.addedItems.find((x) => x.id === i.id);
          const fmtCustomPct = () => {
            const s = it ? it.score : null;
            const pp = it ? it.points_possible : i.points_possible;
            if (!(pp > 0)) return '';
            if (s != null && Number.isFinite(s) && s >= 0) return pct(s, pp);
            return !it?.bonus && allItems ? '0%' : '';
          };
          const pctCell = h('td', { class: 'num' }, fmtCustomPct());
          const nameIn = h('input', { class: 'wi-name', type: 'text', value: it ? it.name : i.name, 'data-wi-focus': i.id, 'aria-label': 'What-If item name', placeholder: 'Item name' });
          nameIn.addEventListener('input', () => { if (it) { it.name = nameIn.value; keepPlan(); } });
          const bonusIn = h('input', { type: 'checkbox', checked: Boolean(it?.bonus) });
          bonusIn.addEventListener('change', () => {
            if (!it) return;
            it.bonus = bonusIn.checked;
            pctCell.textContent = fmtCustomPct();
            refreshViewG();
          });
          let itemWtWrap = null;
          if (weighted && it && (!group.name || it.groupId === 0 || isManualGroup(group) || i.distribution === 0)) {
            const iwtIn = h('input', { class: 'wi wi-wt', type: 'number', min: '0', max: '100', step: 'any', value: it.weight != null ? String(it.weight) : '', 'aria-label': `Weight percent for ${it.name || 'item'}` });
            iwtIn.addEventListener('input', () => {
              const n = iwtIn.value === '' ? null : Number(iwtIn.value);
              if (n == null) {
                it.weight = 0;
                refreshViewG();
              } else if (Number.isFinite(n) && n >= 0) {
                it.weight = n;
                refreshViewG();
              }
            });
            itemWtWrap = h('label', { class: 'wi-meta wi-desktop' }, 'Weight', iwtIn, '%');
          }
          const scoreIn = h('input', { class: 'wi changed', type: 'number', min: '0', step: 'any', value: it && it.score != null ? String(it.score) : '', 'aria-label': `What-If score for ${it?.name || i.name}` });
          scoreIn.addEventListener('input', () => {
            if (!it) return;
            const typed = scoreIn.value === '' ? null : Number(scoreIn.value);
            const valid = typed != null && Number.isFinite(typed) && typed >= 0;
            it.score = valid ? typed : null;
            pctCell.textContent = fmtCustomPct();
            curG = buildViewG();
            drawTotal();
          });
          const outOfIn = h('input', { class: 'wi wi-outof', type: 'number', min: '0.01', step: 'any', value: it && it.points_possible != null ? String(it.points_possible) : '', 'aria-label': `Points possible for ${it?.name || i.name}` });
          outOfIn.addEventListener('input', () => {
            if (!it) return;
            const typed = outOfIn.value === '' ? null : Number(outOfIn.value);
            if (typed != null && Number.isFinite(typed) && typed > 0) {
              it.points_possible = typed;
              pctCell.textContent = fmtCustomPct();
              refreshViewG();
            }
          });
          const rmBtn = h('button', {
            type: 'button',
            class: 'iconbtn xs wi-rm',
            title: 'Remove item',
            'aria-label': `Remove ${it?.name || i.name}`,
            onclick: () => {
              whatIf.addedItems = whatIf.addedItems.filter((x) => x.id !== i.id);
              keepPlan();
              ui.render();
            },
          }, ic('close', 14));
          const dueLabel = sortMode !== 'group' && group.name ? `Hypothetical · ${group.name}` : 'Hypothetical';
          const customDropTag = h('span', { class: 'droptag', hidden: true, title: 'Left out by this group’s drop rule' }, ui.tag('dropped'));
          const tr = h('tr', { class: 'wi-custom' },
            h('td', null, h('div', { class: 'wi-ihead' }, nameIn, ui.tag('What-If'), h('label', { class: 'wi-bonus' }, bonusIn, ' Bonus'), itemWtWrap, customDropTag, rmBtn)),
            h('td', { class: 'muted small nowrap' }, dueLabel),
            h('td', { class: 'num' }, scoreIn),
            h('td', { class: 'num' }, outOfIn),
            pctCell);
          flat.push({ i, a: null, el: tr });
          rows.push(tr);
          rowById.set(i.id, { tr, tag: customDropTag });
          continue;
        }
        const v = i.value;
        const a = byItem.get(String(i.id));
        const possible = v ? v.points_possible : i.points_possible;
        const baseScore = v && v.score != null ? v.score : outside.has(i.id) ? outside.get(i.id).score : null;
        const baseVal = v && v.score != null ? v.score : outside.has(i.id) ? +outside.get(i.id).score.toFixed(2) : null;
        const canWi = whatIf.on && data.estimable(curG, i);
        const hasOv = canWi && whatIf.overrides.has(i.id);
        const ov = hasOv ? whatIf.overrides.get(i.id) : null;
        const restorePct = () => (baseScore != null && possible > 0 ? pct(baseScore, possible) : allItems && possible > 0 ? '0%' : '');
        const pctCell = h('td', { class: 'num' }, hasOv ? pct(ov, possible) : baseScore != null && possible > 0 ? pct(baseScore, possible) : (allItems || (!canEstimate && g.null_is_zero)) && possible > 0 ? '0%' : '');
        let scoreCell;
        if (canWi) {
          // Blank until typed in, as in Canvas; a score typed earlier survives a redraw.
          const input = h('input', { class: hasOv ? 'wi changed' : 'wi', type: 'number', min: '0', step: 'any', value: hasOv ? String(ov) : baseVal != null ? String(baseVal) : '', placeholder: allItems ? '0' : '–', 'aria-label': `What-If score for ${i.name}` });
          input.addEventListener('input', () => {
            const typed = input.value === '' ? null : Number(input.value);
            const valid = typed != null && Number.isFinite(typed) && typed >= 0;
            const changed = valid && typed !== baseVal;
            if (changed) whatIf.overrides.set(i.id, typed);
            else whatIf.overrides.delete(i.id);
            input.classList.toggle('changed', changed);
            pctCell.textContent = valid ? pct(typed, possible) : restorePct();
            drawTotal();
          });
          scoreCell = h('td', { class: 'num' }, input);
        } else if (whatIf.on) {
          // Locked in What-If: say why, so it is not a mystery.
          const why = data.whyNot(curG, i) || 'Cannot be changed here';
          let lastHint = 0;
          const showWhy = () => {
            const now = Date.now();
            if (now - lastHint < 300) return;
            lastHint = now;
            ui.flash(why);
          };
          scoreCell = h('td', { class: 'num' }, h('span', {
            class: 'wilock',
            tabindex: '0',
            role: 'button',
            title: why,
            'aria-label': `${why}. Score: ${scoreText(v, i)}`,
            onclick: showWhy,
            onfocus: showWhy,
            onkeydown: (ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                showWhy();
              }
            },
          }, ic('lock', 13), ' ', scoreText(v, i)));
        } else {
          const ungraded = !v || v.score == null;
          scoreCell = h('td', { class: 'num' }, h('span', { title: ungraded ? (g.null_is_zero ? 'Not graded yet; this course counts it as 0' : 'Not graded yet') : v.displayed || null }, scoreText(v, i)));
        }
        const dropTag = h('span', { class: 'droptag', hidden: true, title: 'Left out by this group’s drop rule' }, ui.tag('dropped'));
        const count = countBox(i);
        const own = whatIf.on && g.system === 'Weighted' && !group.name && !i.custom && !data.whyNot(curG, { ...i, ignored: false, excluded: false, weight: 1 })
          ? weightInput(`item:${i.id}`, i.weight, g.groups.flatMap((x) => x.items).find((x) => x.id === i.id)?.weight ?? null, i.name) : null;
        const tr = h('tr', i.ignored ? { class: 'wi-ignored' } : null,
          h('td', null, count, a ? h('a', { class: 't', href: itemHref(id, a) }, i.name) : h('span', { class: 't dark' }, i.name), i.bonus ? ui.tag('bonus') : null, i.ignored ? ui.tag('ignored') : i.excluded ? ui.tag('not counted') : null, i.forced ? ui.tag('counted by you') : null, own, a ? stateTag(id, a) : null, outside.has(i.id) ? h('span', { title: `Brightspace has not posted this score yet; this one is from ${outside.get(i.id).source}` }, ui.tag(`from ${outside.get(i.id).source}`)) : null, dropTag, v && v.comment ? h('div', { class: 'note' }, v.comment) : null),
          h('td', { class: 'muted small nowrap' }, a && a.due_at ? when(a.due_at) : ''),
          scoreCell,
          h('td', { class: 'num' }, num(possible)),
          pctCell);
        flat.push({ i, a, el: tr, due: a && a.due_at ? Date.parse(a.due_at) : Infinity });
        rows.push(tr);
        rowById.set(i.id, { tr, tag: dropTag, count, auto: !i.ignored && (!i.excluded || g.count_excluded) });
      }
    }
    drawTotal();
    drawWeights();
    // Arrange by group (with subtotals), or as one flat list by due date or title.
    const dueOf = (x) => (x.a && x.a.due_at ? Date.parse(x.a.due_at) : Infinity);
    const ordered = sortMode === 'due' ? flat.sort((x, y) => dueOf(x) - dueOf(y)).map((x) => x.el)
      : sortMode === 'title' ? flat.sort((x, y) => (x.i.name || '').localeCompare(y.i.name || '', undefined, { numeric: true })).map((x) => x.el)
      : rows;
    const arrange = h('select', { class: 'txt pick', 'aria-label': 'Arrange by' }, [['group', 'Arrange by Assignment Group'], ['due', 'Arrange by Due Date'], ['title', 'Arrange by Title']].map(([k, label]) => h('option', { value: k, selected: sortMode === k }, label)));
    arrange.addEventListener('change', () => {
      settings.gradeSort = arrange.value;
      ui.saveSettings();
      ui.render();
    });
    const table = rows.length
      ? h('div', { class: 'tablewrap' }, h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Due'), h('th', { class: 'num' }, 'Score'), h('th', { class: 'num' }, 'Out of'), h('th', { class: 'num' }, '%'))), h('tbody', null, ordered)))
      : ui.empty(whatIf.on && canEstimate ? 'No grade items yet. Use + Add category or + Add item above to build a What-If plan.' : 'No grade items in this course.');
    if (wiFocus) {
      const targetId = wiFocus;
      wiFocus = null;
      setTimeout(() => {
        const el = table.querySelector(`[data-wi-focus="${targetId}"]`);
        if (el && el.isConnected) {
          el.focus();
          el.select();
        }
      }, 0);
    }

    // "What do I need?": the score needed on remaining work for a target grade, solved over the
    // same engine and inputs as the total (outside scores, What-If scores, graded-only), so it
    // always matches the What-If total. The course's grade scheme is asked for only here.
    const GT = BSX.gradetools;
    const pool = canEstimate ? GT.solverTargets({ ...curG, groups: curG.groups.map((x) => ({ ...x, items: x.items.filter((i) => !i.custom) })) }, { estimable: data.estimable, filled: base }) : null;
    const solver = pool && pool.choices.length
      ? ui.lazy(data.gradeScheme(id, g.scheme_id).catch(() => null), (scheme) => {
        const scale = GT.gradeScale(scheme);
        const st = whatIf.solver || (whatIf.solver = {});
        const goals = scale.ranges.filter((r) => r.start > 0);
        if (!st.goal || (st.goal !== 'custom' && !goals.some((r) => r.symbol === st.goal))) st.goal = GT.defaultGoal(goals)?.symbol || 'custom';
        if (!pool.choices.some((c) => c.key === st.target)) st.target = GT.defaultChoice(pool.choices).key;
        const goalPick = h('select', { class: 'txt', 'aria-label': 'Target grade' }, goals.map((r) => h('option', { value: r.symbol, selected: st.goal === r.symbol }, `${r.symbol} (${num(r.start)}%)`)), h('option', { value: 'custom', selected: st.goal === 'custom' }, 'Custom percent…'));
        const custom = h('input', { class: 'txt', type: 'number', min: '0', step: 'any', value: st.custom ?? '', placeholder: 'Percent, e.g. 85', 'aria-label': 'Target percent', hidden: st.goal !== 'custom', style: 'margin-top:6px' });
        const targetPick = h('select', { class: 'txt', 'aria-label': 'Remaining work' }, pool.choices.map((c) => h('option', { value: c.key, selected: st.target === c.key }, c.label)));
        const out = h('div', { 'aria-live': 'polite' });
        drawSolver = () => {
          const choice = pool.choices.find((c) => c.key === st.target) || pool.choices[0];
          const range = goals.find((r) => r.symbol === st.goal);
          const goal = range ? range.start : Number(st.custom);
          if (!range && (st.custom == null || st.custom === '' || !Number.isFinite(goal) || goal <= 0)) return out.replaceChildren(h('p', { class: 'muted small' }, 'Type the percent you want.'));
          const goalText = range ? `${range.symbol} (${num(range.start)}%)` : `${num(goal)}%`;
          // A What-If score on the one item asked about is set aside; in a set of items, the ones
          // with What-If scores keep them and the rest are solved for.
          const wi = whatIf.on ? whatIf.overrides : new Map();
          const ids = choice.ids.length > 1 ? choice.ids.filter((x) => !wi.has(x)) : choice.ids;
          if (!ids.length) return out.replaceChildren(h('p', { class: 'muted small' }, 'Each of these has a What-If score. Clear one to work this out.'));
          const targets = ids.map((x) => pool.byId.get(x));
          const res = GT.solve({ estimate: (m) => data.estimate(curG, m, { allItems }), targets, goal, base: inputs() });
          const what = ids.length === choice.ids.length ? choice.what : ids.length === 1 ? targets[0].name : `the ${ids.length} items without a What-If score`;
          const d = GT.describeSolve(res, { goalText, what, targets });
          const notes = [
            allItems ? 'Other ungraded work counts as 0 (“based only on graded assignments” is off).' : 'Other ungraded work is left out (“based only on graded assignments” is on).',
            [...wi.keys()].some((x) => !ids.includes(x)) ? 'Your What-If scores are used.' : null,
            choice.ids.length === 1 && wi.has(choice.ids[0]) ? 'Your What-If score for it is set aside here.' : null,
          ];
          out.replaceChildren(
            h('div', { class: `banner solve ${d.tone}`, style: d.tone === 'ok' ? 'border-left-color:var(--ok)' : d.tone === 'no' ? 'border-left-color:var(--bad)' : null }, h('strong', null, d.head), d.lines.map((l) => h('div', { class: 'small' }, l))),
            ...notes.filter(Boolean).map((n) => h('p', { class: 'muted small' }, n)));
        };
        goalPick.addEventListener('change', () => {
          st.goal = goalPick.value;
          custom.hidden = st.goal !== 'custom';
          drawSolver();
          if (!custom.hidden) custom.focus();
        });
        custom.addEventListener('input', () => { st.custom = custom.value; drawSolver(); });
        targetPick.addEventListener('change', () => { st.target = targetPick.value; drawSolver(); });
        drawSolver();
        return ui.sideSection('What do I need?', [
          h('label', { class: 'small', style: 'display:block;margin:6px 0' }, 'To get', goalPick),
          custom,
          h('label', { class: 'small', style: 'display:block;margin:6px 0' }, 'Score needed on', targetPick),
          out,
          h('p', { class: 'muted small' }, scale.note),
        ]);
      }, '')
      : null;
    const posted = GT.postedAgo(g.last_graded);
    return {
      body: [
        h('div', { class: 'dhead' }, h('h1', null, 'Grades'), h('div', { class: 'row' }, arrange, picker)),
        posted ? h('p', { class: posted.stale ? 'lastposted stale' : 'lastposted', title: posted.title }, posted.text) : null,
        totalTop,
        whatIf.on && canEstimate
          ? h('div', { class: 'banner' },
              h('div', null, 'What-If: type a score to see its effect, and untick a grade to leave it out (or tick a dropped one to count it). On desktop you can also add categories and grades and change the weights. Your changes are kept in this browser; Brightspace and your instructor never see them.'),
              h('div', { class: 'wi-bar' },
                h('button', { type: 'button', class: 'btn wi-addbtn wi-desktop', onclick: addCategory }, '+ Add category'),
                h('button', { type: 'button', class: 'btn wi-addbtn wi-desktop', onclick: () => addItemTo(0) }, '+ Add item'),
                resetBtn,
                g.system === 'Points' ? h('label', { class: 'wi-meta wi-desktop', title: 'For a syllabus that gives each category a percentage' }, h('input', { type: 'checkbox', checked: whatIf.weigh, onchange: (ev) => {
                  whatIf.weigh = ev.target.checked;
                  if (whatIf.weigh) for (const cg of whatIf.addedGroups) cg.weight ??= 10;
                  keepPlan();
                  ui.render();
                } }), 'Weight the categories') : null))
          : null,
        table,
        gradescopeTable(course),
        h('p', { class: 'small' }, h('a', { href: bs.grades(id) }, 'Open Grades in Brightspace')),
      ],
      side: [
        totalBox,
        canEstimate ? ui.button(whatIf.on ? 'Show Actual Scores' : 'Show What-If Scores', () => {
          whatIf.on = !whatIf.on;
          wiFocus = null; // the changes themselves are kept, for the next time
          ui.render();
        }, 'wide') : null,
        canEstimate
          ? h('label', { class: 'calrow', style: anyExcluded ? null : 'margin-bottom:22px' }, h('input', { type: 'checkbox', checked: !allItems, onchange: (ev) => { whatIf.allItems = !ev.target.checked; ui.render(); } }), 'Calculate based only on graded assignments')
          : null,
        canEstimate && anyExcluded
          ? h('label', { class: 'calrow', style: 'margin-bottom:22px', title: 'Brightspace leaves these out of its own total; some courses count them anyway' }, h('input', { type: 'checkbox', checked: g.count_excluded, onchange: (ev) => { settings.countExcluded = ev.target.checked; ui.saveSettings(); ui.render(); } }), 'Count items marked “not counted”')
          : null,
        solver,
        weightsHost,
        ui.lazy(data.externalTools(id), (tools) => tools.length ? ui.sideSection('Graded elsewhere', [h('p', { class: 'muted small' }, 'Some work in this course is graded in an external tool and may not appear here.'), tools.map((t) => h('a', { class: 'sidelink', href: courseHref(id, 'modules', t.id) }, t.title, ' ', ic('external', 13)))]) : null, ''),
      ],
    };
  }

  // ---- people, files, syllabus ---------------------------------------------------
  async function people(course) {
    const list = await data.people(course.id);
    if (!list.length) return { body: [ui.empty('The class list is not available for this course.'), h('a', { href: bs.classlist(course.id) }, 'Open Classlist in Brightspace')] };
    const rows = list.map((p) => [h('tr', null, h('td', null, h('span', { class: 'avatar sm' }, (p.name || '?').slice(0, 1).toUpperCase()), ' ', h('span', { class: 't dark' }, p.name)), h('td', null, p.role)), `${p.name} ${p.role}`]);
    const count = h('span', { class: 'muted small' }, `${list.length} people`);
    return {
      body: [
        h('div', { class: 'toolbar' }, ui.filterBox('Search people', rows, (n) => (count.textContent = `${n} of ${list.length} people`)), count),
        h('div', { class: 'tablewrap' }, h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Role'))), h('tbody', null, rows.map((x) => x[0])))),
      ],
    };
  }

  async function files(course) {
    const list = await data.files(course.id);
    // A course with no files still gets a zip (its course summary), so keep the button.
    if (!list.length) return { body: [h('div', { class: 'toolbar' }, BSX.zip ? BSX.zip.courseButton(course) : null), ui.empty('No files in this course.')] };
    const rows = list.map((f) => [h('tr', null, h('td', null, ic('file', 18), ' ', h('a', { href: courseHref(course.id, 'modules', f.id) }, f.title)), h('td', { class: 'muted' }, f.module), h('td', { class: 'muted small nowrap' }, f.updated_at ? ui.fmt.short.format(new Date(f.updated_at)) : '')), `${f.title} ${f.module}`]);
    return {
      body: [
        h('div', { class: 'toolbar' }, ui.filterBox('Search files', rows), BSX.zip ? BSX.zip.courseButton(course) : null),
        h('div', { class: 'tablewrap' }, h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Module'), h('th', null, 'Date Modified'))), h('tbody', null, rows.map((x) => x[0])))),
      ],
    };
  }

  async function syllabus(course) {
    const [s, work, fileList, tool] = await Promise.all([data.syllabus(course.id).catch(() => null), data.assignments(course.id).catch(() => []), data.files(course.id).catch(() => []), data.syllabusLink(course.id).catch(() => null)]);
    const docs = fileList.filter((f) => /syllabus|schedule/i.test(f.title));
    const dated = work.filter((a) => a.due_at).map((a) => [Date.parse(a.due_at), a]).sort((x, y) => x[0] - y[0]).map(([, a]) => a);
    const launch = tool ? ui.safeHref(tool.url) : null;
    const extLaunch = !launch && tool ? ui.webHref(tool.url) : null;
    const toolHref = launch || extLaunch;
    const overview = s && (s.html || s.text) ? prose(s.html, s.text) : null;
    const attachHref = s && s.has_attachment && s.attachment_url ? (ui.safeHref(s.attachment_url) || ui.webHref(s.attachment_url)) : null;
    const hasContent = Boolean(toolHref || overview || attachHref);
    return {
      body: [
        h('div', { class: 'dhead' }, h('h1', null, 'Course Syllabus'), toolHref ? h('a', { class: 'btn', href: toolHref, target: '_blank', rel: 'noopener noreferrer' }, 'Open in a new tab ', ic('external', 14)) : null),
        // The school's syllabus tool (Simple Syllabus at Purdue), shown in place when same-origin.
        launch ? h('iframe', { class: 'viewer', src: launch, title: tool.title || 'Syllabus', referrerpolicy: 'same-origin' })
          : extLaunch ? h('div', { class: 'linkcard' }, ic('syllabus', 28),
              h('div', null, h('div', { class: 't' }, tool.title || 'Course Syllabus'), h('div', { class: 'muted small', style: 'overflow-wrap:anywhere' }, extLaunch)),
              h('a', { class: 'btn primary', href: extLaunch, target: '_blank', rel: 'noopener noreferrer' }, 'Open in a new tab ', ic('external', 14)))
          : null,
        overview ? [toolHref ? h('h2', { class: 'sect' }, 'Course overview') : null, overview] : null,
        attachHref ? [
          !overview && toolHref ? h('h2', { class: 'sect' }, 'Course overview') : null,
          h('div', { class: 'linkcard' }, ic('file', 24),
            h('div', null, h('div', { class: 't' }, 'Syllabus attachment'), h('div', { class: 'muted small' }, 'Attached to Brightspace Course Overview')),
            h('a', { class: 'btn', href: attachHref, target: '_blank', rel: 'noopener noreferrer' }, 'Open attachment ', ic('external', 14))),
        ] : null,
        !hasContent ? h('p', { class: 'muted' }, 'This course has no syllabus tool or overview text in Brightspace.') : null,
        docs.length ? [h('h2', { class: 'sect' }, 'Syllabus files'), h('ul', { class: 'filelist' }, docs.map((f) => h('li', null, ic('file', 16), ' ', h('a', { href: courseHref(course.id, 'modules', f.id) }, f.title))))] : null,
        h('h2', { class: 'sect' }, 'Course Summary'),
        dated.length
          ? h('div', { class: 'tablewrap' }, h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Date'), h('th', null, 'Details'), h('th', { class: 'num' }, 'Due'))),
              h('tbody', null, dated.map((a) => h('tr', null, h('td', { class: 'nowrap' }, ui.fmt.short.format(new Date(a.due_at))), h('td', null, h('span', { class: 'iic ok inline' }, ic(KIND[a.kind].icon, 18)), ' ', h('a', { href: itemHref(course.id, a) }, a.name)), h('td', { class: 'num muted small' }, `due by ${ui.fmt.time.format(new Date(a.due_at))}`))))))
          : ui.empty('No dated work in this course.'),
      ],
      side: ui.todoSide([course], { labels: false, gradesHref: courseHref(course.id, 'grades'), only: course.id }),
    };
  }

  // ---- dispatcher ------------------------------------------------------------------
  const SECTION = {
    home,
    announcements,
    assignments: (c, r) => (r.itemId != null ? assignmentDetail(c, r) : workList(c, null)),
    quizzes: (c, r) => (r.itemId != null ? quizDetail(c, r) : workList(c, 'quiz')),
    discussions: (c, r) => (r.itemId != null ? discussionDetail(c, r) : workList(c, 'discussion')),
    grades,
    people,
    files,
    syllabus,
    modules,
    // Canvas's "View Course Stream": this course's recent announcements and grades.
    stream: async (c) => ({ body: ui.activityView([c]) }),
  };
  const CRUMB = { ...LABEL, stream: 'Recent Activity' };

  // What each section draws from, asked for alongside the course list rather than after it. The
  // answers are shared with the section itself through the cache; a course the student is not in
  // is refused, and nothing is shown for it.
  const NEEDS = {
    home: (id) => [data.modules(id), data.announcements(id), data.assignments(id)],
    modules: (id) => [data.modules(id), data.assignments(id)],
    announcements: (id) => [data.announcements(id)],
    assignments: (id, item) => (item != null ? [data.assignment(id, item)] : [data.assignments(id), data.assignmentGroups(id)]),
    quizzes: (id, item) => (item != null ? [data.quiz(id, item)] : [data.assignments(id)]),
    discussions: (id, item) => (item != null ? [data.discussion(id, item)] : [data.assignments(id)]),
    grades: (id) => [data.grades(id), data.assignments(id)],
    people: (id) => [data.people(id)],
    files: (id) => [data.files(id)],
    syllabus: (id) => [data.syllabus(id), data.modules(id), data.assignments(id), data.syllabusLink(id)],
    stream: (id) => [data.announcements(id)],
  };
  ui.prefetch = (id, section, item = null) => {
    for (const p of (NEEDS[section] || (() => []))(id, item)) p.catch(() => {});
  };

  ui.views.course = async (r) => {
    ui.prefetch(r.courseId, r.section, r.itemId);
    const courses = await data.courses();
    const course = courses.find((c) => c.id === r.courseId);
    if (!course) return { title: 'Course not found', body: [ui.empty('That course is not in your course list.'), h('a', { href: '#/' }, 'Back to the Dashboard')] };
    const out = await SECTION[r.section](course, r);
    const crumbs = [{ label: nameOf(course), href: courseHref(course.id) }];
    if (r.section !== 'home') crumbs.push({ label: CRUMB[r.section], href: courseHref(course.id, r.section) });
    if (out.crumb) crumbs.push({ label: out.crumb });
    return { crumbs, leftNav: courseNav(course, r.section), body: out.body, side: out.side, actions: out.actions };
  };
})();
