'use strict';
/* Operator area – core: API, routing, UI helpers, dashboard. */
window.HDM = (function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDT = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' }) : '–');
  const fmtD = (ds) => (ds ? new Date(ds + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '–');
  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  class ApiError extends Error { constructor(status, body) { super(body?.message || `Request failed (${status})`); this.status = status; this.body = body || {}; } }
  async function api(method, url, body, { form = false } = {}) {
    const headers = { 'X-HDM': '1' };
    if (body && !form) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch('/api/a' + url, { method, headers, body: body ? (form ? body : JSON.stringify(body)) : undefined, credentials: 'same-origin' });
    } catch {
      throw new ApiError(0, { message: 'No connection to the server.' });
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && url !== '/login') { showLogin(); throw new ApiError(401, data); }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  function toast(msg, bad = false) {
    const el = document.createElement('div');
    el.className = 'toast' + (bad ? ' bad' : '');
    el.setAttribute('role', bad ? 'alert' : 'status');
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), bad ? 7000 : 3500);
  }
  function errMsg(e) {
    const list = e.body?.errors?.length ? '<ul>' + e.body.errors.map((x) => `<li>${esc(x)}</li>`).join('') + '</ul>' : '';
    return `<div class="notice bad" role="alert">${esc(e.message)}${list}</div>`;
  }
  const fail = (e) => toast(e.message, true);

  /** Footer buttons: actions marked `start` (delete, archive …) sit on the left, apart from Cancel / Save on the right. */
  function footerButtons(actions) {
    const btn = (a, i) => `<button class="${a.cls || ''}" data-act="${i}">${esc(a.label)}</button>`;
    const left = actions.map((a, i) => (a.start ? btn(a, i) : '')).join('');
    const right = actions.map((a, i) => (a.start ? '' : btn(a, i))).join('');
    return left ? `${left}<span class="spacer"></span>${right}` : right;
  }
  /** modal({ title, body, wide, actions: [{label, cls, start, onClick(close, root) → false keeps open}], onOpen(root, close) }) */
  function modal({ title, body, wide = false, actions = [], onOpen }) {
    const root = document.createElement('div');
    root.className = 'modal-back';
    root.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="m-title">
      <header><h2 id="m-title">${esc(title)}</h2><button class="sm" data-close aria-label="Close">✕</button></header>
      <div class="body">${body}</div>
      <footer>${footerButtons(actions)}</footer></div>`;
    const prev = document.activeElement;
    const close = () => { root.remove(); document.removeEventListener('keydown', onKey); if (prev && prev.focus) prev.focus(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    root.addEventListener('click', async (e) => {
      if (e.target.closest('[data-close]')) return close();
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const a = actions[+b.dataset.act];
      if (!a.onClick) return close();
      b.disabled = true;
      try { const keep = await a.onClick(close, root); if (keep !== false) close(); }
      catch (err) { const box = $('.m-err', root) || $('.body', root).appendChild(Object.assign(document.createElement('div'), { className: 'm-err' })); box.innerHTML = errMsg(err); }
      finally { b.disabled = false; }
    });
    $('#modal-root').appendChild(root);
    if (onOpen) onOpen(root, close);
    const f = root.querySelector('.body input, .body select, .body textarea, footer button.primary');
    (f || root.querySelector('[data-close]')).focus();
    return { root, close };
  }
  function confirmBox(title, text, okLabel = 'Confirm', danger = false) {
    return new Promise((resolve) => {
      let done = false;
      const m = modal({ title, body: `<p>${text}</p>`, actions: [
        { label: 'Cancel', onClick: () => { done = true; resolve(false); } },
        { label: okLabel, cls: danger ? 'primary danger' : 'primary', onClick: () => { done = true; resolve(true); } },
      ] });
      const obs = new MutationObserver(() => { if (!document.body.contains(m.root)) { obs.disconnect(); if (!done) resolve(false); } });
      obs.observe($('#modal-root'), { childList: true });
    });
  }
  /** Prompt for a mandatory reason (logged). */
  function promptReason(title, text, okLabel = 'Save') {
    return new Promise((resolve) => {
      let val = null;
      const m = modal({ title, body: `<p>${text}</p><label>Reason (logged)<textarea id="reason" maxlength="500"></textarea></label>`, actions: [
        { label: 'Cancel' },
        { label: okLabel, cls: 'primary', onClick: (close, root) => { const v = $('#reason', root).value.trim(); if (!v) { throw new Error('Please enter a reason.'); } val = v; } },
      ] });
      const obs = new MutationObserver(() => { if (!document.body.contains(m.root)) { obs.disconnect(); resolve(val); } });
      obs.observe($('#modal-root'), { childList: true });
    });
  }
  const formData = (root) => Object.fromEntries($$('[name]', root).map((el) => [el.name, el.type === 'checkbox' ? el.checked : el.value]));

  // ---------- Session, navigation ----------
  let me = null;
  const pages = {};
  const NAV = [
    ['dashboard', 'Dashboard', null],
    ['schools', 'Schools & classes', 'content'],
    ['participants', 'Participants & codes', 'participants'],
    ['videos', 'Videos & quizzes', 'content'],
    ['pools', 'Monthly pools', 'content'],
    ['calendar', 'Calendar & delivery', 'content'],
    ['questionnaires', 'Questionnaires', 'content'],
    ['ranking', 'Class ranking', 'ranking_view'],
    ['export', 'Data export', 'export'],
    ['audit', 'Change log', 'audit'],
    ['users', 'Staff accounts', 'users'],
  ];
  const can = (perm) => !perm || (me && me.perms.includes(perm));

  function showLogin() {
    me = null;
    $('#shell').hidden = true; $('#login').hidden = false;
    $('#l-user').focus();
  }
  async function start() {
    $('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('#l-err').textContent = '';
      try { await api('POST', '/login', { username: $('#l-user').value, password: $('#l-pass').value }); $('#l-pass').value = ''; boot(); }
      catch (err) { $('#l-err').textContent = err.message; }
    });
    window.addEventListener('hashchange', route);
    boot();
  }
  async function boot() {
    try { me = await api('GET', '/me'); } catch { return; }
    $('#login').hidden = true; $('#shell').hidden = false;
    $('#me').innerHTML = `<div><strong>${esc(me.username)}</strong></div><div class="small muted">${esc(me.roleLabel)}</div>
      <div class="toolbar" style="margin-top:8px"><button class="sm" id="pw-btn">Password</button><button class="sm" id="logout-btn">Log out</button></div>`;
    $('#logout-btn').onclick = async () => { await api('POST', '/logout').catch(() => {}); showLogin(); };
    $('#pw-btn').onclick = changePassword;
    route();
  }
  function changePassword() {
    modal({ title: 'Change password', body: `<div class="form"><label>Current password<input type="password" name="current" autocomplete="current-password"></label>
      <label>New password (min. 10 characters)<input type="password" name="password" autocomplete="new-password"></label></div>`,
    actions: [{ label: 'Cancel' }, { label: 'Change', cls: 'primary', onClick: async (c, root) => { await api('POST', '/me/password', formData(root)); toast('Password changed.'); } }] });
  }
  let badges = {};
  function renderNav(cur) {
    $('#nav').innerHTML = NAV.filter(([, , p]) => can(p)).map(([k, label]) =>
      `<a href="#/${k}" class="${k === cur ? 'on' : ''}" ${k === cur ? 'aria-current="page"' : ''}><span>${esc(label)}</span>${badges[k] ? `<span class="count">${badges[k]}</span>` : ''}</a>`).join('');
  }
  async function route() {
    if (!me) return;
    const [name, ...args] = ((location.hash.replace(/^#\/?/, '').split('?')[0]) || 'dashboard').split('/');
    const entry = NAV.find(([k]) => k === name);
    const page = pages[name] && (!entry || can(entry[2])) ? name : 'dashboard';
    renderNav(entry ? page : NAV.find(([k]) => name.startsWith(k.slice(0, -1)))?.[0] || page);
    const view = $('#view');
    view.innerHTML = '<p class="muted">Loading …</p>';
    try { await pages[page](view, ...args.map(decodeURIComponent)); }
    catch (e) { if (e.status !== 401) view.innerHTML = errMsg(e); }
    view.focus({ preventScroll: true });
  }
  const reload = () => route();

  // ---------- Dashboard ----------
  pages.dashboard = async (view) => {
    const d = await api('GET', '/dashboard');
    badges.participants = d.counts.openReports;
    renderNav('dashboard');
    // Listed in setup order; each item links to the page where it is fixed (if the user may open that page).
    const warnings = [];
    const warn = (text, page, perm) => warnings.push({ text, page, perm });
    if (!d.pools.length) warn('No monthly pools are configured yet.', 'pools', 'content');
    d.pools.forEach((p) => {
      if (!p.active) warn(`"${p.label}" has no deliverable videos – each needs to be published, active and in the pool.`, 'pools', 'content');
      if (!p.start || !p.end) warn(`"${p.label}" has no date range.`, 'pools', 'content');
    });
    if (!d.pilotStart || !d.pilotEnd) warn('Pilot dates are not set.', 'calendar', 'content');
    if (!d.rankingPublished) warn('The class ranking has not been published yet (students do not see a ranking).', 'ranking', 'ranking_view');
    const PAGE_LABEL = Object.fromEntries(NAV.map(([k, l]) => [k, l]));
    const warnItem = (w) => `<li>${esc(w.text)} ${can(w.perm) ? `<a href="#/${w.page}">Go to ${esc(PAGE_LABEL[w.page])} →</a>` : `<span class="muted">(${esc(PAGE_LABEL[w.page])})</span>`}</li>`;
    view.innerHTML = `<div class="page-head"><div><h1>Dashboard</h1><p class="muted">Today: ${esc(fmtD(d.today))} (${esc(d.timezone)}) · ${d.month ? `current pool: <strong>${esc(d.month.label)}</strong>` : 'no monthly pool active today'}</p></div>
      ${can('content') ? '<button class="primary" id="preview-btn">Preview participant view</button>' : ''}</div>
      <div class="grid cols-4" style="margin-bottom:16px">
        ${[['Participants', d.counts.participants], ['Activities completed today', d.counts.activitiesToday], ['Schools', d.counts.schools], ['Classes', d.counts.classes],
    ['Active questionnaires', d.counts.activeQuestionnaires], ['Open support reports', d.counts.openReports]]
    .map(([l, n]) => `<div class="stat"><div class="n">${n}</div><div class="l">${esc(l)}</div></div>`).join('')}
      </div>
      ${warnings.length ? `<div class="notice warn"><strong>Setup checklist</strong> <span class="small">Usual order: videos & quizzes → monthly pools → calendar → class ranking.</span><ul>${warnings.map(warnItem).join('')}</ul></div>` : '<div class="notice ok">Setup looks complete.</div>'}
      <div class="card"><h2>Monthly pools</h2><div class="table-wrap"><table class="t"><thead><tr><th>Pool</th><th>Date range</th><th class="num">Deliverable videos</th></tr></thead><tbody>
      ${d.pools.map((p) => `<tr><td>${esc(p.label)}</td><td>${esc(fmtD(p.start))} – ${esc(fmtD(p.end))}</td><td class="num">${p.active}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">None yet.</td></tr>'}
      </tbody></table></div></div>
      <div class="card"><h2>Student app</h2><p>Students open <a href="/" target="_blank" rel="noopener">${esc(location.origin)}/</a> on their iPad. Tip: add it to the home screen ("Add to Home Screen") so it opens like an app.</p></div>`;
    const pb = $('#preview-btn'); if (pb) pb.onclick = previewDialog;
  };

  async function previewDialog() {
    const [schools, groups] = await Promise.all([api('GET', '/schools'), api('GET', '/groups')]);
    const classes = schools.flatMap((s) => s.classes.filter((c) => !c.archived).map((c) => ({ ...c, school: s.name })));
    if (!classes.length) return toast('Create a school and class first.', true);
    modal({
      title: 'Preview participant view',
      body: `<p>Opens the student app in a new tab as a temporary preview participant. Preview data is never included in exports or rankings; calendar and daily limits are lifted so you can step through the flow.</p>
        <div class="form"><label>Class<select name="classId">${classes.map((c) => `<option value="${c.id}">${esc(c.school)} – ${esc(c.name)}</option>`).join('')}</select></label>
        <label>Study group to preview<select name="groupId"><option value="">Group of the selected class</option>${groups.filter((g) => !g.archived).map((g) => `<option value="${g.id}">${esc(g.name)} (${g.kind})</option>`).join('')}</select></label></div>`,
      actions: [{ label: 'Cancel' }, { label: 'Open preview', cls: 'primary', onClick: async (c, root) => {
        const r = await api('POST', '/preview', formData(root));
        window.open(r.url, '_blank', 'noopener');
      } }],
    });
  }

  document.addEventListener('DOMContentLoaded', start);
  return { $, $$, esc, fmtDT, fmtD, WEEKDAYS, api, toast, errMsg, fail, modal, confirmBox, promptReason, formData, pages, can, reload, badges, renderNav, previewDialog, get me() { return me; } };
})();
