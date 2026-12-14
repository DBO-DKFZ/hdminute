'use strict';
/* Heidelberger Präventionsminute – student app (iPad-optimised, German UI). */
(function () {
  const $ = (sel, root = document) => root.querySelector(sel);
  const main = $('#main');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nl2br = (s) => esc(s).replace(/\n/g, '<br>');
  const say = (msg) => { $('#live').textContent = ''; setTimeout(() => { $('#live').textContent = msg; }, 30); };
  const fmtDate = (ds, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
    ds ? new Date(ds + 'T12:00:00').toLocaleDateString('de-DE', opts) : '';

  // ---------- Device association ----------
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* cookie still works */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };
  const params = new URLSearchParams(location.search);
  if (params.get('preview')) {
    try { sessionStorage.setItem('hdm_preview', params.get('preview')); } catch { /* ignore */ }
    history.replaceState(null, '', '/');
  }
  let previewToken = null;
  try { previewToken = sessionStorage.getItem('hdm_preview'); } catch { /* ignore */ }
  const token = () => previewToken || store.get('hdm_device');
  if (previewToken) $('#previewbar').hidden = false;

  // ---------- API with connection handling ----------
  let netDown = false;
  function setNet(down) {
    if (netDown === down) return;
    netDown = down;
    $('#net').hidden = !down;
    if (!down) say('Verbindung wiederhergestellt.');
  }
  class ApiError extends Error { constructor(status, body) { super(body?.message || 'Fehler'); this.status = status; this.body = body || {}; } }
  async function api(method, url, body, { retry = false, keepalive = false } = {}) {
    let delay = 1000;
    for (;;) {
      try {
        const headers = { 'Content-Type': 'application/json' };
        const t = token(); if (t) headers['X-Device-Token'] = t;
        const res = await fetch('/api/s' + url, { method, headers, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin', keepalive });
        setNet(false);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new ApiError(res.status, data);
        return data;
      } catch (e) {
        if (e instanceof ApiError) throw e;
        setNet(true);
        if (!retry) throw new ApiError(0, { error: 'network', message: 'Keine Verbindung. Bitte versuche es gleich noch einmal.' });
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, 15000);
      }
    }
  }
  // Pending requests retry on their own; an error page is replaced by the last valid state once we are back online.
  window.addEventListener('online', () => { if (main.querySelector('.notice.bad')) refresh(); });

  // ---------- Small UI helpers ----------
  // ---------- Full-screen video ----------
  // Browsers only allow full screen (and starting playback with sound) in response to a tap, so enter() must be
  // called synchronously inside the tap handler, before any request to the server.
  const stage = $('#stage');
  const fullscreen = {
    primed: null,
    supported() { return !!(stage.requestFullscreen || stage.webkitRequestFullscreen); },
    active() { return !!(document.fullscreenElement || document.webkitFullscreenElement); },
    request() {
      const req = stage.requestFullscreen || stage.webkitRequestFullscreen;
      if (!req || this.active()) return;
      try { const p = req.call(stage); if (p && p.catch) p.catch(() => {}); } catch { /* not allowed – the video layer still covers the screen */ }
    },
    /** Shows the video layer (with a loading spinner) and switches it to full screen – call inside the tap handler. */
    enter() {
      showStage('<div class="overlay" role="status"><span class="spinner" aria-hidden="true"></span><span>Video wird vorbereitet …</span></div>');
      this.request();
      // A video element touched during the tap may later start playing with sound (iPad Safari), so create it now.
      const v = document.createElement('video');
      v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', ''); v.preload = 'auto';
      try { v.load(); } catch { /* ignore */ }
      this.primed = v;
    },
    takeVideo() { const v = this.primed; this.primed = null; return v; },
    exit() {
      this.primed = null;
      if (!this.active()) return;
      const ex = document.exitFullscreen || document.webkitExitFullscreen;
      try { const p = ex.call(document); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
    },
  };

  const view = { cleanup: null };
  const runCleanup = () => { if (view.cleanup) { try { view.cleanup(); } catch { /* ignore */ } view.cleanup = null; } };
  /** Renders into the full-screen video layer (covers the whole screen). */
  function showStage(html) {
    runCleanup();
    document.body.classList.add('video-mode');
    main.innerHTML = '';
    stage.hidden = false;
    stage.innerHTML = html;
  }
  /** Renders a normal screen; leaves the video layer and full screen. */
  function render(html, { focus = true } = {}) {
    runCleanup();
    if (!stage.hidden) { stage.hidden = true; stage.innerHTML = ''; }
    document.body.classList.remove('video-mode');
    fullscreen.exit();
    main.innerHTML = html;
    window.scrollTo(0, 0);
    if (focus) { const h = main.querySelector('h1, h2'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } }
  }
  function on(id, fn) { const el = typeof id === 'string' ? $('#' + id) : id; if (el) el.addEventListener('click', fn); }
  function loading(text = 'Wird geladen …') { render(`<div class="loading-page" role="status"><span class="spinner" aria-hidden="true"></span> ${esc(text)}</div>`, { focus: false }); }
  function confirmDialog(title, text, okLabel, cancelLabel = 'Abbrechen') {
    return new Promise((resolve) => {
      const root = $('#dialog-root');
      root.innerHTML = `<div class="dialog-backdrop"><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dlg-t">
        <h2 id="dlg-t">${esc(title)}</h2><p>${esc(text)}</p>
        <div class="actions end"><button class="secondary" id="dlg-no">${esc(cancelLabel)}</button><button id="dlg-ok">${esc(okLabel)}</button></div></div></div>`;
      const close = (v) => { root.innerHTML = ''; resolve(v); };
      on('dlg-no', () => close(false)); on('dlg-ok', () => close(true));
      $('#dlg-no').focus();
      root.querySelector('.dialog-backdrop').addEventListener('keydown', (e) => { if (e.key === 'Escape') close(false); });
    });
  }
  function errorBox(e) { return `<div class="notice bad" role="alert">${esc(e.body?.message || e.message || 'Es ist ein Fehler aufgetreten.')}</div>`; }
  /** Error screen that always offers a way on: "try again" and, optionally, a way back. */
  function errorPage(e, retry, back = null) {
    render(`<section class="card"><h1>Das hat leider nicht geklappt</h1>${errorBox(e)}
      <div class="actions"><button id="err-retry">Erneut versuchen</button>${back ? `<button class="secondary" id="err-back">${esc(back.label)}</button>` : ''}</div></section>`);
    on('err-retry', retry);
    if (back) on('err-back', back.fn);
  }

  // ---------- Header ----------
  let state = null;
  function renderWho() {
    const who = $('#who');
    if (!state) { who.innerHTML = ''; return; }
    const p = state.participant;
    who.innerHTML = `<span class="chip">${esc(p.school)} · Klasse ${esc(p.className)} · Code <b>${esc(p.code)}</b></span>
      <button class="ghost small-btn" id="logout-btn" aria-label="Abmelden – zum Beispiel, damit sich eine andere Person anmelden kann">Abmelden</button>`;
    on('logout-btn', logout);
  }
  async function logout() {
    const ok = await confirmDialog('Abmelden?', 'Deine Antworten und Punkte bleiben gespeichert. Danach kann sich eine andere Person auf diesem iPad anmelden.', 'Ja, abmelden');
    if (!ok) return;
    try { await api('POST', '/logout'); } catch { /* still clear locally */ }
    store.del('hdm_device');
    if (previewToken) { try { sessionStorage.removeItem('hdm_preview'); } catch { /* ignore */ } previewToken = null; $('#previewbar').hidden = true; }
    state = null; renderWho();
    entry.reset(); entry.show();
  }

  // ---------- Entry: school → class → new/returning → code ----------
  const entry = {
    s: {},
    reset() { this.s = { step: 'school' }; },
    async show() {
      const s = this.s;
      // Progress indicator (not clickable): finished steps get a check mark, the current step is filled in.
      const cur = s.step === 'school' ? 0 : s.step === 'class' ? 1 : 2;
      const steps = `<ol class="steps" aria-label="Anmeldung in 3 Schritten">${['Schule', 'Klasse', 'Code'].map((label, i) => {
        const st = i < cur ? 'done' : i === cur ? 'on' : 'todo';
        return `<li class="${st}" ${st === 'on' ? 'aria-current="step"' : ''}><span class="num" aria-hidden="true">${st === 'done' ? '✓' : i + 1}</span>${label}${st === 'done' ? '<span class="sr-only"> (erledigt)</span>' : ''}</li>`;
      }).join('')}</ol>`;
      if (s.step === 'school') {
        loading();
        let schools;
        try { schools = await api('GET', '/schools', null, { retry: true }); } catch (e) { return errorPage(e, () => this.show()); }
        render(`<section class="card">${steps}<h1>Willkommen bei der Präventionsminute!</h1>
          <p class="intro">An jedem Schultag gibt es hier ein kurzes Video und danach eine Quizfrage. Jede richtige Antwort bringt deiner Klasse einen Punkt.</p>
          <p>Melde dich einmal an – danach erkennt dich dieses iPad wieder. Wähle zuerst deine <strong>Schule</strong> aus.</p>
          ${schools.length ? `<div class="choice-list">${schools.map((x) => `<button data-id="${x.id}" data-name="${esc(x.name)}">${esc(x.name)}</button>`).join('')}</div>`
            : '<div class="notice warn">Es sind noch keine Schulen eingerichtet. Bitte wende dich an das Studienteam.</div>'}</section>`);
        main.querySelectorAll('.choice-list button').forEach((b) => on(b, () => { s.school = { id: +b.dataset.id, name: b.dataset.name }; s.step = 'class'; this.show(); }));
      } else if (s.step === 'class') {
        loading();
        let classes;
        try { classes = await api('GET', `/schools/${s.school.id}/classes`, null, { retry: true }); }
        catch (e) { return errorPage(e, () => this.show(), { label: '← Andere Schule wählen', fn: () => { s.step = 'school'; this.show(); } }); }
        render(`<section class="card">${steps}<h1>Deine Klasse</h1><p>Schule: <strong>${esc(s.school.name)}</strong>. Wähle jetzt deine <strong>Klasse</strong>.</p>
          ${classes.length ? `<div class="choice-list">${classes.map((x) => `<button data-id="${x.id}" data-name="${esc(x.name)}" data-full="${x.full ? 1 : 0}">Klasse ${esc(x.name)}</button>`).join('')}</div>`
            : '<div class="notice warn">Für diese Schule sind noch keine Klassen eingerichtet.</div>'}
          <div class="actions"><button class="secondary" id="back">← Andere Schule wählen</button></div></section>`);
        main.querySelectorAll('.choice-list button').forEach((b) => on(b, () => { s.cls = { id: +b.dataset.id, name: b.dataset.name, full: b.dataset.full === '1' }; s.step = 'mode'; this.show(); }));
        on('back', () => { s.step = 'school'; this.show(); });
      } else if (s.step === 'mode') {
        render(`<section class="card">${steps}<h1>Warst du schon einmal dabei?</h1>
          <p>${esc(s.school.name)} · Klasse ${esc(s.cls.name)}</p>
          <div id="m-full" role="alert"></div>
          <div class="stack"><button class="big" id="m-new">Ich bin zum ersten Mal hier</button>
          <button class="big secondary" id="m-ret">Ich war schon dabei und habe einen Code</button></div>
          <div class="actions"><button class="ghost" id="back">← Andere Klasse wählen</button></div></section>`);
        on('m-new', () => {
          // A full class takes no new registrations; returning participants can still sign in.
          if (s.cls.full) { $('#m-full').innerHTML = '<div class="notice warn">Diese Klasse ist schon voll. Neue Anmeldungen sind nicht mehr möglich. Bitte prüfe, ob du die richtige Klasse gewählt hast, und sprich sonst mit deiner Lehrkraft.</div>'; return; }
          s.mode = 'new'; s.step = 'code'; this.show();
        });
        on('m-ret', () => { s.mode = 'returning'; s.step = 'code'; this.show(); });
        on('back', () => { s.step = 'class'; this.show(); });
      } else if (s.step === 'code') {
        // Label text is editable by staff; fall back to the default if it cannot be loaded.
        const texts = await api('GET', '/texts').catch(() => null);
        const codeLabel = (texts && texts.codeLabel) || 'Dein Code (6 Zeichen: Buchstaben und/oder Ziffern)';
        render(`<section class="card">${steps}<h1>${s.mode === 'new' ? 'Gib deinen Code ein' : 'Willkommen zurück! Gib deinen Code ein'}</h1>
          <p>${esc(s.school.name)} · Klasse ${esc(s.cls.name)}</p>
          <form id="code-form" novalidate>
            <div class="field"><label for="code">${esc(codeLabel)}</label>
            <input id="code" class="code-input" maxlength="6" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false"
              inputmode="text" aria-describedby="code-hint code-err" value="${esc(s.code || '')}">
            <div class="hint" id="code-hint">Groß- und Kleinschreibung ist egal. Achte auf 0 (Null) und O (Buchstabe).</div>
            <div class="error-text" id="code-err" role="alert"></div></div>
            <div class="actions"><button type="submit" id="code-ok">${s.mode === 'new' ? 'Anmelden' : 'Weitermachen'}</button>
            <button type="button" class="secondary" id="back">← Zurück</button></div>
          </form>
          <div class="actions"><button class="ghost" id="help">Code vergessen oder falsche Klasse gewählt?</button></div></section>`);
        const input = $('#code');
        input.addEventListener('input', () => { input.value = input.value.toUpperCase().replace(/\s/g, ''); input.removeAttribute('aria-invalid'); $('#code-err').textContent = ''; });
        input.focus();
        on('back', () => { s.step = 'mode'; this.show(); });
        on('help', () => help.show({ schoolId: s.school.id, classId: s.cls.id, code: input.value }, () => this.show()));
        $('#code-form').addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const code = input.value.trim().toUpperCase();
          s.code = code;
          let err = '';
          if (code.length !== 6) err = `Der Code muss genau 6 Zeichen haben (du hast ${code.length}).`;
          else if (!/^[A-Z0-9]{6}$/.test(code)) err = 'Der Code darf nur Buchstaben (A–Z) und Ziffern (0–9) enthalten.';
          if (err) { input.setAttribute('aria-invalid', 'true'); $('#code-err').textContent = err; input.focus(); return; }
          const btn = $('#code-ok'); btn.disabled = true; btn.textContent = 'Bitte warten …';
          try {
            const r = await api('POST', '/register', { schoolId: s.school.id, classId: s.cls.id, code, mode: s.mode });
            if (!previewToken) store.set('hdm_device', r.token);
            this.reset();
            refresh();
          } catch (e) {
            btn.disabled = false; btn.textContent = s.mode === 'new' ? 'Anmelden' : 'Weitermachen';
            if (e.body.error === 'conflict') { s.step = 'conflict'; this.show(); }
            else if (e.body.error === 'not_found') { s.step = 'notfound'; this.show(); }
            else { $('#code-err').textContent = e.body.message || 'Es ist ein Fehler aufgetreten.'; }
          }
        });
      } else if (s.step === 'conflict') {
        render(`<section class="card">${steps}<h1>Dieser Code ist schon vergeben</h1>
          <div class="notice warn">In <strong>${esc(s.school.name)}, Klasse ${esc(s.cls.name)}</strong> ist der Code <strong>${esc(s.code)}</strong> bereits angemeldet.</div>
          <p>Was möchtest du tun?</p>
          <div class="stack">
            <button class="big" id="c-fix">Ich habe mich vertippt – Code korrigieren</button>
            <button class="big secondary" id="c-ret">Ich war doch schon dabei – mit diesem Code weitermachen</button>
            <button class="big secondary" id="c-help">Das ist wirklich mein Code – Studienteam benachrichtigen</button>
          </div></section>`);
        on('c-fix', () => { s.step = 'code'; this.show(); });
        on('c-ret', () => { s.mode = 'returning'; s.step = 'code'; this.show(); });
        on('c-help', () => help.show({ schoolId: s.school.id, classId: s.cls.id, code: s.code, kind: 'conflict' }, () => { s.step = 'code'; this.show(); }));
      } else if (s.step === 'notfound') {
        render(`<section class="card">${steps}<h1>Kein Eintrag gefunden</h1>
          <div class="notice warn">Für <strong>${esc(s.school.name)}, Klasse ${esc(s.cls.name)}</strong> und den Code <strong>${esc(s.code)}</strong> haben wir keinen Eintrag gefunden.</div>
          <p>Prüfe bitte, ob Schule, Klasse und Code stimmen.</p>
          <div class="stack">
            <button class="big" id="n-fix">Code noch einmal eingeben</button>
            <button class="big secondary" id="n-class">Andere Schule oder Klasse wählen</button>
            <button class="big secondary" id="n-new">Ich bin doch zum ersten Mal hier</button>
            <button class="big secondary" id="n-help">Hilfe vom Studienteam</button>
          </div></section>`);
        on('n-fix', () => { s.step = 'code'; this.show(); });
        on('n-class', () => { s.step = 'school'; this.show(); });
        on('n-new', () => { s.mode = 'new'; s.step = 'code'; this.show(); });
        on('n-help', () => help.show({ schoolId: s.school.id, classId: s.cls.id, code: s.code, kind: 'forgotten' }, () => { s.step = 'code'; this.show(); }));
      }
    },
  };

  // ---------- Help / recovery (operator-managed) ----------
  const help = {
    show(ctx, back) {
      render(`<section class="card"><h1>Hilfe</h1>
        <h2>Code vergessen?</h2>
        <p>Deinen Code findest du auf deinem Code-Zettel. Wenn du ihn nicht mehr hast, sprich mit deiner Lehrkraft. Das Studienteam kann dir dann helfen.
        Aus Datenschutzgründen zeigt die App keine Codes an.</p>
        <h2>Falsche Schule oder Klasse gewählt?</h2>
        <p>Wenn du dich schon mit der falschen Klasse angemeldet hast, melde dich bitte nicht neu an. Sag deiner Lehrkraft Bescheid – das Studienteam korrigiert das, ohne dass deine Punkte verloren gehen.</p>
        <h2>Studienteam benachrichtigen</h2>
        <form id="help-form">
          <div class="field"><label for="h-kind">Worum geht es?</label>
            <select id="h-kind">
              <option value="forgotten">Ich habe meinen Code vergessen</option>
              <option value="conflict">Mein Code wird als „schon vergeben“ angezeigt</option>
              <option value="wrong_class">Ich habe die falsche Schule oder Klasse gewählt</option>
              <option value="other">Etwas anderes</option>
            </select></div>
          <div class="field" style="margin-top:12px"><label for="h-note">Nachricht (optional, bitte keinen Namen angeben)</label>
            <textarea id="h-note" rows="3" maxlength="500"></textarea></div>
          <div class="actions"><button type="submit" id="h-send">Nachricht senden</button><button type="button" class="secondary" id="h-back">← Zurück</button></div>
          <div id="h-msg"></div>
        </form></section>`);
      if (ctx.kind) $('#h-kind').value = ctx.kind;
      on('h-back', back);
      $('#help-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        $('#h-send').disabled = true;
        try {
          await api('POST', '/report', { kind: $('#h-kind').value, note: $('#h-note').value, schoolId: ctx.schoolId, classId: ctx.classId, code: ctx.code });
          $('#h-msg').innerHTML = '<div class="notice ok" role="status">Danke! Das Studienteam wurde benachrichtigt. Bitte sprich auch mit deiner Lehrkraft.</div>';
        } catch (e) { $('#h-msg').innerHTML = errorBox(e); $('#h-send').disabled = false; }
      });
    },
  };

  // ---------- Home ----------
  const REASONS = {
    before_pilot: 'Die Präventionsminute startet bald.',
    after_pilot: 'Die Präventionsminute ist beendet. Vielen Dank fürs Mitmachen!',
    no_school_day: 'Heute ist kein Schultag – heute gibt es kein neues Video.',
    pause: 'Gerade ist Pause (z. B. Ferien) – heute gibt es kein neues Video.',
    no_month: 'Heute gibt es kein neues Video.',
    pool_exhausted: 'Super – du hast alle Videos dieses Monats gesehen!',
    control: 'Für dich gibt es im Moment keine Aufgabe. Danke fürs Mitmachen!',
  };

  async function refresh() {
    if (!token()) { state = null; renderWho(); entry.reset(); return entry.show(); }
    loading();
    try {
      state = await api('GET', '/state', null, { retry: true });
    } catch (e) {
      if (e.status === 401) {
        store.del('hdm_device'); state = null; renderWho(); entry.reset();
        render(`<section class="card"><h1>Bitte melde dich an</h1><p>Wir konnten dich auf diesem iPad nicht mehr finden. Wähle deine Schule und Klasse und gib deinen Code ein – deine bisherigen Antworten und Punkte bleiben erhalten.</p>
          <div class="actions"><button id="go">Weiter zur Anmeldung</button></div></section>`);
        return on('go', () => entry.show());
      }
      return render(errorBox(e) + '<div class="actions"><button id="again">Erneut versuchen</button></div>'), on('again', refresh);
    }
    renderWho();
    home();
  }

  function home() {
    const st = state; const n = st.next;
    let heroHtml = '';
    if (n.kind === 'questionnaire') {
      heroHtml = `<section class="card hero"><div class="eyebrow">Als Nächstes</div><h2>Fragebogen: ${esc(n.title)}</h2>
        <p>Bitte fülle zuerst diesen Fragebogen aus${st.participant.intervention ? '. Danach geht es mit dem Video weiter.' : '.'}</p>
        <button class="big" data-q="${n.administrationId}">${n.status === 'interrupted' ? 'Fragebogen fortsetzen' : 'Fragebogen starten'}</button></section>`;
    } else if (n.kind === 'video') {
      heroHtml = `<section class="card hero"><div class="eyebrow">Deine Präventionsminute für heute</div>
        <h2>${n.mode === 'resume' ? 'Mach dort weiter, wo du aufgehört hast' : 'Heute gibt es ein neues Video'}</h2>
        <p>Schau dir das Video an und beantworte danach eine Quizfrage. Jede richtige Antwort bringt deiner Klasse einen Punkt.</p>
        <button class="big" id="go-video">${n.mode === 'resume' ? '▶ Weitermachen' : '▶ Video starten'}</button></section>`;
    } else if (n.kind === 'done_today') {
      heroHtml = `<section class="card hero"><div class="eyebrow">Geschafft</div><h2>Für heute bist du fertig! 🎉</h2>
        <p>${n.nextDate ? `Das nächste Video gibt es am <strong>${esc(fmtDate(n.nextDate))}</strong>.` : 'Danke fürs Mitmachen!'}</p>
        ${n.ratingPending ? '<div id="late-rating"></div>' : ''}</section>`;
    } else {
      const reason = n.reason === 'control' && st.questionnaires.length ? 'Für dich gibt es heute nur Fragebögen.' : REASONS[n.reason] || 'Heute gibt es kein neues Video.';
      heroHtml = `<section class="card hero"><div class="eyebrow">Heute</div><h2>${esc(reason)}</h2>
        ${n.hasUnfinished && n.nextDate ? `<p>Dein angefangenes Video kannst du am <strong>${esc(fmtDate(n.nextDate))}</strong> weitermachen.</p>`
          : n.nextDate && n.reason !== 'control' ? `<p>Das nächste Video gibt es am <strong>${esc(fmtDate(n.nextDate))}</strong>.</p>` : ''}</section>`;
    }
    const optional = st.questionnaires.filter((q) => !(n.kind === 'questionnaire' && q.administrationId === n.administrationId));
    const qHtml = optional.length ? `<section class="card"><h2>Fragebögen</h2><div class="q-list">${optional.map((q) => `<div class="q-item">
        <div><strong>${esc(q.title)}</strong> ${q.required ? '<span class="badge req">Pflicht</span>' : '<span class="badge">freiwillig</span>'}
        ${q.status === 'interrupted' ? '<span class="badge">angefangen</span>' : ''}</div>
        <button class="small-btn ${q.required ? '' : 'secondary'}" data-q="${q.administrationId}">${q.status === 'interrupted' ? 'Fortsetzen' : 'Ausfüllen'}</button></div>`).join('')}</div></section>` : '';
    render(`<h1 class="home-h">Hallo!</h1>
      <p class="muted home-date">${esc(fmtDate(st.today, { weekday: 'long', day: 'numeric', month: 'long' }))}${st.month ? ` · ${esc(st.month.label)}` : ''}</p>
      ${heroHtml}${qHtml}
      ${st.showRanking ? '<div class="actions"><button class="secondary" id="go-rank">🏆 Klassen-Rangliste ansehen</button></div>' : ''}`);
    main.querySelectorAll('[data-q]').forEach((b) => on(b, () => questionnaire.start(+b.dataset.q)));
    on('go-video', () => { fullscreen.enter(); activity.start(); });
    on('go-rank', ranking);
    if (n.kind === 'done_today' && n.ratingPending) lateRating(n.activityId);
  }

  async function lateRating(activityId) {
    const box = $('#late-rating'); if (!box) return;
    box.innerHTML = ratingHtml();
    bindRating(box, activityId, () => { box.innerHTML = '<div class="notice ok" role="status">Danke für deine Bewertung!</div>'; });
  }

  // ---------- Video activity ----------
  const activity = {
    a: null,
    async start() {
      if (stage.hidden) fullscreen.enter(); // normally already done by the tap handler
      try {
        const r = await api('POST', '/activity/start', null, { retry: true });
        this.a = r.activity;
        this.route();
      } catch (e) {
        render(errorBox(e) + '<div class="actions"><button id="home">Zur Startseite</button></div>'); on('home', refresh);
      }
    },
    route() {
      const a = this.a;
      if (a.step === 'video') this.video();
      else if (a.step === 'quiz') this.quiz();
      else this.result();
    },

    video({ fromQuiz = false } = {}) {
      const a = this.a;
      if (!a.video || !a.video.url) { render('<div class="notice bad">Dieses Video ist leider nicht verfügbar.</div><div class="actions"><button id="home">Zur Startseite</button></div>'); return on('home', refresh); }
      // The video fills the whole screen. Controls float on top: a top strip (shown at the start and while paused,
      // hidden during playback), the play button when paused, and "Weiter" in the corner once it is unlocked.
      showStage(`<h1 class="sr-only">Video: ${esc(a.video.title)}</h1>
        <video id="vid" playsinline webkit-playsinline preload="auto" ${a.video.poster ? `poster="${esc(a.video.poster)}"` : ''} src="${esc(a.video.url)}"></video>
        <div class="overlay" id="ov-load" role="status"><span class="spinner" aria-hidden="true"></span><span>Video wird geladen …</span></div>
        <div class="overlay" id="ov-play" hidden><button class="bigplay" id="bigplay" aria-label="Video abspielen">▶ Abspielen</button></div>
        <div class="overlay" id="ov-err" hidden><p>Das Video konnte nicht geladen werden.</p><button class="bigplay" id="retry">Erneut versuchen</button></div>
        <div class="vtop" id="vtop">
          <div class="vtext"><strong>${esc(a.video.title)}</strong>
            <span id="vhint">${a.unlocked ? 'Du kannst das Video so oft ansehen, wie du möchtest. Tippe auf „Weiter“, wenn du bereit bist.' : 'Schau dir das Video bis zum Ende an. Danach kannst du auf „Weiter“ tippen. Tippe auf das Video, um es anzuhalten.'}</span></div>
          <button class="stage-btn" id="fs-btn" hidden>⛶ Vollbild</button>
          <button class="stage-btn" id="home">← Später weitermachen</button>
        </div>
        <div class="vlocked" id="vlocked" role="status" hidden>Schau dir das Video erst bis zum Ende an. Danach kannst du auf „Weiter“ tippen.</div>
        <button class="big vnext" id="next" ${a.unlocked ? '' : 'aria-disabled="true"'}>Weiter →</button>`);

      // Reuse the video element created during the tap (see fullscreen.enter) so playback may start with sound.
      const primed = fullscreen.takeVideo();
      if (primed) {
        const tpl = $('#vid', stage);
        for (const at of [...tpl.attributes]) primed.setAttribute(at.name, at.value);
        tpl.replaceWith(primed);
      }
      const fsBtn = $('#fs-btn', stage);
      const updateFs = () => { fsBtn.hidden = !fullscreen.supported() || fullscreen.active(); };
      document.addEventListener('fullscreenchange', updateFs); document.addEventListener('webkitfullscreenchange', updateFs);
      updateFs();
      on(fsBtn, () => fullscreen.request());

      const v = $('#vid', stage);
      const show = (id, vis) => { $('#' + id, stage).hidden = !vis; };
      // Top strip: visible at the start and while paused; fades out 4 s after playback (re)starts.
      let ctlTimer = null;
      const showControls = (autoHide) => {
        stage.classList.remove('hide-ctl'); clearTimeout(ctlTimer);
        if (autoHide) ctlTimer = setTimeout(() => { if (!v.paused) stage.classList.add('hide-ctl'); }, 4000);
      };
      showControls(false);
      let lastT = 0; let watchedThisLoop = 0; let pendingDelta = 0; let sentPlayStart = false; let stallTimer = null; let alive = true; let unlocking = false;
      const send = (type, extra = {}, opts = {}) => {
        const delta = pendingDelta; pendingDelta = 0;
        return api('POST', `/activity/${a.id}/event`, { type, deltaSeconds: delta, position: v.currentTime || 0, ...extra }, opts)
          .catch((e) => { if (e.status === 0) pendingDelta += delta; throw e; });
      };
      const quiet = (p) => p.catch(() => {});
      const hb = setInterval(() => { if (!v.paused && pendingDelta > 0) quiet(send('heartbeat')); }, 10000);
      const tryPlay = () => v.play().then(() => show('ov-play', false)).catch(() => { show('ov-load', false); show('ov-play', true); showControls(false); $('#bigplay', stage).focus(); });
      // Every tap that starts playback also (re-)enters full screen.
      const playTap = () => { fullscreen.request(); show('ov-play', false); tryPlay(); };
      const unlock = () => {
        a.unlocked = true;
        const nb = $('#next', stage); nb.removeAttribute('aria-disabled');
        $('#vlocked', stage).hidden = true;
        $('#vhint', stage).textContent = 'Super! Du kannst das Video weiter ansehen oder auf „Weiter“ tippen.';
        say('Du kannst jetzt auf „Weiter“ tippen.');
      };

      v.addEventListener('loadstart', () => show('ov-load', true));
      v.addEventListener('waiting', () => {
        show('ov-load', true);
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => quiet(send('interruption', { detail: 'stalled>5s' })), 5000);
      });
      v.addEventListener('canplay', () => { show('ov-load', false); clearTimeout(stallTimer); });
      v.addEventListener('playing', () => {
        show('ov-load', false); show('ov-play', false); clearTimeout(stallTimer); showControls(true);
        if (!sentPlayStart) { sentPlayStart = true; quiet(send('play_start', fromQuiz ? { detail: 'replay_from_quiz' } : {})); }
      });
      v.addEventListener('pause', () => {
        if (v.ended || !alive) return;
        show('ov-play', true); showControls(false); quiet(send('pause'));
      });
      v.addEventListener('timeupdate', () => {
        const t = v.currentTime; const d = t - lastT;
        if (d > 0 && d < 1.5 && !v.seeking) { watchedThisLoop += d; pendingDelta += d; }
        lastT = t;
      });
      v.addEventListener('seeking', () => { lastT = v.currentTime; });
      v.addEventListener('error', () => { show('ov-load', false); show('ov-err', true); quiet(send('interruption', { detail: 'media_error_' + (v.error?.code || '?') })); });
      v.addEventListener('ended', async () => {
        // Some files (e.g. streamed WebM) report an infinite duration; the end position is then the real length.
        const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : v.currentTime || 0;
        const full = dur > 0 && watchedThisLoop >= dur * 0.9 - 0.5;
        watchedThisLoop = 0; lastT = 0;
        if (full) {
          if (!a.unlocked && !unlocking) {
            unlocking = true;
            try { const r = await send('full_playback', {}, { retry: true }); if (r.unlocked && alive) unlock(); }
            catch (e) { /* rejected as implausible – keeps looping */ }
            unlocking = false;
          } else quiet(send('full_playback'));
        }
        if (!alive) return;
        // Loop: restart from the beginning (the quiz is never opened automatically).
        v.currentTime = 0;
        tryPlay();
      });
      // Tapping the video pauses it; tapping again (anywhere on the paused screen) plays it.
      v.addEventListener('click', () => { if (v.paused) playTap(); else v.pause(); });
      $('#ov-play', stage).addEventListener('click', playTap);
      on($('#retry', stage), () => { fullscreen.request(); show('ov-err', false); v.load(); tryPlay(); });
      // Before one complete playback "Weiter" stays tappable but locked: a tap explains why instead of doing nothing.
      let lockedTimer = null;
      on($('#next', stage), async () => {
        const nb = $('#next', stage);
        if (!a.unlocked) {
          const msg = $('#vlocked', stage);
          msg.hidden = false; showControls(true); say(msg.textContent);
          clearTimeout(lockedTimer); lockedTimer = setTimeout(() => { msg.hidden = true; }, 4000);
          return;
        }
        nb.disabled = true; alive = false; v.pause();
        try { await send('heartbeat', {}, { retry: true }).catch(() => {}); const r = await api('POST', `/activity/${a.id}/next`, null, { retry: true }); this.a = r.activity; this.quiz(); }
        catch (e) { alive = true; nb.disabled = false; render(errorBox(e) + '<div class="actions"><button id="back">Zurück zum Video</button></div>'); on('back', () => { fullscreen.enter(); this.video(); }); }
      });
      on($('#home', stage), () => { alive = false; v.pause(); refresh(); });
      const onHide = () => { if (document.visibilityState === 'hidden' && !v.paused) { v.pause(); } };
      document.addEventListener('visibilitychange', onHide);
      const onUnload = () => { if (pendingDelta > 0) quiet(send('pause', { detail: 'page_closed' }, { keepalive: true })); };
      window.addEventListener('pagehide', onUnload);
      view.cleanup = () => {
        alive = false; clearInterval(hb); clearTimeout(stallTimer); clearTimeout(ctlTimer); clearTimeout(lockedTimer); stage.classList.remove('hide-ctl');
        if (pendingDelta > 0) quiet(send('pause', { detail: 'left_video' }));
        document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', onUnload);
        document.removeEventListener('fullscreenchange', updateFs); document.removeEventListener('webkitfullscreenchange', updateFs);
        v.pause(); v.removeAttribute('src'); v.load();
      };
      tryPlay();
    },

    quiz() {
      const a = this.a; const q = a.quiz;
      if (!q) { render('<div class="notice bad">Die Quizfrage ist gerade nicht verfügbar.</div><div class="actions"><button id="home">Zur Startseite</button></div>'); return on('home', refresh); }
      let choice = null;
      render(`<section class="card"><div class="eyebrow">Quizfrage</div><h1>${esc(q.question)}</h1>
        <div class="options" role="radiogroup" aria-label="Antwortmöglichkeiten">
          ${q.options.map((o, i) => `<button class="option" role="radio" aria-checked="false" data-i="${i}"><span class="letter" aria-hidden="true">${'ABC'[i]}</span><span>${esc(o)}</span></button>`).join('')}
        </div>
        <div id="qmsg"></div>
        <div class="actions"><button class="big" id="submit" disabled>Antwort abgeben</button></div>
        <div class="actions"><button class="ghost" id="rewatch">▶ Video noch einmal ansehen</button></div></section>`);
      const opts = [...main.querySelectorAll('.option')];
      const pick = (i) => { choice = i; opts.forEach((b, k) => { b.setAttribute('aria-checked', String(k === i)); b.tabIndex = k === i ? 0 : -1; }); $('#submit').disabled = false; };
      opts.forEach((b, i) => {
        b.tabIndex = i === 0 ? 0 : -1;
        on(b, () => pick(i));
        b.addEventListener('keydown', (e) => {
          const d = ['ArrowDown', 'ArrowRight'].includes(e.key) ? 1 : ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : 0;
          if (d) { e.preventDefault(); const k = (i + d + opts.length) % opts.length; opts[k].focus(); pick(k); }
        });
      });
      on('rewatch', () => { fullscreen.enter(); this.video({ fromQuiz: true }); });
      on('submit', async () => {
        if (choice == null) return;
        const btn = $('#submit'); btn.disabled = true; btn.textContent = 'Antwort wird gesendet …';
        opts.forEach((b) => { b.disabled = true; });
        try {
          const r = await api('POST', `/activity/${a.id}/answer`, { optionIndex: choice }, { retry: true });
          this.a = r.activity; this.result();
        } catch (e) {
          btn.disabled = false; btn.textContent = 'Antwort abgeben'; opts.forEach((b) => { b.disabled = false; });
          $('#qmsg').innerHTML = errorBox(e);
        }
      });
    },

    result() {
      const a = this.a; const r = a.result || {};
      render(`<section class="card"><div class="result ${r.correct ? 'ok' : 'bad'}" role="status">
          <div class="icon" aria-hidden="true">${r.correct ? '✓' : '✗'}</div>
          <div><h1>${r.correct ? 'Richtig!' : 'Leider nicht richtig.'}</h1>
          ${r.feedback ? `<p>${nl2br(r.feedback)}</p>` : ''}
          ${r.points ? '<p><strong>+1 Punkt für deine Klasse!</strong></p>' : ''}</div></div></section>
        <section class="card" id="rate-card">${a.rating ? '<p class="notice ok">Danke für deine Bewertung!</p>' : ratingHtml()}</section>
        <div class="actions"><button class="big" id="done">Fertig</button></div>`);
      if (!a.rating) bindRating($('#rate-card'), a.id, () => { $('#rate-card').innerHTML = '<div class="notice ok" role="status">Danke für deine Bewertung!</div>'; $('#done').focus(); });
      on('done', refresh);
    },
  };

  function ratingHtml() {
    return `<h2 id="rate-h">Wie hat dir das Video gefallen?</h2>
      <div class="rating" role="group" aria-labelledby="rate-h">
        <button data-r="up"><span class="emoji" aria-hidden="true">👍</span><span>Gut</span></button>
        <button data-r="neutral"><span class="emoji" aria-hidden="true">😐</span><span>Geht so</span></button>
        <button data-r="down"><span class="emoji" aria-hidden="true">👎</span><span>Nicht gut</span></button>
      </div><div class="rmsg"></div>`;
  }
  function bindRating(root, activityId, done) {
    root.querySelectorAll('[data-r]').forEach((b) => on(b, async () => {
      root.querySelectorAll('[data-r]').forEach((x) => { x.disabled = true; x.setAttribute('aria-pressed', String(x === b)); });
      try { await api('POST', `/activity/${activityId}/rating`, { rating: b.dataset.r }, { retry: true }); done(); }
      catch (e) { root.querySelector('.rmsg').innerHTML = errorBox(e); root.querySelectorAll('[data-r]').forEach((x) => { x.disabled = false; }); }
    }));
  }

  // ---------- Questionnaires ----------
  const questionnaire = {
    async start(aid) {
      loading('Fragebogen wird geladen …');
      let q;
      try { q = await api('POST', `/questionnaires/${aid}/start`, null, { retry: true }); }
      catch (e) { render(errorBox(e) + '<div class="actions"><button id="home">Zur Startseite</button></div>'); return on('home', refresh); }
      this.q = q; this.answers = { ...q.answers };
      const firstOpen = q.questions.findIndex((x) => this.answers[x.id] == null);
      this.i = Object.keys(this.answers).length ? Math.max(firstOpen, 0) : -1; // -1 = intro page
      if (this.i === -1 && !q.instructions) this.i = 0;
      this.page();
    },
    page() {
      const q = this.q; const i = this.i; const total = q.questions.length;
      if (i === -1) {
        render(`<section class="card"><div class="eyebrow">Fragebogen</div><h1>${esc(q.title)}</h1><p>${nl2br(q.instructions)}</p>
          <div class="actions"><button class="big" id="begin">Los geht's</button></div>
          <div class="actions"><button class="ghost" id="later">← ${q.required ? 'Zur Startseite' : 'Später ausfüllen'}</button></div></section>`);
        on('begin', () => { this.i = 0; this.page(); }); on('later', refresh);
        return;
      }
      const item = q.questions[i];
      const sel = this.answers[item.id];
      const last = i === total - 1;
      render(`<section class="card"><div class="eyebrow">${esc(q.title)}</div>
        <div class="qmeta"><span class="small muted">Frage ${i + 1} von ${total}${item.required ? '' : ' · freiwillig'}</span>
          <button class="ghost" id="later">${q.partialSave ? 'Pause – später weitermachen' : 'Abbrechen'}</button></div>
        <div class="qprogress" aria-hidden="true"><div style="width:${Math.round((i / total) * 100)}%"></div></div>
        <h1 id="qtext">${nl2br(item.text)}</h1>
        <div class="options ${item.type === 'scale5' ? 'scale' : ''}" role="radiogroup" aria-labelledby="qtext">
          ${item.options.map((o, k) => `<button class="option" role="radio" aria-checked="${sel === k}" data-k="${k}"><span class="letter" aria-hidden="true">${k + 1}</span><span>${esc(o)}</span></button>`).join('')}
        </div>
        <div id="qmsg"></div>
        <div class="actions qnav">${i > 0 || q.instructions ? '<button class="secondary" id="bwd">← Zurück</button>' : ''}
          <button class="big" id="fwd" ${item.required && sel == null ? 'disabled' : ''}>${last ? 'Absenden' : sel == null && !item.required ? 'Überspringen' : 'Weiter'}</button></div></section>`);
      const opts = [...main.querySelectorAll('.option')];
      const pick = (k) => {
        this.answers[item.id] = k;
        opts.forEach((b, j) => { b.setAttribute('aria-checked', String(j === k)); b.tabIndex = j === k ? 0 : -1; });
        $('#fwd').disabled = false; $('#fwd').textContent = last ? 'Absenden' : 'Weiter';
        if (q.partialSave) api('POST', `/questionnaires/${q.administrationId}/answer`, { questionId: item.id, optionIndex: k }, { retry: true }).catch(() => {});
      };
      opts.forEach((b, k) => {
        b.tabIndex = (sel == null ? k === 0 : sel === k) ? 0 : -1;
        on(b, () => pick(k));
        b.addEventListener('keydown', (e) => {
          const d = ['ArrowDown', 'ArrowRight'].includes(e.key) ? 1 : ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : 0;
          if (d) { e.preventDefault(); const j = (k + d + opts.length) % opts.length; opts[j].focus(); pick(j); }
        });
      });
      on('bwd', () => { this.i = i - 1; this.page(); });
      on('later', async () => {
        if (!q.partialSave && Object.keys(this.answers).length) {
          const ok = await confirmDialog('Fragebogen abbrechen?', 'Deine Antworten in diesem Fragebogen werden nicht gespeichert. Du kannst ihn später neu beginnen.', 'Ja, abbrechen', 'Weiter ausfüllen');
          if (!ok) return;
        }
        refresh();
      });
      on('fwd', async () => {
        if (!last) { this.i = i + 1; return this.page(); }
        const missing = q.questions.findIndex((x) => x.required && this.answers[x.id] == null);
        if (missing >= 0) { this.i = missing; this.page(); return $('#qmsg').innerHTML = '<div class="notice warn" role="alert">Bitte beantworte diese Frage.</div>'; }
        const btn = $('#fwd'); btn.disabled = true; btn.textContent = 'Wird gesendet …';
        try {
          await api('POST', `/questionnaires/${q.administrationId}/submit`, { answers: this.answers }, { retry: true });
          render(`<section class="card center"><h1>Danke! ✓</h1><p>Dein Fragebogen wurde gespeichert.</p><div class="actions" style="justify-content:center"><button class="big" id="home">Weiter</button></div></section>`);
          on('home', refresh);
        } catch (e) { btn.disabled = false; btn.textContent = 'Absenden'; $('#qmsg').innerHTML = errorBox(e); }
      });
    },
  };

  // ---------- Ranking ----------
  async function ranking() {
    loading();
    let r;
    try { r = await api('GET', '/ranking', null, { retry: true }); } catch (e) { return errorPage(e, ranking, { label: 'Zur Startseite', fn: refresh }); }
    if (!r.published) { render('<section class="card"><h1>Klassen-Rangliste</h1><p>Die Rangliste ist noch nicht veröffentlicht.</p><div class="actions"><button id="home">Zur Startseite</button></div></section>'); return on('home', refresh); }
    const per = r.method === 'per_participant';
    render(`<section class="card"><h1>🏆 Klassen-Rangliste</h1>
      <p class="muted small">${per ? 'Punkte pro teilnehmender Person in der Klasse' : 'Punkte der ganzen Klasse'}${r.periodStart || r.periodEnd ? ` · Zeitraum ${r.periodStart ? fmtDate(r.periodStart, { day: 'numeric', month: 'numeric' }) : '…'} – ${r.periodEnd ? fmtDate(r.periodEnd, { day: 'numeric', month: 'numeric', year: 'numeric' }) : 'heute'}` : ''}</p>
      <div style="overflow-x:auto"><table class="rank"><thead><tr><th class="num">Platz</th><th>Klasse</th><th class="num">Punkte</th>${per ? '<th class="num">Wertung</th>' : ''}</tr></thead>
      <tbody>${r.rows.map((x) => `<tr class="${x.own ? 'own' : ''}"><td class="num">${x.rank ?? '–'}${x.tie ? ' (gleichauf)' : ''}</td>
        <td>${esc(x.className)} <span class="muted small">${esc(x.school)}</span>${x.own ? ' <span class="badge">deine Klasse</span>' : ''}</td>
        <td class="num">${x.points}</td>${per ? `<td class="num">${x.score == null ? '–' : x.score.toLocaleString('de-DE', { maximumFractionDigits: 2 })}</td>` : ''}</tr>`).join('')}</tbody></table></div>
      <p class="small muted" style="margin-top:12px">Einzelne Punkte werden nie angezeigt – nur die Summe der Klasse.</p>
      <div class="actions"><button id="home">Zur Startseite</button></div></section>`);
    on('home', refresh);
  }

  refresh();
})();
