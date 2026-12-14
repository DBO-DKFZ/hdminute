'use strict';
/* Operator area – class ranking, research data export, change log. */
(function (H) {
  const { $, $$, esc, fmtDT, fmtD, api, toast, modal, confirmBox, formData, pages, fail } = H;

  function rankTable(rk, { showDenominator } = {}) {
    const per = rk.method === 'per_participant';
    return `<p class="small muted">Method: <strong>${esc(rk.methodLabel)}</strong> · Reporting period: <strong>${rk.periodStart ? esc(fmtD(rk.periodStart)) : 'start'} – ${rk.periodEnd ? esc(fmtD(rk.periodEnd)) : 'today'}</strong></p>
      <div class="table-wrap"><table class="t"><thead><tr><th class="num">Rank</th><th>School</th><th>Class</th><th class="num">Raw points</th>${per || showDenominator ? '<th class="num">Eligible participants (denominator)</th>' : ''}<th class="num">Ranking score</th><th>Tie</th></tr></thead><tbody>
      ${rk.rows.map((r) => `<tr><td class="num"><strong>${r.rank ?? '–'}</strong>${r.rank === 1 ? ' 🏆' : ''}</td><td>${esc(r.school)}</td><td>${esc(r.className)}</td><td class="num">${r.points}</td>
        ${per || showDenominator ? `<td class="num">${r.denominator ?? '<span class="err">missing</span>'}</td>` : ''}<td class="num">${r.score ?? '–'}</td><td>${r.tie ? '<span class="pill warn">tie</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No competing (intervention) classes.</td></tr>'}
      </tbody></table></div>`;
  }

  // ---------- Ranking ----------
  pages.ranking = async (view) => {
    const qp = new URLSearchParams(location.hash.split('?')[1] || '');
    const school = qp.get('school') || '';
    const d = await api('GET', '/ranking' + (school ? `?school=${school}` : ''));
    const schoolSel = `<select id="rk-school" style="width:auto"><option value="">All schools</option>${d.schools.map((s) => `<option value="${s.id}" ${String(s.id) === school ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>`;
    const changed = d.canEdit && JSON.stringify(d.draft) !== JSON.stringify(d.published);
    view.innerHTML = `<div class="page-head"><div><h1>Class ranking</h1><p class="muted">One point per correct video quiz answer, credited once to the participant’s class. Only intervention classes compete; individual scores are never shown publicly. The first-ranked class receives the end-of-pilot prize.</p></div>
      <label class="check">Filter ${schoolSel}</label></div>
      <div class="card"><div class="toolbar"><h2 style="margin:0">Published ranking</h2>${d.published ? '<span class="pill ok">visible to students</span>' : '<span class="pill">not published</span>'}
        <span class="spacer"></span>${d.canEdit && d.published ? '<button class="sm danger" id="rk-unpub">Unpublish</button>' : ''}</div>
        <div style="margin-top:10px">${d.current ? rankTable(d.current) : '<p class="muted">No ranking has been published yet. Students do not see a ranking.</p>'}</div></div>
      ${d.canEdit ? `<div class="card"><h2>Ranking configuration (draft)</h2>
        ${changed ? '<div class="notice warn">The draft differs from the published configuration. Check the preview below, then publish.</div>' : ''}
        <form id="rk-form" class="form">
          <fieldset style="border:1px solid var(--line);border-radius:8px;padding:10px 14px"><legend><strong>Ranking method</strong> (the same method applies to all classes)</legend>
            ${Object.entries(d.methods).map(([k, l]) => `<label class="check"><input type="radio" name="method" value="${k}" ${d.draft.method === k ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</fieldset>
          <div class="row"><label>Reporting period from<input type="date" name="periodStart" value="${esc(d.draft.periodStart || '')}"></label>
            <label>to (inclusive)<input type="date" name="periodEnd" value="${esc(d.draft.periodEnd || '')}"></label></div>
          <div id="denoms" ${d.draft.method === 'per_participant' ? '' : 'hidden'}><h3>Eligible participants per class</h3>
            <p class="help">Recorded fixed denominators – they do not change when more codes are entered. Registered codes are shown for reference.</p>
            <div class="table-wrap"><table class="t"><thead><tr><th>School</th><th>Class</th><th style="width:200px">Eligible participants</th></tr></thead><tbody>
            ${d.classes.map((c) => `<tr><td>${esc(c.school)}</td><td>${esc(c.className)}</td><td><input type="number" min="1" name="den_${c.classId}" value="${d.draft.denominators[c.classId] ?? ''}"></td></tr>`).join('')}
            </tbody></table></div></div>
          <div class="toolbar"><button class="primary">Save draft & preview</button>${changed ? '<button type="button" id="rk-pub" class="primary">Publish this configuration…</button>' : ''}</div></form>
        <h3>Preview with draft configuration</h3>${rankTable(d.preview, { showDenominator: d.draft.method === 'per_participant' })}</div>` : ''}
      <div class="card"><h2>Configuration log</h2><div class="table-wrap"><table class="t"><thead><tr><th>When</th><th>Action</th><th>By (role)</th><th>Method</th><th>Period</th><th>Denominators</th></tr></thead><tbody>
        ${d.log.map((l) => `<tr><td>${esc(fmtDT(l.at))}</td><td>${esc(l.action)}</td><td>${esc(l.username)} (${esc(l.role)})</td><td>${esc(l.config.method || '')}</td>
          <td>${esc(l.config.periodStart || '…')} – ${esc(l.config.periodEnd || '…')}</td><td class="small">${esc(Object.entries(l.config.denominators || {}).map(([k, v]) => `#${k}: ${v}`).join(', '))}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No changes yet.</td></tr>'}
      </tbody></table></div></div>`;
    $('#rk-school').onchange = (e) => { location.hash = '#/ranking' + (e.target.value ? '?school=' + e.target.value : ''); };
    if (!d.canEdit) return;
    const form = $('#rk-form');
    $$('[name=method]', form).forEach((r) => r.onchange = () => { $('#denoms').hidden = $('[name=method]:checked', form).value !== 'per_participant'; });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = formData(form);
      const denominators = {};
      Object.entries(f).forEach(([k, v]) => { if (k.startsWith('den_') && v) denominators[k.slice(4)] = +v; });
      try { await api('PUT', '/ranking/draft', { method: $('[name=method]:checked', form).value, periodStart: f.periodStart, periodEnd: f.periodEnd, denominators }); toast('Draft saved – preview updated.'); H.reload(); } catch (err) { fail(err); }
    };
    const pub = $('#rk-pub');
    if (pub) pub.onclick = () => modal({ title: 'Publish ranking configuration', body: `<p>Students will see the ranking calculated with this configuration. The change is logged.</p>
      <table class="t"><thead><tr><th></th><th>Published</th><th>Draft</th></tr></thead><tbody>
      <tr><td>Method</td><td>${esc(d.published ? d.methods[d.published.method] : '–')}</td><td><strong>${esc(d.methods[d.draft.method])}</strong></td></tr>
      <tr><td>Period</td><td>${esc(d.published ? `${d.published.periodStart || '…'} – ${d.published.periodEnd || '…'}` : '–')}</td><td><strong>${esc(`${d.draft.periodStart || '…'} – ${d.draft.periodEnd || '…'}`)}</strong></td></tr>
      <tr><td>Denominators</td><td>${d.published ? Object.keys(d.published.denominators || {}).length + ' classes' : '–'}</td><td><strong>${Object.keys(d.draft.denominators).length} classes</strong></td></tr></tbody></table>`,
    actions: [{ label: 'Cancel' }, { label: 'Publish', cls: 'primary', onClick: async () => { await api('POST', '/ranking/publish'); toast('Ranking published.'); H.reload(); } }] });
    const un = $('#rk-unpub');
    if (un) un.onclick = async () => { if (await confirmBox('Unpublish ranking?', 'Students will no longer see the ranking. Points are not affected.', 'Unpublish', true)) { await api('POST', '/ranking/unpublish').catch(fail); H.reload(); } };
  };

  // ---------- Export ----------
  const FILE_INFO = {
    'participants.csv': 'One row per participant: stable ID, code, school, class, study group, status, totals.',
    'participant_history.csv': 'Registrations and every staff correction of code / school / class / status, with reason and role.',
    'activities.csv': 'One row per video activity: pool, video + version, playback timestamps, playback time, complete playbacks, interruptions, quiz answer, correctness, class point, rating, status.',
    'playback_events.csv': 'Every recorded playback event (start, full playback, pause, interruption, quiz transition …).',
    'playlists.csv': 'Each participant’s individual random order per monthly pool, incl. skipped items.',
    'questionnaire_responses.csv': 'Long format: one row per question per response set, with response code, score value and missing flag.',
    'questionnaire_scores.csv': 'One row per response set: completion status, overall score, scoring rule, missing counts.',
    'questionnaire_config.csv': 'All published questionnaire versions with questions, options, codes, values and scoring rules.',
    'videos.csv': 'All published video versions with quiz question, options and answer key.',
    'video_statistics.csv': 'One row per video: times shown (viewing sessions), average repeat plays per session, thumbs up / neutral / thumbs down counts, % of submitted quiz answers that were correct.',
    'ranking.csv':'Class ranking: raw points, method, denominator, score, rank, ties, reporting period.',
    'data_dictionary.csv': 'Field descriptions, codes, scoring rules, time zone.',
  };
  pages.export = async (view) => {
    const o = await api('GET', '/export/options');
    view.innerHTML = `<div class="page-head"><div><h1>Data export</h1><p class="muted">CSV files (UTF-8) that can be joined via stable identifiers. Preview participants are always excluded. Every export is logged.</p></div></div>
      <form id="xf" class="card form"><h2>Filters</h2><div class="row">
        <label>School<select name="school"><option value="">All</option>${o.schools.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label>
        <label>Class<select name="class"><option value="">All</option>${o.classes.map((c) => `<option value="${c.id}" data-school="${c.school_id}">${esc(o.schools.find((s) => s.id === c.school_id)?.name || '')} – ${esc(c.name)}</option>`).join('')}</select></label>
        <label>Study group<select name="group"><option value="">All</option>${o.groups.map((g) => `<option value="${g.id}">${esc(g.name)} (${g.kind})</option>`).join('')}</select></label>
        <label>Questionnaire administration<select name="administration"><option value="">All</option>${o.administrations.map((a) => `<option value="${a.id}">#${a.id} ${esc(a.label)}</option>`).join('')}</select></label>
        <label>From (local date)<input type="date" name="from"></label><label>To (inclusive)<input type="date" name="to"></label></div>
        <p class="help">Date range applies to activity dates, playback events and questionnaire submission (or start) dates. The administration filter applies to questionnaire files.</p></form>
      <div class="card"><div class="toolbar"><h2 style="margin:0">Files</h2><span class="spacer"></span><a class="btn primary" id="zip" href="#">Download all (ZIP)</a></div>
        <div class="table-wrap" style="margin-top:10px"><table class="t"><tbody>
        ${o.files.map((f) => `<tr><td class="mono"><strong>${esc(f)}</strong></td><td>${esc(FILE_INFO[f] || '')}</td><td class="num"><a class="btn sm" data-file="${esc(f)}" href="#">Download</a></td></tr>`).join('')}
        </tbody></table></div></div>`;
    const form = $('#xf');
    const qs = () => new URLSearchParams(Object.entries(formData(form)).filter(([, v]) => v)).toString();
    const update = () => {
      $$('[data-file]').forEach((a) => { a.href = `/api/a/export/${a.dataset.file}?${qs()}`; });
      $('#zip').href = `/api/a/export/all.zip?${qs()}`;
    };
    form.addEventListener('change', (e) => {
      if (e.target.name === 'school') $$('[name=class] option[data-school]', form).forEach((op) => { op.hidden = !!e.target.value && op.dataset.school !== e.target.value; });
      update();
    });
    update();
  };

  // ---------- Change log ----------
  pages.audit = async (view) => {
    const qp = new URLSearchParams(location.hash.split('?')[1] || '');
    const entity = qp.get('entity') || '';
    const rows = await api('GET', `/audit?limit=500${entity ? '&entity=' + encodeURIComponent(entity) : ''}`);
    const ENT = ['', 'video', 'questionnaire', 'administration', 'month', 'participant', 'school', 'class', 'study_group', 'ranking', 'settings', 'pause', 'support_report', 'export', 'staff'];
    view.innerHTML = `<div class="page-head"><div><h1>Change log</h1><p class="muted">All changes to content, scoring, assignments and settings, with timestamp, user and role.</p></div>
      <label class="check">Area <select id="ent" style="width:auto">${ENT.map((e) => `<option value="${e}" ${e === entity ? 'selected' : ''}>${e || 'All'}</option>`).join('')}</select></label></div>
      <div class="table-wrap"><table class="t small"><thead><tr><th>When</th><th>User (role)</th><th>Action</th><th>Object</th><th>Details</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td style="white-space:nowrap">${esc(fmtDT(r.at))}</td><td>${esc(r.username || '–')} ${r.role ? `(${esc(r.role)})` : ''}</td><td>${esc(r.action)}</td><td>${esc(r.entity || '')} ${esc(r.entity_id || '')}</td>
        <td>${r.details ? `<details><summary>show</summary><pre style="white-space:pre-wrap;max-width:560px;font-size:12px">${esc(JSON.stringify(JSON.parse(r.details), null, 2))}</pre></details>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No entries.</td></tr>'}
      </tbody></table></div>`;
    $('#ent').onchange = (e) => { location.hash = '#/audit' + (e.target.value ? '?entity=' + e.target.value : ''); };
  };
})(window.HDM);
