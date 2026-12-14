'use strict';
/* Operator area – questionnaire builder, scoring, administrations, versions. */
(function (H) {
  const { $, $$, esc, fmtDT, fmtD, api, toast, modal, confirmBox, formData, pages, fail, errMsg } = H;
  const rid = () => 'q' + Math.random().toString(36).slice(2, 8);
  const SCALE5 = ['Stimme gar nicht zu', 'Stimme eher nicht zu', 'Teils/teils', 'Stimme eher zu', 'Stimme voll zu'];

  function qPills(q) {
    const p = [];
    if (q.archived) p.push('<span class="pill">archived</span>');
    else p.push(q.active ? '<span class="pill ok">active</span>' : '<span class="pill">inactive</span>');
    p.push(q.publishedVersion ? `<span class="pill brand">published v${q.publishedVersion}</span>` : '<span class="pill warn">never published</span>');
    if (q.publishedVersion && q.unpublishedChanges) p.push('<span class="pill warn">unpublished changes</span>');
    return p.join(' ');
  }
  function targetText(t, lookups) {
    if (!t || t.mode !== 'selected') return 'All participants';
    const parts = [];
    if (t.groups?.length) parts.push('Groups: ' + t.groups.map((id) => lookups.groups.find((g) => g.id === id)?.name || id).join(', '));
    if (t.schools?.length) parts.push('Schools: ' + t.schools.map((id) => lookups.schools.find((s) => s.id === id)?.name || id).join(', '));
    if (t.classes?.length) parts.push('Classes: ' + t.classes.map((id) => { const c = lookups.classes.find((x) => x.id === id); return c ? `${c.school} ${c.name}` : id; }).join(', '));
    return parts.join(' · ') || 'Nobody (no target selected)';
  }
  async function lookups() {
    const [schools, groups] = await Promise.all([api('GET', '/schools'), api('GET', '/groups')]);
    return { schools, groups, classes: schools.flatMap((s) => s.classes.map((c) => ({ ...c, school: s.name }))) };
  }
  const windowText = (a) => (a.available_from || a.available_until ? `${a.available_from ? fmtD(a.available_from) : 'open'} – ${a.available_until ? fmtD(a.available_until) : 'open'}` : 'always');

  // ---------- List ----------
  pages.questionnaires = async (view) => {
    const [d, lk] = await Promise.all([api('GET', '/questionnaires'), lookups()]);
    const qs = d.questionnaires;
    const title = (id) => qs.find((q) => q.id === id)?.title || `#${id}`;
    view.innerHTML = `<div class="page-head"><div><h1>Questionnaires</h1><p class="muted">Create any number of questionnaires. Each one is edited as a draft, previewed and then published as a new version. An <em>administration</em> makes a published questionnaire available to participants (e.g. “pre” and “post”), with its own window, target group and order.</p></div>
      <button class="primary" id="add-q">+ Questionnaire</button></div>
      <div class="table-wrap" style="margin-bottom:20px"><table class="t"><thead><tr><th>Questionnaire</th><th>Status</th><th class="num">Questions</th><th>Score</th><th class="num">Response sets</th><th></th></tr></thead><tbody>
      ${qs.map((q) => `<tr class="${q.archived ? 'dim' : ''}"><td><strong>${esc(q.title)}</strong><div class="small muted">#${q.id} · updated ${esc(fmtDT(q.updatedAt))}</div></td><td>${qPills(q)}</td>
        <td class="num">${q.questionCount}</td><td>${esc(d.methods[q.scoring] || q.scoring)}</td><td class="num">${q.responseSets}</td><td class="num"><a class="btn" href="#/questionnaire/${q.id}">Open</a></td></tr>`).join('') || '<tr><td colspan="6" class="muted">No questionnaires yet.</td></tr>'}
      </tbody></table></div>
      <h2>All administrations</h2><p class="muted small">Shown to participants in this order when several are open. Required ones must be completed before the daily video.</p>
      <div class="table-wrap"><table class="t"><thead><tr><th class="num">Order</th><th>Administration</th><th>Questionnaire</th><th>Window</th><th>Target</th><th>Type</th><th>Status</th><th class="num">Completed</th><th class="num">Interrupted</th></tr></thead><tbody>
      ${d.administrations.map((a) => `<tr class="${a.archived ? 'dim' : ''}"><td class="num">${a.sort}</td><td>${esc(a.label)} <span class="muted small">#${a.id}</span></td><td><a href="#/questionnaire/${a.questionnaire_id}?tab=admin">${esc(title(a.questionnaire_id))}</a></td>
        <td>${esc(windowText(a))}</td><td class="small">${esc(targetText(a.target, lk))}</td><td>${a.required ? '<span class="pill warn">required</span>' : '<span class="pill">optional</span>'}</td>
        <td>${a.archived ? '<span class="pill">archived</span>' : a.active ? '<span class="pill ok">active</span>' : '<span class="pill">inactive</span>'}</td><td class="num">${a.completed}</td><td class="num">${a.interrupted}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">None yet. Open a questionnaire to add an administration.</td></tr>'}
      </tbody></table></div>`;
    $('#add-q').onclick = () => modal({ title: 'New questionnaire', body: '<label>Title (shown to students)<input name="title" maxlength="300"></label>',
      actions: [{ label: 'Cancel' }, { label: 'Create', cls: 'primary', onClick: async (c, root) => { const r = await api('POST', '/questionnaires', formData(root)); location.hash = `#/questionnaire/${r.id}`; } }] });
  };

  // ---------- Builder ----------
  pages.questionnaire = async (view, id) => {
    const [d, lk] = await Promise.all([api('GET', `/questionnaires/${id}`), lookups()]);
    const qp = new URLSearchParams(location.hash.split('?')[1] || '');
    let tab = qp.get('tab') || 'content';
    const cfg = d.draft;
    cfg.scoring = cfg.scoring || { method: 'none', questionIds: [], missing: 'ignore', minAnswered: 1, prorate: false };
    let errors = d.errors; let warnings = d.warnings || []; let saveTimer = null; let saving = Promise.resolve();

    view.innerHTML = `<div class="page-head"><div><a href="#/questionnaires">← Questionnaires</a><h1 id="qt">${esc(cfg.title || '(untitled)')}</h1><div>${qPills(d)} <span id="save-state" class="small muted"></span></div></div>
      <div class="toolbar"><button id="q-preview">Preview & check scoring</button><button class="primary" id="q-publish">Publish…</button>
        ${d.publishedVersion && !d.archived ? `<button id="q-active">${d.active ? 'Deactivate' : 'Activate'}</button>` : ''}
        <button id="q-more">More…</button></div></div>
      <div id="q-errors"></div>
      <div class="tabs">${[['content', 'Questions'], ['scoring', 'Overall score'], ['admin', `Administrations (${d.administrations.length})`], ['versions', `Versions (${d.versions.length})`]]
    .map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div id="q-tab"></div>`;

    const showErrors = () => {
      $('#q-errors').innerHTML = (errors.length ? `<div class="notice bad"><strong>To fix before publishing:</strong><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '')
        + (warnings.length ? `<div class="notice warn"><strong>Please check:</strong><ul>${warnings.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '');
    };
    showErrors();
    const save = () => {
      $('#save-state').textContent = 'Unsaved changes …';
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saving = api('PUT', `/questionnaires/${id}/draft`, { config: cfg })
          .then((r) => { errors = r.errors; warnings = r.warnings; showErrors(); $('#save-state').textContent = 'Draft saved ✓'; $('#qt').textContent = cfg.title || '(untitled)'; })
          .catch((e) => { $('#save-state').textContent = 'Saving failed'; fail(e); });
      }, 700);
    };
    const flush = async () => { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; await api('PUT', `/questionnaires/${id}/draft`, { config: cfg }).then((r) => { errors = r.errors; warnings = r.warnings; showErrors(); }); } await saving; };
    // Never lose a pending autosave when the operator navigates away or closes the tab.
    window.addEventListener('hashchange', () => { if (saveTimer) flush().catch(fail); }, { once: true });
    window.onbeforeunload = () => (saveTimer ? 'Unsaved changes' : undefined);

    $$('[data-tab]').forEach((b) => b.onclick = async () => { await flush(); tab = b.dataset.tab; $$('[data-tab]').forEach((x) => x.classList.toggle('on', x === b)); renderTab(); });
    function renderTab() { ({ content: contentTab, scoring: scoringTab, admin: adminTab, versions: versionsTab })[tab](); }

    // ----- Questions tab -----
    function contentTab() {
      const box = $('#q-tab');
      box.innerHTML = `<div class="card form"><div class="row"><label>Title (shown to students)<input data-k="title" value="${esc(cfg.title)}" maxlength="300"></label>
        <label>Language<input data-k="language" value="${esc(cfg.language || 'de')}" maxlength="10"></label></div>
        <label>Instructions (shown before the first question)<textarea data-k="instructions">${esc(cfg.instructions || '')}</textarea></label>
        <label class="check"><input type="checkbox" data-k="partialSave" ${cfg.partialSave !== false ? 'checked' : ''}> Save partial answers (students can interrupt and continue later; interrupted response sets keep their answers)</label></div>
        <div id="qlist"></div>
        <div class="toolbar"><button id="add-s5">+ 5-option question (rating scale)</button><button id="add-single">+ Single-choice question (any number of options)</button></div>`;
      $$('[data-k]', box).forEach((el) => el.addEventListener('input', () => { cfg[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.value; save(); }));
      $('#add-s5').onclick = () => { cfg.questions.push({ id: rid(), code: `Q${cfg.questions.length + 1}`, text: '', type: 'scale5', required: true, options: SCALE5.map((l, i) => ({ label: l, code: String(i + 1), value: i + 1 })) }); save(); renderQuestions(true); };
      $('#add-single').onclick = () => { cfg.questions.push({ id: rid(), code: `Q${cfg.questions.length + 1}`, text: '', type: 'single', required: true, options: [{ label: 'Ja', code: '1', value: 1 }, { label: 'Nein', code: '0', value: 0 }] }); save(); renderQuestions(true); };
      renderQuestions();
    }
    function renderQuestions(focusLast = false) {
      const list = $('#qlist');
      list.innerHTML = cfg.questions.map((q, qi) => `<div class="qcard" data-qi="${qi}">
        <header><span class="num">${qi + 1}.</span>
          <label class="check">Variable code <input data-f="code" value="${esc(q.code)}" class="mono" style="width:120px" maxlength="60"></label>
          <label class="check">Type <select data-f="type" style="width:auto"><option value="scale5" ${q.type === 'scale5' ? 'selected' : ''}>5 options (scale)</option><option value="single" ${q.type === 'single' ? 'selected' : ''}>Single choice (n options)</option></select></label>
          <label class="check"><input type="checkbox" data-f="required" ${q.required ? 'checked' : ''}> required</label>
          ${cfg.scoring.questionIds.includes(q.id) ? '<span class="pill brand">in score</span>' : ''}
          <span class="spacer"></span>
          <button class="sm" data-move="-1" ${qi === 0 ? 'disabled' : ''} aria-label="Move up">↑</button><button class="sm" data-move="1" ${qi === cfg.questions.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
          <button class="sm danger" data-del aria-label="Remove question">Remove</button></header>
        <label>Question text<textarea data-f="text" rows="2" maxlength="2000">${esc(q.text)}</textarea></label>
        <table class="opt-table" style="width:100%;margin-top:8px"><thead><tr><th class="small muted" style="text-align:left">Answer option (label)</th><th class="small muted" style="text-align:left;width:130px">Response code</th><th class="small muted" style="text-align:left;width:110px">Score value</th><th style="width:120px"></th></tr></thead><tbody>
        ${q.options.map((o, oi) => `<tr data-oi="${oi}"><td><input data-o="label" value="${esc(o.label)}" maxlength="500" aria-label="Option ${oi + 1} label"></td>
          <td><input data-o="code" value="${esc(o.code)}" class="mono" maxlength="60" aria-label="Option ${oi + 1} response code"></td>
          <td><input data-o="value" value="${o.value ?? ''}" inputmode="decimal" aria-label="Option ${oi + 1} score value" placeholder="none"></td>
          <td><button class="sm" data-omove="-1" ${oi === 0 ? 'disabled' : ''} aria-label="Move option up">↑</button><button class="sm" data-omove="1" ${oi === q.options.length - 1 ? 'disabled' : ''} aria-label="Move option down">↓</button>
          ${q.type === 'scale5' ? '' : `<button class="sm danger" data-odel aria-label="Remove option">✕</button>`}</td></tr>`).join('')}
        </tbody></table>
        ${q.type === 'single' ? '<button class="sm" data-oadd>+ Option</button>' : ''}
        ${q.type === 'scale5' && q.options.length !== 5 ? `<p class="err small">This type needs exactly 5 options (has ${q.options.length}). <button class="sm" data-fix5>Use default 5-point scale</button></p>` : ''}
        <div class="toolbar" style="margin-top:6px"><button class="sm" data-reverse>Reverse score values</button><span class="help">Response codes and score values are independent: changing one never changes the other.</span></div>
      </div>`).join('') || '<p class="muted">No questions yet.</p>';

      $$('.qcard', list).forEach((card) => {
        const qi = +card.dataset.qi; const q = cfg.questions[qi];
        $$('[data-f]', card).forEach((el) => el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', () => {
          const f = el.dataset.f;
          q[f] = el.type === 'checkbox' ? el.checked : el.value;
          if (f === 'type') {
            if (q.type === 'scale5' && q.options.length !== 5) q.options = SCALE5.map((l, i) => ({ label: l, code: String(i + 1), value: i + 1 }));
            renderQuestions();
          }
          save();
        }));
        $$('[data-o]', card).forEach((el) => el.addEventListener('input', () => {
          const o = q.options[+el.closest('tr').dataset.oi];
          if (el.dataset.o === 'value') { const t = el.value.trim().replace(',', '.'); o.value = t === '' ? null : Number(t); el.setAttribute('aria-invalid', String(t !== '' && !Number.isFinite(Number(t)))); }
          else o[el.dataset.o] = el.value;
          save();
        }));
        $$('[data-omove]', card).forEach((b) => b.onclick = () => { const oi = +b.closest('tr').dataset.oi; const j = oi + +b.dataset.omove; [q.options[oi], q.options[j]] = [q.options[j], q.options[oi]]; save(); renderQuestions(); });
        $$('[data-odel]', card).forEach((b) => b.onclick = () => { q.options.splice(+b.closest('tr').dataset.oi, 1); save(); renderQuestions(); });
        const add = $('[data-oadd]', card); if (add) add.onclick = () => { q.options.push({ label: '', code: String(q.options.length + 1), value: q.options.length + 1 }); save(); renderQuestions(); };
        const fix = $('[data-fix5]', card); if (fix) fix.onclick = () => { q.options = SCALE5.map((l, i) => ({ label: l, code: String(i + 1), value: i + 1 })); save(); renderQuestions(); };
        $('[data-reverse]', card).onclick = () => { const vals = q.options.map((o) => o.value).reverse(); q.options.forEach((o, i) => { o.value = vals[i]; }); save(); renderQuestions(); toast('Score values reversed (response codes unchanged).'); };
        $$('[data-move]', card).forEach((b) => b.onclick = () => { const j = qi + +b.dataset.move; [cfg.questions[qi], cfg.questions[j]] = [cfg.questions[j], cfg.questions[qi]]; save(); renderQuestions(); });
        $('[data-del]', card).onclick = async () => {
          if (!(await confirmBox('Remove question?', `Remove question ${qi + 1} from the draft? Published versions and stored responses are not affected.`, 'Remove', true))) return;
          cfg.questions.splice(qi, 1); cfg.scoring.questionIds = cfg.scoring.questionIds.filter((x) => x !== q.id); save(); renderQuestions();
        };
      });
      if (focusLast) { const ta = $$('.qcard textarea', list).pop(); if (ta) ta.focus(); }
    }

    // ----- Scoring tab -----
    function scoringTab() {
      const s = cfg.scoring;
      const box = $('#q-tab');
      box.innerHTML = `<div class="card form"><h2>Overall questionnaire score</h2>
        <p class="help">Stored with every submitted response set and exported together with the configuration version. It is completely separate from the class points for video quizzes.</p>
        <div class="row"><label>Calculation rule<select data-s="method">${Object.entries(d.methods).map(([k, l]) => `<option value="${k}" ${s.method === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
          <label>Missing answers<select data-s="missing">${Object.entries(d.missing).map(([k, l]) => `<option value="${k}" ${s.missing === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
          <label>N (for “fewer than N answered”)<input type="number" min="0" data-s="minAnswered" value="${s.minAnswered ?? 1}"></label></div>
        <label class="check"><input type="checkbox" data-s="prorate" ${s.prorate ? 'checked' : ''}> Prorate sum: when items are missing, rescale the sum to all scored items (mean × number of items)</label>
        <h3>Questions that contribute</h3>
        <div class="table-wrap"><table class="t"><thead><tr><th>Include</th><th>Code</th><th>Question</th><th>Option → score value</th></tr></thead><tbody>
        ${cfg.questions.map((q) => `<tr><td><input type="checkbox" data-inc="${esc(q.id)}" ${s.questionIds.includes(q.id) ? 'checked' : ''} aria-label="Include ${esc(q.code)}"></td><td class="mono">${esc(q.code)}</td><td>${esc(q.text)}</td>
          <td class="small">${q.options.map((o) => `${esc(o.label)} → <strong>${o.value ?? '<span class="err">none</span>'}</strong>`).join('<br>')}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Add questions first.</td></tr>'}
        </tbody></table></div>
        <div class="toolbar"><button class="sm" id="inc-all">Include all</button><button class="sm" id="inc-none">Include none</button><span class="help">Score values are edited per option under Questions.</span></div></div>`;
      $$('[data-s]', box).forEach((el) => el.addEventListener('change', () => {
        s[el.dataset.s] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) || 0 : el.value; save();
      }));
      $$('[data-inc]', box).forEach((cb) => cb.onchange = () => {
        s.questionIds = cfg.questions.filter((q) => (q.id === cb.dataset.inc ? cb.checked : s.questionIds.includes(q.id))).map((q) => q.id); save();
      });
      $('#inc-all').onclick = () => { s.questionIds = cfg.questions.map((q) => q.id); save(); scoringTab(); };
      $('#inc-none').onclick = () => { s.questionIds = []; save(); scoringTab(); };
    }

    // ----- Administrations tab -----
    function adminTab() {
      const box = $('#q-tab');
      box.innerHTML = `<p class="muted">Each administration is a separate data collection (own ID, label, window, completion status). Reusing the questionnaire for “pre” and “post” means two administrations. Reactivating an administration never creates duplicate submissions or erases answers.</p>
        <div class="toolbar" style="margin-bottom:10px"><button class="primary" id="add-admin" ${d.publishedVersion ? '' : 'disabled'}>+ Administration</button>${d.publishedVersion ? '' : '<span class="help">Publish the questionnaire first.</span>'}</div>
        ${!d.active && d.publishedVersion ? '<div class="notice warn">The questionnaire itself is inactive – none of its administrations is offered until you activate it.</div>' : ''}
        <div class="table-wrap"><table class="t"><thead><tr><th class="num">Order</th><th>Label</th><th>Window</th><th>Target</th><th>Type</th><th>Status</th><th class="num">Completed</th><th class="num">Interrupted</th><th></th></tr></thead><tbody>
        ${d.administrations.map((a) => `<tr class="${a.archived ? 'dim' : ''}"><td class="num">${a.sort}</td><td>${esc(a.label)} <span class="small muted">#${a.id}</span></td><td>${esc(windowText(a))}</td>
          <td class="small">${esc(targetText(a.target, lk))}</td><td>${a.required ? '<span class="pill warn">required before video</span>' : '<span class="pill">optional</span>'}</td>
          <td>${a.archived ? '<span class="pill">archived</span>' : a.active ? '<span class="pill ok">active</span>' : '<span class="pill">inactive</span>'}</td>
          <td class="num">${a.completed}</td><td class="num">${a.interrupted}</td><td class="num"><button class="sm" data-a="${a.id}">Edit</button></td></tr>`).join('') || '<tr><td colspan="9" class="muted">None yet.</td></tr>'}
        </tbody></table></div>`;
      const add = $('#add-admin'); if (add) add.onclick = () => adminDialog(null);
      $$('[data-a]', box).forEach((b) => b.onclick = () => adminDialog(d.administrations.find((a) => a.id === +b.dataset.a)));
    }
    function adminDialog(a) {
      const t = a?.target || { mode: 'all' };
      const has = (k, v) => (t[k] || []).includes(v);
      const m = modal({
        title: a ? `Administration #${a.id}` : 'New administration', wide: true,
        body: `<div class="form"><div class="row"><label>Label<input name="label" value="${esc(a?.label || '')}" placeholder="e.g. Pre-intervention"></label>
          <label>Available from<input type="date" name="availableFrom" value="${esc(a?.available_from || '')}"></label>
          <label>Available until (inclusive)<input type="date" name="availableUntil" value="${esc(a?.available_until || '')}"></label>
          <label>Order<input type="number" name="sort" value="${a?.sort ?? 0}"><span class="help">Lower numbers are shown first.</span></label></div>
          <label class="check"><input type="checkbox" name="required" ${a?.required ? 'checked' : ''}> Required before the daily video activity (otherwise optional and can be skipped)</label>
          <label class="check"><input type="checkbox" name="active" ${a?.active ? 'checked' : ''}> Active (offered to participants within the window)</label>
          <fieldset style="border:1px solid var(--line);border-radius:8px;padding:10px 14px"><legend><strong>Target</strong></legend>
            <label class="check"><input type="radio" name="tmode" value="all" ${t.mode !== 'selected' ? 'checked' : ''}> All participants</label>
            <label class="check"><input type="radio" name="tmode" value="selected" ${t.mode === 'selected' ? 'checked' : ''}> Only selected study groups, schools or classes (any match)</label>
            <div id="tsel" style="margin-top:8px">
              <div class="small"><strong>Study groups:</strong> ${lk.groups.map((g) => `<label class="check" style="display:inline-flex;margin-right:12px"><input type="checkbox" data-t="groups" value="${g.id}" ${has('groups', g.id) ? 'checked' : ''}> ${esc(g.name)}</label>`).join('')}</div>
              <div class="small"><strong>Schools:</strong> ${lk.schools.map((s) => `<label class="check" style="display:inline-flex;margin-right:12px"><input type="checkbox" data-t="schools" value="${s.id}" ${has('schools', s.id) ? 'checked' : ''}> ${esc(s.name)}</label>`).join('')}</div>
              <div class="small"><strong>Classes:</strong> ${lk.classes.map((c) => `<label class="check" style="display:inline-flex;margin-right:12px"><input type="checkbox" data-t="classes" value="${c.id}" ${has('classes', c.id) ? 'checked' : ''}> ${esc(c.school)} ${esc(c.name)}</label>`).join('')}</div>
            </div></fieldset></div>`,
        actions: [
          a && !(a.completed + a.interrupted) ? { label: 'Delete', cls: 'danger', start: true, onClick: async () => { if (!(await confirmBox('Delete administration?', 'It has no responses and will be removed.', 'Delete', true))) return false; await api('DELETE', `/administrations/${a.id}`); H.reload(); } } : null,
          a ? { label: a.archived ? 'Restore' : 'Archive', start: true, onClick: async () => { await api('PUT', `/administrations/${a.id}`, { archived: !a.archived }); toast(a.archived ? 'Restored (inactive).' : 'Archived – responses kept.'); H.reload(); } } : null,
          { label: 'Cancel' },
          { label: 'Save', cls: 'primary', onClick: async (c, root) => {
            const f = formData(root);
            const pick = (k) => $$(`[data-t="${k}"]`, root).filter((x) => x.checked).map((x) => +x.value);
            const body = { label: f.label, availableFrom: f.availableFrom, availableUntil: f.availableUntil, sort: f.sort, required: f.required, active: f.active,
              target: $('[name=tmode]:checked', root).value === 'selected' ? { mode: 'selected', groups: pick('groups'), schools: pick('schools'), classes: pick('classes') } : { mode: 'all' } };
            if (a) await api('PUT', `/administrations/${a.id}`, body); else await api('POST', '/administrations', { ...body, questionnaireId: +id });
            toast('Saved.'); H.reload();
          } },
        ].filter(Boolean),
      });
      const sync = () => { $('#tsel', m.root).style.opacity = $('[name=tmode]:checked', m.root).value === 'selected' ? 1 : 0.4; };
      $$('[name=tmode]', m.root).forEach((r) => r.onchange = sync); sync();
    }

    // ----- Versions tab -----
    function versionsTab() {
      $('#q-tab').innerHTML = `<p class="muted">Published versions are immutable. Responses and scores are stored with the version that was valid when they were submitted.</p>
        <div class="table-wrap"><table class="t"><thead><tr><th>Version</th><th>Published</th><th>By (role)</th><th></th></tr></thead><tbody>
        ${d.versions.map((v) => `<tr><td>v${v.version}${v.version === d.publishedVersion ? ' <span class="pill brand">current</span>' : ''}</td><td>${esc(fmtDT(v.published_at))}</td><td>${esc(v.published_by)} (${esc(v.published_role)})</td>
          <td class="num"><button class="sm" data-v="${v.version}">View</button></td></tr>`).join('') || '<tr><td colspan="4" class="muted">Not published yet.</td></tr>'}</tbody></table></div>`;
      $$('[data-v]').forEach((b) => b.onclick = async () => { const c = await api('GET', `/questionnaires/${id}/versions/${b.dataset.v}`); preview(c, `Version v${b.dataset.v}`); });
    }

    // ----- Preview with score check -----
    function preview(c, label) {
      const answers = {};
      const m = modal({
        title: label, wide: true,
        body: `<div class="preview-frame"><h2>${esc(c.title)}</h2>${c.instructions ? `<p>${esc(c.instructions).replace(/\n/g, '<br>')}</p>` : ''}
          <label class="check" style="margin-bottom:10px"><input type="checkbox" id="pv-codes"> Show response codes and score values</label>
          ${c.questions.map((q, i) => `<div style="margin:14px 0"><div class="small muted">Frage ${i + 1} von ${c.questions.length}${q.required ? '' : ' · freiwillig'} · <span class="mono">${esc(q.code)}</span>${c.scoring.questionIds.includes(q.id) ? ' · in score' : ''}</div>
            <strong>${esc(q.text) || '<span class="err">(no text)</span>'}</strong>
            ${q.options.map((o, k) => `<button class="preview-opt" data-q="${esc(q.id)}" data-k="${k}">${k + 1} · ${esc(o.label)}<span class="pv-code small muted" hidden> — code ${esc(o.code)}, value ${o.value ?? 'none'}</span></button>`).join('')}</div>`).join('')}
          </div><div class="card" style="margin-top:12px" id="pv-score"><strong>Overall score:</strong> answer questions to calculate.</div>`,
        actions: [{ label: 'Clear answers', onClick: (cl, root) => { Object.keys(answers).forEach((k) => delete answers[k]); $$('.preview-opt', root).forEach((b) => b.setAttribute('aria-pressed', 'false')); calc(root); return false; } }, { label: 'Close' }],
      });
      const calc = async (root) => {
        const r = await api('POST', '/questionnaires/score-preview', { config: c, answers }).catch((e) => ({ error: e }));
        if (r.error) return;
        const dt = r.detail;
        $('#pv-score', root).innerHTML = c.scoring.method === 'none' ? '<strong>No overall score configured.</strong>'
          : `<strong>Overall score: ${r.score == null ? '<span class="err">no valid score</span>' : r.score}</strong>
            <div class="small muted">${esc(d.methods[dt.method])}${dt.prorate ? ' (prorated)' : ''} · missing rule: ${esc(d.missing[dt.missing])} · scored items: ${dt.items}, answered: ${dt.answered}, missing: ${dt.missingCount}</div>`;
      };
      $('#pv-codes', m.root).onchange = (e) => $$('.pv-code', m.root).forEach((x) => { x.hidden = !e.target.checked; });
      $$('.preview-opt', m.root).forEach((b) => b.onclick = () => {
        const q = b.dataset.q; const k = +b.dataset.k;
        if (answers[q] === k) { delete answers[q]; b.setAttribute('aria-pressed', 'false'); }
        else { answers[q] = k; $$(`.preview-opt[data-q="${q}"]`, m.root).forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }
        calc(m.root);
      });
      calc(m.root);
    }
    $('#q-preview').onclick = async () => { await flush(); preview(cfg, 'Preview (draft)'); };

    // ----- Publish & lifecycle -----
    $('#q-publish').onclick = async () => {
      await flush();
      if (errors.length) return toast('Fix the listed problems before publishing.', true);
      modal({ title: 'Publish questionnaire', body: `<p>This creates version <strong>v${d.publishedVersion + 1}</strong>${d.publishedVersion ? ' and replaces v' + d.publishedVersion + ' for new and not-yet-started response sets' : ''}.</p>
        <ul><li>${cfg.questions.length} question(s); score: ${esc(d.methods[cfg.scoring.method])}${cfg.scoring.method !== 'none' ? ` over ${cfg.scoring.questionIds.length} item(s)` : ''}</li>
        <li>Responses already submitted keep their original version, codes, values and score.</li>
        <li>Participants who have already saved partial answers finish the version they started.</li></ul>
        ${warnings.length ? `<div class="notice warn"><ul>${warnings.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
        <p>Have you checked the preview and scoring?</p>`,
      actions: [{ label: 'Cancel' }, { label: 'Open preview', onClick: () => { preview(cfg, 'Preview (draft)'); } },
        { label: 'Publish', cls: 'primary', onClick: async () => { await api('POST', `/questionnaires/${id}/publish`); toast('Published.'); H.reload(); } }] });
    };
    const act = $('#q-active');
    if (act) act.onclick = async () => {
      if (d.active && !(await confirmBox('Deactivate questionnaire?', 'It will not be offered for new completion. Completed and partial responses are kept.', 'Deactivate'))) return;
      await api('POST', `/questionnaires/${id}/active`, { active: !d.active }).then(() => toast(d.active ? 'Deactivated.' : 'Activated.')).catch(fail); H.reload();
    };
    $('#q-more').onclick = () => modal({ title: 'More actions', body: '<p>Choose an action.</p>', actions: [
      { label: 'Duplicate as new questionnaire', onClick: async () => { await flush(); const r = await api('POST', `/questionnaires/${id}/copy`); location.hash = `#/questionnaire/${r.id}`; } },
      d.publishedVersion ? { label: 'Discard draft changes', onClick: async () => { if (!(await confirmBox('Discard draft changes?', 'The draft is reset to the published version.', 'Discard', true))) return false; await api('POST', `/questionnaires/${id}/discard-draft`); H.reload(); } } : null,
      { label: d.archived ? 'Restore from archive' : 'Archive', onClick: async () => { if (!d.archived && !(await confirmBox('Archive questionnaire?', 'It is deactivated and hidden; all versions and responses are kept.', 'Archive'))) return false; await api('POST', `/questionnaires/${id}/archive`, { archived: !d.archived }); H.reload(); } },
      d.responseSets ? null : { label: 'Delete permanently', cls: 'danger', onClick: async () => { if (!(await confirmBox('Delete questionnaire?', 'No responses exist, so it can be deleted with its versions and administrations. This cannot be undone.', 'Delete', true))) return false; await api('DELETE', `/questionnaires/${id}`); location.hash = '#/questionnaires'; } },
      { label: 'Close' },
    ].filter(Boolean) });

    renderTab();
  };
})(window.HDM);
