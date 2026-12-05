// Layer 3, part 4: calendar (month and agenda), then start the interface.
(() => {
  const ui = BSX.ui;
  if (!ui) return;
  const { data } = BSX;
  const { h, ic, settings, state, colorOf, nameOf } = ui;
  let mode = 'month';

  ui.views.calendar = async (r) => {
    const today = new Date();
    const year = r.year ?? today.getFullYear();
    const month = r.month ?? today.getMonth();
    const first = new Date(year, month, 1);
    const gridStart = new Date(year, month, 1 - first.getDay());
    const gridEnd = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + 42);

    const courses = await data.courses();
    const listed = ui.shownCourses(courses); // without courses hidden from the Dashboard
    const hidden = new Set(settings.calHidden);
    const shown = listed.filter((c) => !hidden.has(c.id));
    const fetched = await data.calendar(shown.map((c) => c.id), gridStart.getTime(), gridEnd.getTime());
    const names = new Map(courses.map((c) => [c.id, nameOf(c)]));
    // The student's own To Do items sit on the calendar too.
    const personalCourses = new Set(shown.map((c) => c.id));
    if (!hidden.has(0)) personalCourses.add(null);
    const mine = ui.personalItems(gridStart.getTime(), gridEnd.getTime(), personalCourses).map((t) => ({ personal: t, title: t.name, course_id: t.course_id, start_at: t.due_at, all_day: false }));
    const outside = (await ui.externalWork(shown).catch(() => []))
      .filter((i) => i.due_at && Date.parse(i.due_at) >= gridStart.getTime() && Date.parse(i.due_at) <= gridEnd.getTime())
      .map((i) => ({ external: i, title: i.name, course_id: i.course_id, start_at: i.due_at, all_day: false }));
    // Each start parsed once, rather than in every comparison.
    const events = [...fetched, ...mine, ...outside].map((e) => [Date.parse(e.start_at), e]).sort((a, b) => a[0] - b[0]).map(([, e]) => e);

    const byDay = new Map();
    for (const e of events) {
      const k = ui.dayKey(new Date(e.start_at));
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(e);
    }
    // Month cells show the title only (the time is in the tooltip); the agenda shows both.
    const eventEl = (e, full) => {
      const where = e.course_id == null ? 'My To Do' : names.get(e.course_id) || e.context_name || '';
      const time = e.all_day ? '' : ui.fmt.time.format(new Date(e.start_at));
      const label = full ? [time ? h('span', { class: 'etime' }, `${time} `) : null, e.title, h('span', { class: 'muted' }, ` · ${where}`)] : e.title;
      const attrs = { class: 'event', style: `--c:${e.course_id == null ? 'var(--muted)' : colorOf(e.course_id)}`, title: `${e.title} · ${time ? `${time} · ` : ''}${where}` };
      if (e.personal) return h('button', { ...attrs, type: 'button', onclick: () => eventDialog(e, where) }, label);
      if (e.external) {
        const href = ui.webHref(e.external.html_url);
        const extAttrs = { ...attrs, title: `${attrs.title} · ${e.external.source}` };
        return href ? h('a', { ...extAttrs, href, target: '_blank', rel: 'noopener noreferrer' }, label) : h('div', extAttrs, label);
      }
      if (!e.associated) return h('button', { ...attrs, type: 'button', onclick: () => eventDialog(e, where) }, label);
      const href = e.html_url && ui.wrapHref(e.html_url);
      return href ? h('a', { ...attrs, href }, label) : h('div', attrs, label);
    };

    // Canvas's event popover: when, where, which calendar, and the details.
    function eventDialog(e, where) {
      const app = ui.appEl();
      if (!app) return;
      const start = new Date(e.start_at);
      const end = e.end_at ? new Date(e.end_at) : null;
      const time = e.all_day ? ui.fmt.day.format(start) : `${ui.fmt.day.format(start)}, ${ui.fmt.time.format(start)}${end && end > start ? ` – ${ui.fmt.time.format(end)}` : ''}`;
      const close = () => overlay.remove();
      let details = null;
      let footer = null;
      if (e.personal) {
        details = e.personal.details ? ui.prose('', e.personal.details) : null;
        const plink = ui.webHref(e.personal.link);
        footer = h('div', { class: 'row' },
          plink ? h('a', { class: 'btn', href: plink, target: '_blank', rel: 'noopener noreferrer' }, 'Open link ', ic('external', 14)) : null,
          ui.button('Edit', () => { close(); ui.todoDialog(e.personal, listed); }, 'primary'));
      } else {
        details = e.description ? (/<[a-z/!]/i.test(e.description) ? ui.prose(e.description, '') : ui.prose('', e.description)) : null;
        const wrap = e.html_url && ui.wrapHref(e.html_url);
        const ext = !wrap && e.html_url && ui.webHref(e.html_url);
        footer = wrap
          ? h('div', { class: 'row' }, h('a', { class: 'btn', href: wrap, onclick: close }, 'More details'))
          : ext
            ? h('div', { class: 'row' }, h('a', { class: 'btn', href: ext, target: '_blank', rel: 'noopener noreferrer', onclick: close }, 'More details ', ic('external', 14)))
            : null;
      }
      const overlay = h('div', { class: 'modal', onclick: (ev) => ev.target === overlay && close(), onkeydown: (ev) => ev.key === 'Escape' && (ev.stopPropagation(), close()) },
        h('div', { class: 'dialog', role: 'dialog', 'aria-label': e.title, style: `border-top:6px solid ${e.course_id == null ? 'var(--muted)' : colorOf(e.course_id)}` },
          h('div', { class: 'trayhead' }, h('h2', null, e.title), h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Close', onclick: close }, ic('close'))),
          h('dl', { class: 'evmeta' },
            h('dt', null, ic('calendar', 16)), h('dd', null, time),
            e.location ? [h('dt', null, ic('home', 16)), h('dd', null, e.location)] : null,
            h('dt', null, h('span', { class: 'dot', style: `background:${e.course_id == null ? 'var(--muted)' : colorOf(e.course_id)}` })), h('dd', null, where)),
          details,
          footer));
      overlay._bsxClose = close;
      app.append(overlay);
      overlay.querySelector('.iconbtn').focus();
    }

    const link = (d) => `#/calendar/${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    // Month and Agenda show the same events, so switching redraws just the calendar and these
    // buttons, without fetching everything again for a whole new page.
    const pick = (key, text) => h('button', { type: 'button', class: mode === key ? 'on' : null, onclick: (ev) => {
      mode = key;
      const old = [body].flat();
      if (!old[0]?.isConnected) return ui.render();
      for (const b of ev.currentTarget.parentNode.children) b.classList.toggle('on', b === ev.currentTarget);
      body = [buildBody()].flat();
      old[0].before(...body);
      for (const n of old) n.remove();
    } }, text);
    const actions = h('div', { class: 'calnav' },
      h('button', { class: 'btn', type: 'button', onclick: () => ui.todoDialog(null, listed) }, ic('plus', 16), 'To Do'),
      h('a', { class: 'btn', href: '#/calendar' }, 'Today'),
      h('a', { class: 'btn icon', href: link(new Date(year, month - 1, 1)), 'aria-label': 'Previous month' }, ic('left', 16)),
      h('a', { class: 'btn icon', href: link(new Date(year, month + 1, 1)), 'aria-label': 'Next month' }, ic('right', 16)),
      h('div', { class: 'seg' }, pick('month', 'Month'), pick('agenda', 'Agenda')),
      ui.icsButton ? ui.icsButton(listed) : null);

    const todayKey = ui.dayKey(today);
    const buildBody = () => {
      if (mode === 'agenda') {
        const days = [...byDay.entries()].filter(([, list]) => list.some((e) => new Date(e.start_at).getMonth() === month));
        return days.length
          ? days.map(([k, list]) => h('section', { class: k === todayKey ? 'pday today' : 'pday' }, h('h2', null, ui.fmt.day.format(new Date(list[0].start_at))), list.map((e) => h('div', { class: 'agrow' }, eventEl(e, true)))))
          : ui.empty('Nothing on the calendar this month.');
      }
      const cells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((n) => h('div', { class: 'dow' }, n));
      for (let i = 0; i < 42; i++) {
        const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
        const k = ui.dayKey(d);
        const cls = ['day', d.getMonth() !== month ? 'other' : '', k === todayKey ? 'today' : ''].filter(Boolean).join(' ');
        cells.push(h('div', { class: cls }, h('div', { class: 'dnum' }, d.getDate()), (byDay.get(k) || []).map((e) => eventEl(e, false))));
      }
      return h('div', { class: 'cal' }, cells);
    };
    let body = buildBody();

    const toggle = (c) => {
      const box = h('input', { type: 'checkbox', checked: !hidden.has(c.id) });
      box.addEventListener('change', () => {
        settings.calHidden = box.checked ? settings.calHidden.filter((x) => x !== c.id) : [...settings.calHidden, c.id];
        ui.saveSettings();
        ui.render();
      });
      return h('label', { class: 'calrow' }, box, h('span', { class: 'dot', style: `background:${c.id ? colorOf(c.id) : 'var(--muted)'}` }), h('span', null, nameOf(c)));
    };
    return {
      title: ui.fmt.month.format(first),
      actions,
      body: [body, h('p', { class: 'muted small' }, 'From the Brightspace calendar.')],
      side: ui.sideSection('Calendars', [toggle({ id: 0, name: 'My To Do' }), listed.map(toggle)]),
    };
  };

  ui.start();
})();
