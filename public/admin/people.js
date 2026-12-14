'use strict';
/* Operator area – schools, classes, study groups, participants & codes, support reports, staff accounts. */
(function (H) {
  const { $, $$, esc, fmtDT, api, toast, modal, confirmBox, promptReason, formData, pages, fail, WEEKDAYS } = H;

  // ---------- Schools, classes, groups ----------
  pages.schools = async (view) => {
    const [schools, groups, texts] = await Promise.all([api('GET', '/schools'), api('GET', '/groups'), api('GET', '/texts')]);
    const gname = (id) => { const g = groups.find((x) => x.id === id); return g ? `${g.name}` : null; };
    const gopts = (sel, inheritLabel) => `<option value="">${esc(inheritLabel)}</option>` + groups.filter((g) => !g.archived || g.id === sel)
      .map((g) => `<option value="${g.id}" ${g.id === sel ? 'selected' : ''}>${esc(g.name)} (${g.kind})</option>`).join('');
    const wd = (s) => s.split(',').map((d) => WEEKDAYS[+d - 1]).join(', ');
    view.innerHTML = `<div class="page-head"><div><h1>Schools & classes</h1><p class="muted">These settings determine the choices students see when they sign in. Items with participant data can only be archived, not deleted.</p></div>
      <div class="toolbar"><button id="add-school" class="primary">+ School</button></div></div>
      ${schools.length ? '' : '<div class="notice info">No schools yet. Add the first participating school.</div>'}
      ${schools.map((s) => `<div class="card" ${s.archived ? 'style="opacity:.7"' : ''}>
        <div class="toolbar"><h2 style="margin:0">${esc(s.name)}</h2>${s.archived ? '<span class="pill">archived</span>' : ''}
          <span class="pill brand">Group: ${esc(gname(s.group_id) || 'unassigned')}</span><span class="pill">School days: ${esc(wd(s.weekdays))}</span>
          <span class="spacer"></span><button class="sm" data-edit-school="${s.id}">Edit</button>
          ${s.archived ? '' : `<button class="sm" data-add-class="${s.id}">+ Class</button>`}</div>
        <div class="table-wrap" style="margin-top:12px"><table class="t"><thead><tr><th>Class</th><th>Study group</th><th class="num">Participants / limit</th><th>Status</th><th></th></tr></thead><tbody>
        ${s.classes.map((c) => `<tr class="${c.archived ? 'dim' : ''}"><td><strong>${esc(c.name)}</strong></td>
          <td>${c.group_id ? esc(gname(c.group_id)) : `<span class="muted">as school (${esc(gname(s.group_id) || 'unassigned')})</span>`}</td>
          <td class="num"><a href="#/participants?school=${s.id}&class=${c.id}">${c.participants}</a> / ${c.max_participants ?? '<span class="muted">no limit</span>'}</td>
          <td>${c.archived ? '<span class="pill">archived</span>' : '<span class="pill ok">active</span>'}${!c.archived && c.max_participants != null && c.participants >= c.max_participants ? ' <span class="pill warn">full</span>' : ''}</td>
          <td class="num"><button class="sm" data-edit-class="${c.id}">Edit</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">No classes yet.</td></tr>'}
        </tbody></table></div></div>`).join('')}
      <form id="texts-form" class="card form"><h2>Sign-in screen text</h2>
        <label>Label above the code field<input name="codeLabel" maxlength="200" value="${esc(texts.codeLabel || '')}">
          <span class="help">Shown to students when they enter their 6-character code. Changes apply the next time a student opens the code step.</span></label>
        <div class="toolbar"><button class="primary">Save text</button><button type="button" id="texts-reset">Reset to default</button></div></form>
      <div class="card"><div class="toolbar"><h2 style="margin:0">Study groups</h2><span class="spacer"></span><button class="sm" id="add-group">+ Group</button></div>
        <p class="muted small" style="margin-top:6px">Assign schools or individual classes to intervention or control groups (a class setting overrides its school). Control participants only get questionnaires – no videos, quizzes or competition. Unassigned participants are treated as intervention.</p>
        <div class="table-wrap"><table class="t"><thead><tr><th>Name</th><th>Type</th><th>Status</th><th></th></tr></thead><tbody>
        ${groups.map((g) => `<tr class="${g.archived ? 'dim' : ''}"><td>${esc(g.name)}</td><td>${g.kind}</td><td>${g.archived ? 'archived' : 'active'}</td><td class="num"><button class="sm" data-edit-group="${g.id}">Edit</button></td></tr>`).join('')}
        </tbody></table></div></div>`;

    $('#texts-form').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('PUT', '/texts', formData($('#texts-form'))); toast('Saved.'); H.reload(); } catch (err) { fail(err); }
    };
    $('#texts-reset').onclick = () => { $('#texts-form [name=codeLabel]').value = 'Dein Code (6 Zeichen: Buchstaben und/oder Ziffern)'; };

    const wdBoxes = (sel) => `<div class="toolbar">${WEEKDAYS.map((d, i) => `<label class="check"><input type="checkbox" name="wd${i + 1}" ${sel.split(',').includes(String(i + 1)) ? 'checked' : ''}> ${d}</label>`).join('')}</div>`;
    const wdValue = (f) => [1, 2, 3, 4, 5, 6, 7].filter((i) => f['wd' + i]).join(',');
    const schoolForm = (s = { name: '', group_id: null, weekdays: '1,2,3,4,5' }) => `<div class="form">
      <label>School name<input name="name" value="${esc(s.name)}" maxlength="200"></label>
      <label>Study group<select name="groupId">${gopts(s.group_id, 'Unassigned')}</select></label>
      <div><label>Regular school days</label>${wdBoxes(s.weekdays)}<div class="help">Holidays and other pauses are set under Calendar & delivery.</div></div></div>`;
    $('#add-school').onclick = () => modal({ title: 'New school', body: schoolForm(), actions: [{ label: 'Cancel' }, { label: 'Create', cls: 'primary', onClick: async (c, root) => {
      const f = formData(root); await api('POST', '/schools', { name: f.name, groupId: f.groupId, weekdays: wdValue(f) }); toast('School created.'); H.reload();
    } }] });
    $$('[data-edit-school]').forEach((b) => b.onclick = () => {
      const s = schools.find((x) => x.id === +b.dataset.editSchool);
      modal({ title: `Edit school`, body: schoolForm(s), actions: [
        s.classes.length || s.archived ? null : { label: 'Delete', cls: 'danger', start: true, onClick: async () => { if (!(await confirmBox('Delete school?', `Delete "${esc(s.name)}" permanently?`, 'Delete', true))) return false; await api('DELETE', `/schools/${s.id}`); toast('School deleted.'); H.reload(); } },
        { label: s.archived ? 'Restore' : 'Archive', start: true, onClick: async () => {
          if (!s.archived && !(await confirmBox('Archive school?', `Students will no longer be able to select "${esc(s.name)}". All data is kept.`, 'Archive'))) return false;
          await api('PUT', `/schools/${s.id}`, { archived: !s.archived }); toast(s.archived ? 'Restored.' : 'Archived.'); H.reload();
        } },
        { label: 'Cancel' },
        { label: 'Save', cls: 'primary', onClick: async (c, root) => { const f = formData(root); await api('PUT', `/schools/${s.id}`, { name: f.name, groupId: f.groupId, weekdays: wdValue(f) }); toast('Saved.'); H.reload(); } },
      ].filter(Boolean) });
    });
    const maxField = (v) => `<label>Maximum number of participants<input name="maxParticipants" type="number" min="1" step="1" inputmode="numeric" value="${v ?? ''}" placeholder="No limit"></label>
      <p class="help">Once the class has this many active participants, new students can no longer register for it. Returning participants can always sign in again. Leave empty for no limit.</p>`;
    $$('[data-add-class]').forEach((b) => b.onclick = () => modal({ title: 'New class', body: `<div class="form"><label>Class name<input name="name" maxlength="100" placeholder="e.g. 7a"></label>
      <label>Study group<select name="groupId">${gopts(null, 'Same as school')}</select></label>${maxField(null)}</div>`,
    actions: [{ label: 'Cancel' }, { label: 'Create', cls: 'primary', onClick: async (c, root) => { await api('POST', '/classes', { ...formData(root), schoolId: +b.dataset.addClass }); toast('Class created.'); H.reload(); } }] }));
    $$('[data-edit-class]').forEach((b) => b.onclick = () => {
      const c = schools.flatMap((s) => s.classes).find((x) => x.id === +b.dataset.editClass);
      modal({ title: 'Edit class', body: `<div class="form"><label>Class name<input name="name" value="${esc(c.name)}" maxlength="100"></label>
        <label>Study group<select name="groupId">${gopts(c.group_id, 'Same as school')}</select></label>
        ${c.participants ? '<p class="help">Changing the study group changes which features participants of this class get from now on. Data already collected is unchanged.</p>' : ''}
        ${maxField(c.max_participants)}<p class="help">Currently ${c.participants} active participant(s). A limit below that keeps everyone who is already registered.</p></div>`,
      actions: [
        c.participants || c.archived ? null : { label: 'Delete', cls: 'danger', start: true, onClick: async () => { if (!(await confirmBox('Delete class?', `Delete class "${esc(c.name)}" permanently?`, 'Delete', true))) return false; await api('DELETE', `/classes/${c.id}`); toast('Class deleted.'); H.reload(); } },
        { label: c.archived ? 'Restore' : 'Archive', start: true, onClick: async () => {
          if (!c.archived && !(await confirmBox('Archive class?', `Students will no longer be able to select class "${esc(c.name)}". Data is kept.`, 'Archive'))) return false;
          await api('PUT', `/classes/${c.id}`, { archived: !c.archived }); toast(c.archived ? 'Restored.' : 'Archived.'); H.reload();
        } },
        { label: 'Cancel' },
        { label: 'Save', cls: 'primary', onClick: async (x, root) => { await api('PUT', `/classes/${c.id}`, formData(root)); toast('Saved.'); H.reload(); } },
      ].filter(Boolean) });
    });
    const groupForm = (g = { name: '', kind: 'intervention' }) => `<div class="form"><label>Name<input name="name" value="${esc(g.name)}"></label>
      <label>Type<select name="kind"><option value="intervention" ${g.kind === 'intervention' ? 'selected' : ''}>Intervention (videos, quizzes, competition, questionnaires)</option>
      <option value="control" ${g.kind === 'control' ? 'selected' : ''}>Control (questionnaires only)</option></select></label></div>`;
    $('#add-group').onclick = () => modal({ title: 'New study group', body: groupForm(), actions: [{ label: 'Cancel' }, { label: 'Create', cls: 'primary', onClick: async (c, root) => { await api('POST', '/groups', formData(root)); toast('Group created.'); H.reload(); } }] });
    $$('[data-edit-group]').forEach((b) => b.onclick = () => {
      const g = groups.find((x) => x.id === +b.dataset.editGroup);
      modal({ title: 'Edit study group', body: groupForm(g), actions: [
        { label: g.archived ? 'Restore' : 'Archive', start: true, onClick: async () => { await api('PUT', `/groups/${g.id}`, { archived: !g.archived }); H.reload(); } },
        { label: 'Cancel' },
        { label: 'Save', cls: 'primary', onClick: async (c, root) => { await api('PUT', `/groups/${g.id}`, formData(root)); toast('Saved.'); H.reload(); } },
      ] });
    });
  };

  // ---------- Participants & codes ----------
  pages.participants = async (view, arg) => {
    const qp = new URLSearchParams((location.hash.split('?')[1]) || '');
    const tab = qp.get('tab') || 'codes';
    const schools = await api('GET', '/schools');
    const reports = await api('GET', '/reports');
    const open = reports.filter((r) => r.status === 'open').length;
    H.badges.participants = open; H.renderNav('participants');
    view.innerHTML = `<div class="page-head"><div><h1>Participants & codes</h1><p class="muted">Codes are recorded when students sign in. Records are never merged automatically; every correction is logged and traceable through the stable participant ID.</p></div></div>
      <div class="tabs" role="tablist"><button role="tab" data-tab="codes" class="${tab === 'codes' ? 'on' : ''}">Codes</button>
      <button role="tab" data-tab="reports" class="${tab === 'reports' ? 'on' : ''}">Support reports ${open ? `<span class="pill warn">${open} open</span>` : ''}</button>
      <button role="tab" data-tab="recovery" class="${tab === 'recovery' ? 'on' : ''}">Recovery procedure</button></div><div id="tab"></div>`;
    $$('[data-tab]').forEach((b) => b.onclick = () => { location.hash = `#/participants?tab=${b.dataset.tab}`; });
    const box = $('#tab');
    if (tab === 'reports') return reportsTab(box, reports);
    if (tab === 'recovery') return recoveryTab(box);

    const classes = schools.flatMap((s) => s.classes.map((c) => ({ ...c, school: s.name })));
    const fSchool = qp.get('school') || ''; const fClass = qp.get('class') || ''; const fq = qp.get('q') || ''; const fStatus = qp.get('status') || '';
    box.innerHTML = `<div class="card"><form id="pf" class="form"><div class="row">
      <label>Search code or participant ID<input name="q" value="${esc(fq)}" maxlength="12" class="mono" placeholder="e.g. AB12"></label>
      <label>School<select name="school"><option value="">All schools</option>${schools.map((s) => `<option value="${s.id}" ${String(s.id) === fSchool ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
      <label>Class<select name="class"><option value="">All classes</option>${classes.filter((c) => !fSchool || String(c.school_id) === fSchool).map((c) => `<option value="${c.id}" ${String(c.id) === fClass ? 'selected' : ''}>${esc(c.school)} – ${esc(c.name)}</option>`).join('')}</select></label>
      <label>Status<select name="status"><option value="">All</option><option value="active" ${fStatus === 'active' ? 'selected' : ''}>Active</option><option value="excluded" ${fStatus === 'excluded' ? 'selected' : ''}>Excluded</option></select></label>
      </div><div class="toolbar"><button class="primary">Filter</button></div></form></div><div id="plist"><p class="muted">Loading …</p></div>`;
    $('#pf').onsubmit = (e) => { e.preventDefault(); const f = formData($('#pf')); location.hash = '#/participants?' + new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString(); };
    $('#pf [name=school]').onchange = () => { $('#pf [name=class]').value = ''; $('#pf').requestSubmit(); };
    $('#pf [name=class]').onchange = () => $('#pf').requestSubmit();
    const rows = await api('GET', '/participants?' + new URLSearchParams({ q: fq, school: fSchool, class: fClass, status: fStatus }));
    $('#plist').innerHTML = `<p class="muted small">${rows.length} participant record(s)${rows.length >= 2000 ? ' (first 2000 shown – narrow the filter)' : ''}</p>
      <div class="table-wrap"><table class="t"><thead><tr><th>Code</th><th>School</th><th>Class</th><th>Group</th><th>Participant ID</th><th class="num">Videos done</th><th class="num">Devices</th><th>Registered</th><th>Last seen</th><th>Status</th><th></th></tr></thead><tbody>
      ${rows.map((p) => `<tr class="${p.status !== 'active' ? 'dim' : ''}"><td class="mono"><strong>${esc(p.code)}</strong></td><td>${esc(p.school)}</td><td>${esc(p.class_name)}</td>
        <td>${esc(p.group_name || 'unassigned')}</td><td class="mono small">${esc(p.id)}</td><td class="num">${p.completed}</td><td class="num">${p.devices}</td>
        <td class="small">${esc(fmtDT(p.created_at))}</td><td class="small">${esc(fmtDT(p.last_seen_at))}</td>
        <td>${p.status === 'active' ? '<span class="pill ok">active</span>' : `<span class="pill">${esc(p.status)}</span>`}</td>
        <td class="num" style="white-space:nowrap"><button class="sm" data-p="${esc(p.id)}" aria-label="Manage participant ${esc(p.code)}">Manage</button></td></tr>`).join('') || '<tr><td colspan="11" class="muted">No matching participants.</td></tr>'}
      </tbody></table></div>`;
    $$('[data-p]').forEach((b) => b.onclick = () => participantDialog(b.dataset.p, schools));
  };

  async function participantDialog(id, schools) {
    const d = await api('GET', `/participants/${encodeURIComponent(id)}`);
    const p = d.participant;
    const sname = (sid) => schools.find((s) => s.id === sid)?.name || sid;
    const cname = (cid) => schools.flatMap((s) => s.classes).find((c) => c.id === cid)?.name || cid;
    const activeDevices = d.devices.filter((x) => !x.revoked_at).length;
    const m = modal({
      title: `Participant ${p.code}`, wide: true,
      body: `<div class="grid cols-2">
        <div><h3 style="margin-top:0">Current assignment</h3>
          <p>Stable ID: <span class="mono">${esc(p.id)}</span><br>School: <strong>${esc(sname(p.school_id))}</strong><br>Class: <strong>${esc(cname(p.class_id))}</strong><br>
          Code: <strong class="mono">${esc(p.code)}</strong><br>Study group: ${esc(p.group?.name || 'unassigned')}<br>Status: ${esc(p.status)}</p>
          <div class="toolbar"><button class="primary" id="p-edit">Correct school / class / code</button>
          <button id="p-dev" ${activeDevices ? '' : 'disabled'}>Reset remembered devices (${activeDevices})</button>
          <button class="danger" id="p-status">${p.status === 'active' ? 'Exclude (duplicate / withdrawn)' : 'Reactivate'}</button>
          <button class="danger" id="p-del">Delete participant…</button></div></div>
        <div><h3 style="margin-top:0">Change history</h3><div class="table-wrap"><table class="t small"><thead><tr><th>When</th><th>Change</th><th>By</th></tr></thead><tbody>
          ${d.history.map((h) => `<tr><td>${esc(fmtDT(h.at))}</td><td>${esc(h.change)}${h.change === 'reassigned' ? `: ${esc(sname(h.old_school_id))}/${esc(cname(h.old_class_id))}/<span class="mono">${esc(h.old_code)}</span> → ${esc(sname(h.new_school_id))}/${esc(cname(h.new_class_id))}/<span class="mono">${esc(h.new_code)}</span>` : ''}${h.reason ? `<br><span class="muted">${esc(h.reason)}</span>` : ''}</td><td>${esc(h.username || 'student')}${h.role ? ` (${esc(h.role)})` : ''}</td></tr>`).join('')}
        </tbody></table></div></div></div>
        <h3>Video activities (${d.activities.length})</h3>
        <div class="table-wrap" style="max-height:220px;overflow:auto"><table class="t small"><thead><tr><th>Day</th><th>Pool</th><th>Video</th><th>Status</th><th>Correct</th><th class="num">Playbacks</th><th>Rating</th></tr></thead><tbody>
          ${d.activities.map((a) => `<tr><td>${esc(a.counted_day)}</td><td>${esc(a.month)}</td><td>#${a.video_id}</td><td>${esc(a.status)}</td><td>${a.correct == null ? '–' : a.correct ? 'yes' : 'no'}</td><td class="num">${a.complete_playbacks}</td><td>${esc(a.rating || '–')}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">None.</td></tr>'}
        </tbody></table></div>
        <h3>Monthly video playlists</h3>
        <div id="p-pl"><p class="muted">Loading …</p></div>
        <h3>Questionnaires</h3>
        <div class="table-wrap"><table class="t small"><thead><tr><th>Administration</th><th>Status</th><th>Started</th><th>Submitted</th></tr></thead><tbody>
          ${d.responseSets.map((r) => `<tr><td>${esc(r.label)}</td><td>${r.status === 'completed' ? 'completed' : 'interrupted'}</td><td>${esc(fmtDT(r.started_at))}</td><td>${esc(fmtDT(r.submitted_at))}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">None.</td></tr>'}
        </tbody></table></div>
        <h3>Devices</h3><p class="small muted">${d.devices.map((x) => `${esc(x.token_prefix)}… since ${esc(fmtDT(x.created_at))}, last seen ${esc(fmtDT(x.last_seen_at))}${x.revoked_at ? ` – removed ${esc(fmtDT(x.revoked_at))} (${esc(x.revoked_by)})` : ' – active'}`).join('<br>') || 'None.'}</p>`,
      actions: [{ label: 'Close' }],
    });
    playlistSection($('#p-pl', m.root), p.id);
    $('#p-del', m.root).onclick = () => deleteParticipant(p, () => { m.close(); H.reload(); });
    $('#p-dev', m.root).onclick = async () => {
      if (!(await confirmBox('Reset devices?', 'The student will have to sign in again with school, class and code on their iPad. No data is deleted.', 'Reset'))) return;
      await api('POST', `/participants/${encodeURIComponent(p.id)}/reset-devices`).catch(fail); toast('Devices reset.'); m.close(); participantDialog(id, schools);
    };
    $('#p-status', m.root).onclick = async () => {
      const toExcluded = p.status === 'active';
      const reason = await promptReason(toExcluded ? 'Exclude participant record' : 'Reactivate participant record',
        toExcluded ? 'Use this for duplicate registrations or withdrawals. The record and all its data are kept (and exported with status "excluded"), the code becomes free again, and remembered devices are signed out.' : 'The record becomes active again.', toExcluded ? 'Exclude' : 'Reactivate');
      if (!reason) return;
      try { await api('POST', `/participants/${encodeURIComponent(p.id)}/status`, { status: toExcluded ? 'excluded' : 'active', reason }); toast('Saved.'); m.close(); H.reload(); } catch (e) { fail(e); }
    };
    $('#p-edit', m.root).onclick = () => {
      const opts = (sid) => schools.find((s) => s.id === sid)?.classes.map((c) => `<option value="${c.id}" ${c.id === p.class_id ? 'selected' : ''}>${esc(c.name)}${c.archived ? ' (archived)' : ''}</option>`).join('') || '';
      const e = modal({
        title: 'Correct assignment',
        body: `<div class="form"><p class="help">Use this to correct a mistyped code or a wrong school/class selection. The participant keeps their stable ID, responses and progress. Duplicate combinations are refused.</p>
          <div class="row"><label>School<select name="schoolId">${schools.map((s) => `<option value="${s.id}" ${s.id === p.school_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
          <label>Class<select name="classId">${opts(p.school_id)}</select></label>
          <label>Code<input name="code" class="mono" maxlength="6" value="${esc(p.code)}"></label></div>
          <label class="check"><input type="checkbox" name="movePoints" checked> Move this participant's class points to the new class (recommended when the original class was selected by mistake)</label>
          <label>Reason (logged)<textarea name="reason" maxlength="500" placeholder="e.g. Student report #12: typed O instead of 0"></textarea></label></div>`,
        actions: [{ label: 'Cancel' }, { label: 'Save correction', cls: 'primary', onClick: async (c, root) => {
          const r = await api('PUT', `/participants/${encodeURIComponent(p.id)}`, formData(root));
          toast(`Saved.${r.activitiesMoved ? ` ${r.activitiesMoved} activities re-credited.` : ''}`); m.close(); H.reload();
        } }],
      });
      $('[name=schoolId]', e.root).onchange = (ev) => { $('[name=classId]', e.root).innerHTML = opts(+ev.target.value); };
    };
  }

  /** Permanently deletes a participant record and all of its data (reason and typed code required). */
  function deleteParticipant(p, done) {
    modal({
      title: `Delete participant ${p.code}`,
      body: `<div class="notice bad"><strong>This cannot be undone.</strong> The record <span class="mono">${esc(p.id)}</span> and all of its data are removed permanently:
          video activities and playback events, quiz answers and the class points they earned, ratings, playlists, questionnaire responses, devices and change history.
          It will no longer appear in exports or rankings. The deletion itself (with the reason) is kept in the change log.</div>
        <p class="help">To keep the data but stop the record from being used, close this and choose <em>Exclude</em> instead.</p>
        <div class="form"><label>Reason (logged)<textarea name="reason" maxlength="500" placeholder="e.g. Withdrawal of consent, request via school on …"></textarea></label>
        <label><span>Type the code <span class="mono">${esc(p.code)}</span> to confirm</span><input name="confirm" class="mono" maxlength="6" autocomplete="off"></label></div>`,
      actions: [{ label: 'Cancel' }, { label: 'Delete permanently', cls: 'primary danger', onClick: async (c, root) => {
        const f = formData(root);
        if (f.confirm.trim().toUpperCase() !== p.code) throw new Error('The code you typed does not match.');
        if (!f.reason.trim()) throw new Error('Please enter a reason.');
        await api('DELETE', `/participants/${encodeURIComponent(p.id)}`, { reason: f.reason });
        toast(`Participant ${p.code} deleted.`); done();
      } }],
    });
  }

  // ---------- Individual monthly playlists ----------
  const PL_STATE = {
    played: ['ok', 'played'], in_progress: ['warn', 'in progress'], next: ['brand', 'next'], unplayed: ['', 'unplayed'],
    skipped: ['', 'skipped (missed day)'], removed: ['bad', 'removed'], unavailable: ['warn', 'not available'], played_elsewhere: ['', 'played in another month'],
  };
  const PL_HELP = {
    unavailable: 'Not served: the video was removed from the month’s pool, deactivated or archived.',
    played_elsewhere: 'Not served again: the participant already completed this video in another month.',
    removed: 'Removed from this participant’s list by staff. Add it again below to restore it.',
  };
  async function playlistSection(box, pid, monthId) {
    const enc = encodeURIComponent(pid);
    let d;
    try { d = await api('GET', `/participants/${enc}/playlists`); } catch (e) { box.innerHTML = H.errMsg(e); return; }
    if (!d.months.length) { box.innerHTML = '<p class="muted">No monthly pools are configured yet.</p>'; return; }
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    const cur = d.months.find((x) => x.month.id === monthId)
      || d.months.find((x) => x.month.start && x.month.end && x.month.start <= today && today <= x.month.end)
      || d.months.find((x) => x.generated) || d.months[0];
    const mid = cur.month.id;
    const movable = cur.items.filter((i) => i.status === 'pending' && i.state !== 'in_progress');
    const inList = new Set(cur.items.filter((i) => i.status !== 'removed').map((i) => i.videoId));
    const addable = d.videos.filter((v) => !inList.has(v.id));
    const played = cur.items.filter((i) => i.status === 'done').length;
    const remaining = cur.items.filter((i) => ['next', 'unplayed', 'in_progress'].includes(i.state)).length;
    const pill = (i) => { const [cls, label] = PL_STATE[i.state] || ['', i.state]; return `<span class="pill ${cls}" ${PL_HELP[i.state] ? `title="${esc(PL_HELP[i.state])}"` : ''}>${esc(label)}</span>`; };

    box.innerHTML = `<div class="toolbar" style="margin-bottom:8px"><label class="check">Month <select id="pl-month" style="width:auto">
        ${d.months.map((x) => `<option value="${x.month.id}" ${x.month.id === mid ? 'selected' : ''}>${esc(x.month.label)}${x.generated ? '' : ' (not created yet)'}</option>`).join('')}</select></label>
        <span class="small muted">${cur.month.start ? `${esc(H.fmtD(cur.month.start))} – ${esc(H.fmtD(cur.month.end))} · ` : ''}${cur.poolSize} deliverable video(s) in the pool</span></div>
      ${!cur.generated ? `<div class="notice info">This participant’s random order for <strong>${esc(cur.month.label)}</strong> has not been created yet. It is created automatically the first time the participant gets a video in this month.
          You can create it now to view or edit it.<div class="toolbar" style="margin-top:8px"><button class="sm primary" id="pl-gen">Create playlist now</button></div></div>`
      : `<p class="small muted">Playback order from top to bottom. ${played} played · ${remaining} still to come. Use the arrows to change the order of unplayed videos; played videos keep their place.
          New videos added to the month’s pool are inserted automatically at a random position among the unplayed ones.</p>
        <div class="table-wrap"><table class="t small"><thead><tr><th class="num">#</th><th>Video</th><th>Status</th><th>Order</th><th></th></tr></thead><tbody>
        ${cur.items.map((i) => {
    const k = movable.findIndex((x) => x.videoId === i.videoId);
    return `<tr class="${['removed', 'skipped', 'unavailable', 'played_elsewhere'].includes(i.state) ? 'dim' : ''}">
          <td class="num">${i.order}</td>
          <td>${esc(i.title)} <span class="muted">#${i.videoId}</span>${i.manual ? ' <span class="pill brand" title="Added to this participant’s list by staff">added by staff</span>' : ''}</td>
          <td>${pill(i)}${i.playedAt ? ` <span class="muted">${esc(fmtDT(i.playedAt))}</span>` : ''}${PL_HELP[i.state] ? `<div class="help">${esc(PL_HELP[i.state])}</div>` : ''}</td>
          <td style="white-space:nowrap">${k >= 0 ? `<button class="sm" data-mv="${k}" data-dir="-1" ${k === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
            <button class="sm" data-mv="${k}" data-dir="1" ${k === movable.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>` : ''}</td>
          <td class="num">${k >= 0 ? `<button class="sm danger" data-rm="${i.videoId}">Remove</button>` : ''}</td></tr>`;
  }).join('') || '<tr><td colspan="5" class="muted">The playlist is empty.</td></tr>'}
        </tbody></table></div>
        <div class="form" style="margin-top:10px"><div class="row">
          <label>Add a video to this participant’s list<select id="pl-add">${addable.length ? addable.map((v) => `<option value="${v.id}">${esc(v.title)} (#${v.id})${v.months.includes(mid) ? '' : ' – not in this month’s pool'}</option>`).join('') : '<option value="">No further published, active videos</option>'}</select></label>
          <label>Position<select id="pl-pos"><option value="random">Random position among unplayed videos</option><option value="next">As the next video</option><option value="end">At the end</option></select></label>
        </div><div class="toolbar"><button class="sm primary" id="pl-add-btn" ${addable.length ? '' : 'disabled'}>Add video</button></div></div>`}`;

    const again = () => playlistSection(box, pid, mid);
    const run = async (p, msg) => { try { await p; toast(msg); } catch (e) { fail(e); } again(); };
    $('#pl-month', box).onchange = (e) => playlistSection(box, pid, +e.target.value);
    const gen = $('#pl-gen', box);
    if (gen) gen.onclick = () => run(api('POST', `/participants/${enc}/playlists/${mid}/generate`), 'Playlist created.');
    $$('[data-mv]', box).forEach((b) => b.onclick = () => {
      const k = +b.dataset.mv; const j = k + +b.dataset.dir;
      const order = movable.map((x) => x.videoId);
      [order[k], order[j]] = [order[j], order[k]];
      run(api('PUT', `/participants/${enc}/playlists/${mid}/order`, { order }), 'Order saved.');
    });
    $$('[data-rm]', box).forEach((b) => b.onclick = async () => {
      if (!(await confirmBox('Remove video?', 'The video is taken out of this participant’s list for this month and will not be shown to them. You can add it again later.', 'Remove', true))) return;
      run(api('DELETE', `/participants/${enc}/playlists/${mid}/items/${b.dataset.rm}`), 'Video removed.');
    });
    const add = $('#pl-add-btn', box);
    if (add) add.onclick = () => run(api('POST', `/participants/${enc}/playlists/${mid}/items`, { videoId: +$('#pl-add', box).value, position: $('#pl-pos', box).value }), 'Video added.');
  }

  function reportsTab(box, reports) {
    const KIND = { conflict: 'Code shown as already in use', forgotten: 'Forgotten code / no record found', wrong_class: 'Wrong school or class', other: 'Other' };
    box.innerHTML = `<p class="muted">Reports sent by students from the sign-in help screen. They contain no names. Follow the recovery procedure and record how each was resolved.</p>
      <div class="table-wrap"><table class="t"><thead><tr><th>Received</th><th>Issue</th><th>School / class</th><th>Code entered</th><th>Message</th><th>Status</th><th></th></tr></thead><tbody>
      ${reports.map((r) => `<tr class="${r.status !== 'open' ? 'dim' : ''}"><td class="small">${esc(fmtDT(r.created_at))}</td><td>${esc(KIND[r.kind] || r.kind)}</td>
        <td>${esc(r.school || '–')} / ${esc(r.class_name || '–')}</td><td class="mono">${r.code ? `<a href="#/participants?q=${esc(r.code)}${r.class_id ? `&class=${r.class_id}` : ''}">${esc(r.code)}</a>` : '–'}</td>
        <td>${esc(r.note || '')}</td><td>${r.status === 'open' ? '<span class="pill warn">open</span>' : `<span class="pill ok">resolved</span><div class="small muted">${esc(r.resolution)} – ${esc(r.resolved_by)}</div>`}</td>
        <td class="num">${r.status === 'open' ? `<button class="sm" data-resolve="${r.id}">Resolve</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No reports.</td></tr>'}
      </tbody></table></div>`;
    $$('[data-resolve]', box).forEach((b) => b.onclick = () => modal({ title: 'Resolve report', body: `<label>What was done?<textarea name="resolution" maxlength="1000" placeholder="e.g. Verified with teacher via code list; corrected code of participant P… from ABC12O to ABC120"></textarea></label>`,
      actions: [{ label: 'Cancel' }, { label: 'Mark resolved', cls: 'primary', onClick: async (c, root) => { await api('POST', `/reports/${b.dataset.resolve}/resolve`, formData(root)); toast('Resolved.'); H.reload(); } }] }));
  }

  function recoveryTab(box) {
    box.innerHTML = `<div class="card"><h2>Operator-managed recovery procedure</h2>
      <ol>
        <li><strong>Forgotten code:</strong> the student asks their teacher. The teacher checks the class code list kept at school (the app never shows codes to students). The student then signs in again via “Ich war schon dabei” with school, class and code – their record and progress are restored.</li>
        <li><strong>“Code already in use” for a new student:</strong> find the code under <em>Codes</em> (filter by class). If the existing record belongs to the same student (they forgot they had registered), tell them to choose “Ich war doch schon dabei”. If two students really have the same code, give the second student a different code from the class list.</li>
        <li><strong>Mistyped code at first registration:</strong> open the participant record and use <em>Correct school / class / code</em>. If the intended code is held by another record, resolve that record first. Records are never merged.</li>
        <li><strong>Wrong school or class selected:</strong> correct the assignment of the existing record (points can be moved to the correct class). Do not let the student register a second time.</li>
        <li><strong>Accidental duplicate registration:</strong> keep the record with the data you want to use, and <em>Exclude</em> the other one with a reason. Excluded records stay in the export.</li>
        <li><strong>Shared or lost iPad:</strong> use <em>Reset remembered devices</em> so the old device no longer opens the participant’s record.</li>
        <li><strong>If the student cannot be matched reliably</strong> to an existing record, do not guess: let them register as a new participant and note this in the report resolution.</li>
      </ol><p class="muted small">Every correction requires a reason and is recorded with timestamp and editing role (Change log; participant_history.csv in the export).</p></div>`;
  }

  // ---------- Staff accounts ----------
  pages.users = async (view) => {
    const { roles, users } = await api('GET', '/users');
    view.innerHTML = `<div class="page-head"><div><h1>Staff accounts</h1><p class="muted">Role-based access separates content management, the aggregated class view, research exports and technical administration.</p></div>
      <button class="primary" id="add-user">+ Account</button></div>
      <div class="card"><table class="t"><thead><tr><th>Role</th><th>Can access</th></tr></thead><tbody>
        <tr><td>Technical administrator</td><td>Everything, including staff accounts</td></tr>
        <tr><td>Content manager</td><td>Schools, participants & codes, videos, pools, calendar, questionnaires, ranking configuration, change log</td></tr>
        <tr><td>Researcher (data exports)</td><td>Research exports incl. individual questionnaire responses, ranking view, change log</td></tr>
        <tr><td>Class view</td><td>Aggregated class ranking only</td></tr></tbody></table></div>
      <div class="table-wrap"><table class="t"><thead><tr><th>Username</th><th>Role</th><th>Status</th><th>Created</th><th></th></tr></thead><tbody>
      ${users.map((u) => `<tr class="${u.active ? '' : 'dim'}"><td>${esc(u.username)}</td><td>${esc(roles[u.role])}</td><td>${u.active ? 'active' : 'disabled'}</td><td>${esc(fmtDT(u.created_at))}</td>
        <td class="num"><button class="sm" data-u="${u.id}">Edit</button></td></tr>`).join('')}</tbody></table></div>`;
    const roleSel = (sel) => `<select name="role">${Object.entries(roles).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
    $('#add-user').onclick = () => modal({ title: 'New staff account', body: `<div class="form"><label>Username<input name="username" autocomplete="off"></label><label>Role${roleSel('content')}</label>
      <label>Initial password (min. 10 characters)<input name="password" type="password" autocomplete="new-password"></label></div>`,
    actions: [{ label: 'Cancel' }, { label: 'Create', cls: 'primary', onClick: async (c, root) => { await api('POST', '/users', formData(root)); toast('Account created.'); H.reload(); } }] });
    $$('[data-u]').forEach((b) => b.onclick = () => {
      const u = users.find((x) => x.id === +b.dataset.u);
      modal({ title: `Edit ${u.username}`, body: `<div class="form"><label>Role${roleSel(u.role)}</label><label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Account active</label>
        <label>Set new password (optional)<input name="password" type="password" autocomplete="new-password"></label></div>`,
      actions: [{ label: 'Cancel' }, { label: 'Save', cls: 'primary', onClick: async (c, root) => { await api('PUT', `/users/${u.id}`, formData(root)); toast('Saved.'); H.reload(); } }] });
    });
  };
})(window.HDM);
