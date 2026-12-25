// Development server: runs the extension's content scripts against a made-up Brightspace,
// so the interface can be opened in any browser without signing in.
//   node tools/dev-server.js [port] [apiMs] [pageMs]   then open http://localhost:8765/d2l/home
// apiMs, pageMs (optional): a delay for each API answer and each Brightspace page the wrapper
// fetches, to see it as on a real network (Brightspace answers in roughly 60-200 ms).
// Any /d2l/... page address works (course homes, grades, and so on). Add ?bsxtheme=dark
// to preset the theme, or ?bsxdash=list|activity to preset the dashboard view.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { handle, gradescope, quizSummary, submit, ed, edfinity } = require('./fake-brightspace');
const statuses = []; // what pages reported back about themselves (see the page script below)

const ext = path.join(__dirname, '..', 'extension');
const port = Number(process.argv[2]) || 8765;
const API_MS = Number(process.argv[3]) || 0;
const PAGE_MS = Number(process.argv[4]) || API_MS;
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.gz': 'application/gzip' };

// `real` is for a browser that has the extension itself loaded (tools/dev-extension.js):
// the page then leaves the scripts to the extension.
function page(real) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  const scripts = real ? '' : [...manifest.content_scripts[0].js, 'vendor/confetti.browser.js'].map((f) => `<script src="/ext/${f}"></script>`).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Fake Brightspace</title>
<style>body{margin:0;font:16px sans-serif;background:#eee}.banner{position:fixed;top:0;left:20%;right:20%;z-index:1000;background:#444;color:#fff;padding:24px;font-size:28px}</style>
</head><body><div class="banner">Original Brightspace page</div>
<nav hidden aria-label="Course navigation"><a href="/d2l/le/lti/101/simplesyllabus">Simple Syllabus</a><a href="/d2l/le/content/101/Home">Content</a><a href="/d2l/lms/grades/my_grades/main.d2l?ou=101">Grades</a><a href="/d2l/home/102">MA 26100</a><d2l-menu-item-link text="Class Progress" href="/d2l/le/classprogress/101/displayprogress"></d2l-menu-item-link><d2l-navigation-dropdown-button-icon text="Course Tools"><d2l-dropdown-menu><d2l-menu><d2l-menu-item-link text="Checklist" href="/d2l/lms/checklist/checklists.d2l?ou=101"></d2l-menu-item-link><d2l-menu-item-link text="Attendance" href="/d2l/lms/attendance/user/attendance_list.d2l?ou=101"></d2l-menu-item-link><d2l-menu-item-link text="Classlist" href="/d2l/le/classlist/101/view"></d2l-menu-item-link></d2l-menu></d2l-dropdown-menu></d2l-navigation-dropdown-button-icon><a href="/d2l/lp/profile/profile_edit.d2l">Profile</a><d2l-menu-item-link text="Notifications" href="/d2l/lp/notifications/made-up"></d2l-menu-item-link></nav><p style="padding:120px 40px">This stands in for the page the wrapper covers.</p>
<script>
// Stand-in for extension storage, backed by localStorage.
(() => {
  const q = new URLSearchParams(location.search);
  if (!q.get('bsxreal')) window.BSX_DEV_PAGE = true; // boot.js: do not stop this page, it loads the scripts
  if (q.get('bsxframe')) window.BSX_DEV_FRAME = true; // phone-width preview, see /__phone
  localStorage.setItem('XSRF.Token', 'dev-xsrf'); // Brightspace keeps its anti-forgery token here
  const preset = { theme: q.get('bsxtheme'), dash: q.get('bsxdash'), gradescope: q.get('bsxgs') ? true : null, wideCards: q.get('bsxwide') ? true : null, tasks: q.get('bsxtasks') ? true : null, ed: q.get('bsxed') ? { on: true, token: 'dev-token', region: 'us', map: {} } : null, edfinity: q.get('bsxedf') ? { on: true, map: {} } : null };
  const any = preset.theme || preset.dash || preset.gradescope || preset.wideCards || preset.tasks || preset.ed || preset.edfinity;
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  // When the real extension is loaded (tools/dev-extension.js) it has its own storage and
  // background script; these stand-ins are only for the plain page.
  if (!q.get('bsxreal')) window.chrome = {
    storage: { local: {
      get: async (k) => { const v = read(k) || (any ? {} : null); if (v) for (const p of Object.keys(preset)) if (preset[p]) v[p] = preset[p]; return { [k]: v }; },
      set: async (o) => { for (const k of Object.keys(o)) localStorage.setItem(k, JSON.stringify(o[k])); },
    } },
    // Stand-in for the background script's Gradescope fetch.
    runtime: { sendMessage: async (msg) => {
      if (msg.type === 'bsx-badge') { document.documentElement.setAttribute('data-bsx-badge', String(msg.count)); return null; }
      if (msg.type === 'bsx-ed') {
        if (q.get('bsxedperm') === '0') return { error: 'permission' };
        const r = await fetch('/__ed' + msg.path);
        return r.ok ? { json: await r.json() } : { error: 'Ed returned ' + r.status };
      }
      if (msg.type === 'bsx-edfinity') { // ?bsxedfperm=0: access not allowed yet; ?bsxedfout=1: signed out
        if (q.get('bsxedfperm') === '0') return { error: 'permission' };
        if (msg.op === 'check') return { ok: true };
        const r = q.get('bsxedfout') ? { ok: false } : await fetch('/__edfinity' + msg.path);
        return r.ok ? { status: 200, url: 'https://edfinity.com' + msg.path, json: await r.json() } : { status: 200, url: 'https://edfinity.com/users/sign_in', json: null };
      }
      if (msg.type !== 'bsx-gradescope') return null;
      if (q.get('bsxgsperm') === '0') return { error: 'permission' }; // as Firefox before access is allowed
      const res = await fetch('/__gradescope' + msg.path);
      return res.ok ? { status: 200, url: 'https://www.gradescope.com' + msg.path, html: await res.text() } : { status: 200, url: 'https://www.gradescope.com/login', html: '' };
    } },
  };
  // Scripted steps inside the wrapper once it has loaded, for screenshots and checks:
  //   ?bsxclick=<selector>                       one click
  //   ?bsxdo=click:<sel>|type:<sel>=<text>|...   several steps in order
  const root = () => document.getElementById('bsx-root')?.shadowRoot;
  const steps = (q.get('bsxdo') || '').split('|').filter(Boolean);
  if (q.get('bsxclick')) steps.unshift('click:' + q.get('bsxclick'));
  steps.forEach((step, i) => setTimeout(() => {
    const verb = step.slice(0, step.indexOf(':'));
    const rest = step.slice(step.indexOf(':') + 1);
    if (verb === 'click') root()?.querySelector(rest)?.click();
    if (verb === 'fx' && rest === 'confetti') window.BSX?.ui?.confetti?.(); // fx:confetti
    if (verb === 'key') window.dispatchEvent(new KeyboardEvent('keydown', { key: rest, bubbles: true })); // key:<key>
    if (verb === 'file') { // file:<sel>=<name> picks a small made-up file
      const el = root()?.querySelector(rest.slice(0, rest.lastIndexOf('=')));
      if (el) { const dt = new DataTransfer(); dt.items.add(new File(['made-up work'], rest.slice(rest.lastIndexOf('=') + 1), { type: 'application/pdf' })); el.files = dt.files; }
    }
    if (verb === 'type') {
      const el = root()?.querySelector(rest.slice(0, rest.lastIndexOf('=')));
      if (el) { el.value = rest.slice(rest.lastIndexOf('=') + 1); el.dispatchEvent(new Event('input', { bubbles: true })); }
    }
  }, 2500 + i * 400));
  // After everything settles, record on <html> whether the page rendered, so a headless
  // --dump-dom run can check it (the wrapper itself lives in a shadow root).
  setTimeout(() => {
    const r = root();
    const err = r?.querySelector('.error');
    const content = r?.querySelector('.content');
    document.documentElement.setAttribute('data-bsx-status', !r ? 'missing' : err ? 'error: ' + err.textContent : content && (content.textContent.trim().length > 20 || content.querySelector('iframe.viewer')) ? 'ok' : r.querySelector('.pill') ? 'off' : 'empty');
    document.documentElement.setAttribute('data-bsx-text', (r?.querySelector('.app')?.textContent || '').replace(/\\s+/g, ' ').slice(0, 20000));
    // Also tell the server, so browsers that cannot dump the page (Firefox) can be checked.
    navigator.sendBeacon('/__status', JSON.stringify({ page: location.pathname + location.search + location.hash, status: document.documentElement.getAttribute('data-bsx-status'), dialog: r?.querySelector('.modal [role="dialog"]')?.getAttribute('aria-label') || null, results: r ? r.querySelectorAll('.gres').length : 0, styled: r ? getComputedStyle(r.querySelector('.rail') || document.body).display : '', browser: navigator.userAgent }));
  }, 2500 + steps.length * 400 + 1500);
})();
</script>
${scripts}
</body></html>`;
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    // The network delay (see apiMs, pageMs): API answers, and pages fetched by script (not the
    // page the browser opens, nor the extension's own files).
    const fetched = req.headers['sec-fetch-dest'] === 'empty' && url.pathname.startsWith('/d2l/');
    const lag = !fetched ? 0 : url.pathname.startsWith('/d2l/api/') ? API_MS : PAGE_MS;
    if (process.env.BSX_LOG && fetched) console.log(`${Date.now()} ${url.pathname}${url.search}`); // request timeline
    const send = (status, type, body) => {
      const out = () => {
        res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        res.end(body);
      };
      if (lag) setTimeout(out, lag);
      else out();
    };
    if (url.pathname === '/__status') {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          try {
            statuses.push(JSON.parse(body));
          } catch {}
          send(204, 'text/plain', '');
        });
        return undefined;
      }
      const out = JSON.stringify(statuses, null, 2);
      if (url.searchParams.get('clear')) statuses.length = 0;
      return send(200, 'application/json', out);
    }
    // Phone-width preview: /__phone?w=390&to=<page address>. Headless browsers will not make a
    // window that narrow, so the page is shown in a frame of that width instead.
    if (url.pathname === '/__phone') {
      const to = url.searchParams.get('to') || '/d2l/home#/';
      const [before, hash] = to.split('#');
      const src = `${before}${before.includes('?') ? '&' : '?'}bsxframe=1${hash != null ? `#${hash}` : ''}`;
      const w = Number(url.searchParams.get('w')) || 390;
      return send(200, 'text/html; charset=utf-8', `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#888"><iframe src="${src.replace(/"/g, '&quot;')}" style="width:${w}px;height:100vh;border:0;display:block;background:#fff"></iframe></body>`);
    }
    if (url.pathname.startsWith('/__ed/')) {
      const body = ed(url.pathname.slice('/__ed'.length));
      return body ? send(200, 'application/json', JSON.stringify(body)) : send(404, 'text/plain', 'Not found');
    }
    if (url.pathname.startsWith('/__edfinity/')) {
      const body = edfinity(url.pathname.slice('/__edfinity'.length));
      return body ? send(200, 'application/json', JSON.stringify(body)) : send(404, 'text/plain', 'Not found');
    }
    if (url.pathname.startsWith('/__gradescope/')) {
      const html = url.searchParams.get('signedout') ? null : gradescope(url.pathname.slice('/__gradescope'.length));
      return html ? send(200, 'text/html; charset=utf-8', html) : send(404, 'text/plain', 'Not found');
    }
    // Writes: the token Brightspace's pages use, and handing in an assignment.
    if (req.method === 'POST' && url.pathname === '/d2l/lp/auth/oauth2/token') {
      return send(req.headers['x-csrf-token'] ? 200 : 403, 'application/json', JSON.stringify({ access_token: 'dev-token', expires_in: 3600 }));
    }
    if (req.method === 'POST' && url.pathname.startsWith('/d2l/api/')) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const r = req.headers.authorization === 'Bearer dev-token' ? submit(url.pathname, Buffer.concat(chunks), req.headers['content-type']) : { status: 403, type: 'text/plain', body: 'Not authorised' };
        send(r.status, r.type, r.body);
      });
      return undefined;
    }
    if (url.pathname === '/d2l/lms/quizzing/user/quiz_summary.d2l') {
      const html = quizSummary(url.searchParams);
      return html ? send(200, 'text/html; charset=utf-8', html) : send(404, 'text/plain', 'Not found');
    }
    const api = handle(url.pathname, url.searchParams);
    if (api) return send(api.status, api.type, api.body);
    if (url.pathname.startsWith('/ext/')) {
      const file = path.normalize(path.join(ext, url.pathname.slice(5)));
      if (!file.startsWith(ext) || !fs.existsSync(file)) return send(404, 'text/plain', 'Not found');
      return send(200, TYPES[path.extname(file)] || 'application/octet-stream', fs.readFileSync(file));
    }
    if (url.pathname.startsWith('/d2l/')) return send(200, 'text/html; charset=utf-8', page(url.searchParams.has('bsxreal')));
    return send(302, 'text/plain', '', res.setHeader('Location', '/d2l/home'));
  })
  .listen(port, () => console.log(`Fake Brightspace on http://localhost:${port}/d2l/home`));
