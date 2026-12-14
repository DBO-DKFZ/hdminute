'use strict';
/* Operator area – videos & quizzes, monthly pools, calendar & delivery settings. */
(function (H) {
  const { $, $$, esc, fmtDT, fmtD, api, toast, modal, confirmBox, formData, pages, fail, errMsg, WEEKDAYS } = H;
  const TOPIC_LABEL = { smoking: 'Smoking', vaping: 'Vaping', alcohol: 'Alcohol', other: 'Other / mixed' };
  const media = (dir, f) => (f ? `/media/${dir}/${encodeURIComponent(f)}` : '');

  function upload(method, url, fd, onProgress) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open(method, '/api/a' + url);
      x.setRequestHeader('X-HDM', '1');
      x.upload.onprogress = (e) => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
      x.onload = () => {
        let body = {}; try { body = JSON.parse(x.responseText); } catch { /* ignore */ }
        if (x.status >= 200 && x.status < 300) resolve(body);
        else { const e = new Error(body.message || `Upload failed (${x.status})`); e.body = body; e.status = x.status; reject(e); }
      };
      x.onerror = () => reject(Object.assign(new Error('Upload failed – no connection.'), { body: {} }));
      x.send(fd);
    });
  }

  function statusPills(v) {
    const p = [];
    if (v.archived) p.push('<span class="pill">archived</span>');
    else p.push(v.active ? '<span class="pill ok">active</span>' : '<span class="pill">inactive</span>');
    p.push(v.publishedVersion ? `<span class="pill brand">published v${v.publishedVersion}</span>` : '<span class="pill warn">never published</span>');
    if (v.publishedVersion && v.unpublishedChanges) p.push('<span class="pill warn">unpublished changes</span>');
    if (converting(v)) p.push('<span class="pill warn">converting video…</span>');
    else if (v.conversion?.status === 'failed') p.push('<span class="pill bad">conversion failed</span>');
    return p.join(' ');
  }
  const MODE_LABEL = { copy: 'original quality kept (repackaged only)', audio: 'video kept, audio converted to AAC', reencode: 're-encoded for iPads' };
  const converting = (v) => ['queued', 'running'].includes(v.conversion?.status);
  function conversionText(c) {
    if (c.status === 'queued') return `Waiting to convert „${esc(c.originalName || 'video')}“ …`;
    return `Converting „${esc(c.originalName || 'video')}“ … ${Math.round((c.progress || 0) * 100)} %`;
  }

  /** Shows the three conditions for a video to reach students and offers the missing step. */
  function deliveryStatus(v) {
    if (v.archived) return '<div class="notice info"><strong>Not delivered to students:</strong> this video is archived. Restore it from the archive first.</div>';
    const steps = [
      [!!v.publishedVersion, 'Published', v.publishedVersion ? `version v${v.publishedVersion}` : v.errors.length ? 'fix the issues listed below, then publish' : '<button class="sm primary" id="v-publish">Review & publish</button>'],
      [!!v.active, 'Active', v.active ? '' : '<button class="sm" data-do="#v-active">Activate</button>'],
      [v.pools.length > 0, 'In a monthly pool', v.pools.length ? esc(v.pools.map((p) => p.label).join(', ')) : '<a class="btn sm" href="#/pools">Add it to a monthly pool</a>'],
    ];
    const ok = steps.every(([done]) => done);
    return `<div class="notice ${ok ? 'ok' : 'warn'} delivery"><strong>${ok ? 'Delivered to students.' : 'Not delivered to students yet.'}</strong>
      ${ok ? '' : '<span> A video reaches students only when all three steps are done.</span>'}
      <ul class="checklist">${steps.map(([done, label, extra]) => `<li class="${done ? 'done' : 'todo'}"><span class="mark" aria-hidden="true">${done ? '✓' : '✗'}</span>
        <span class="sr-only">${done ? 'Done:' : 'Missing:'}</span> <strong>${label}</strong>${extra ? ` <span class="extra">${extra}</span>` : ''}</li>`).join('')}</ul></div>`;
  }

  // ---------- Video list ----------
  pages.videos = async (view) => {
    const { videos } = await api('GET', '/videos');
    const qp = new URLSearchParams(location.hash.split('?')[1] || '');
    const show = qp.get('show') || 'current';
    const list = videos.filter((v) => (show === 'archived' ? v.archived : !v.archived));
    view.innerHTML = `<div class="page-head"><div><h1>Videos & quizzes</h1><p class="muted">Upload videos, edit their quiz question, preview and publish. Every published change (including answer keys) creates a new version; earlier answers keep the version that was valid when they were submitted.</p></div>
      <div class="toolbar">${H.can('export') ? '<a class="btn" href="/api/a/export/video_statistics.csv" title="One row per video: times shown, repeat plays, ratings, % correct">Download statistics (CSV)</a>' : ''}<a class="btn primary" href="#/video/new">+ Video</a></div></div>
      <div class="tabs"><button class="${show === 'current' ? 'on' : ''}" data-show="current">Current (${videos.filter((v) => !v.archived).length})</button><button class="${show === 'archived' ? 'on' : ''}" data-show="archived">Archived (${videos.filter((v) => v.archived).length})</button></div>
      <div class="table-wrap"><table class="t"><thead><tr><th></th><th>Title</th><th>Topic</th><th>Status</th><th>Monthly pools</th><th class="num">Delivered</th><th>Updated</th><th></th></tr></thead><tbody>
      ${list.map((v) => { const d = v.draft; return `<tr><td>${d.thumb ? `<img class="thumb" src="${media('thumbs', d.thumb)}" alt="">` : '<div class="thumb"></div>'}</td>
        <td><strong>${esc(d.title || '(untitled)')}</strong><div class="small muted">#${v.id}${d.question ? ' · ' + esc(d.question.slice(0, 70)) : ' · no quiz question yet'}</div></td>
        <td>${esc(TOPIC_LABEL[d.topic] || d.topic)}</td><td>${statusPills(v)}</td><td>${v.pools.map((p) => `<span class="pill brand">${esc(p.label)}</span>`).join(' ') || '<span class="muted">–</span>'}</td>
        <td class="num">${v.usage}</td><td class="small">${esc(fmtDT(v.updatedAt))}</td><td class="num"><a class="btn" href="#/video/${v.id}">Open</a></td></tr>`; }).join('') || '<tr><td colspan="8" class="muted">No videos.</td></tr>'}
      </tbody></table></div>`;
    $$('[data-show]').forEach((b) => b.onclick = () => { location.hash = '#/videos?show=' + b.dataset.show; });
  };

  // ---------- Video editor ----------
  pages.video = async (view, id) => {
    const isNew = id === 'new';
    const [v, conv] = await Promise.all([
      isNew ? { draft: { title: '', topic: 'smoking', options: ['', '', ''], correct: null, question: '', feedbackCorrect: '', feedbackIncorrect: '' }, errors: [], versions: [], pools: [] } : api('GET', `/videos/${id}`),
      api('GET', '/video-conversion'),
    ]);
    const d = v.draft;
    const c = v.conversion;
    const convertedAlready = c?.status === 'done' && c.output === d.file;
    view.innerHTML = `<div class="page-head"><div><a href="#/videos">← Videos</a><h1>${isNew ? 'New video' : esc(d.title || '(untitled)')}</h1>
      ${isNew ? '' : `<div>${statusPills(v)} ${v.pools.map((p) => `<span class="pill brand">${esc(p.label)}</span>`).join(' ')}</div>`}</div>
      ${isNew ? '' : `<div class="toolbar">
        <button id="v-preview">Preview</button>
        ${v.archived ? '' : `<button id="v-active">${v.active ? 'Deactivate' : 'Activate'}</button>`}
        <button id="v-archive">${v.archived ? 'Restore from archive' : 'Archive'}</button>
        <button id="v-delete" class="danger">Delete…</button>
      </div>`}</div>
      ${isNew ? '' : deliveryStatus(v)}
      ${!isNew && v.unpublishedChanges && (v.publishedVersion || v.errors.length) ? `<div class="notice warn"><strong>${v.publishedVersion ? 'This draft has unpublished changes.' : 'This video has not been published yet.'}</strong> Students only see published versions.
        ${v.errors.length ? `<ul>${v.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
        <div class="toolbar" style="margin-top:8px">${v.errors.length || !v.publishedVersion ? '' : '<button class="primary" id="v-publish">Review & publish</button>'}${v.publishedVersion ? '<button id="v-discard">Discard draft changes</button>' : ''}</div></div>` : ''}
      <form id="vf" class="card form" autocomplete="off">
        <h2>Video</h2>
        <div class="row"><label>Title<input name="title" value="${esc(d.title)}" maxlength="200" required></label>
          <label>Topic label<select name="topic">${Object.entries(TOPIC_LABEL).map(([k, l]) => `<option value="${k}" ${d.topic === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <span class="help">Labels are for reporting only – they never restrict which month a video can be used in.</span></label></div>
        <div class="row"><div><label>Video file ${d.file ? `<span class="help">current: ${esc(d.originalName || d.file)}${d.duration ? `, ${Math.round(d.duration)} s` : ''}${convertedAlready && c.mode ? ` · ${MODE_LABEL[c.mode] || ''}` : ''}</span>` : ''}</label>
            <input type="file" name="file" accept="video/mp4,video/quicktime,video/webm,video/*">
            <div class="help">MP4 (H.264/AAC) plays best on iPads. Files are stored as uploaded; if one does not play on the iPad, use <em>Convert for iPad</em> below.</div>
            ${c && converting(v) ? `<div class="notice info" id="v-conv" style="margin-top:8px">${conversionText(c)}</div>` : ''}
            ${c?.status === 'failed' ? `<div class="notice bad" style="margin-top:8px"><strong>„${esc(c.originalName || 'The upload')}“ could not be converted.</strong> ${esc(c.error || '')} The current video file is unchanged.</div>` : ''}
            ${d.file ? `<video class="preview" style="margin-top:8px" src="${media('videos', d.file)}" controls playsinline preload="metadata"></video>` : ''}
            ${d.file && !converting(v) ? (!conv.enabled
              ? `<div class="help" style="margin-top:6px">Conversion for iPads is not available on this server: ${esc(conv.reason || '')}</div>`
              : convertedAlready && c.mode !== 'reencode'
                ? `<div class="toolbar" style="margin-top:6px"><button type="button" id="v-convert" data-force="1">Re-encode anyway</button><span class="help">The file already looked iPad-compatible, so it was only repackaged (video unchanged). If it still does not play on the iPad, re-encode it (near-lossless quality).</span></div>`
                : convertedAlready ? ''
                : `<div class="toolbar" style="margin-top:6px"><button type="button" id="v-convert">Convert for iPad</button><span class="help">For a file that does not play on iPads. Changes as little as possible: a file that is already compatible is only repackaged (video unchanged); others (e.g. larger than ${conv.maxLongSide} px, HEVC, 10-bit) are re-encoded at near-lossless quality and scaled down to ${conv.maxLongSide} px if needed. The current file stays in use until it is done; publish afterwards to deliver it.</span></div>`) : ''}</div>
          <div><label>Thumbnail (optional)</label><input type="file" name="thumbnail" accept="image/*">
            ${d.thumb ? `<img src="${media('thumbs', d.thumb)}" alt="" style="max-width:220px;margin-top:8px;border-radius:8px;display:block"><label class="check"><input type="checkbox" name="removeThumbnail"> Remove thumbnail</label>` : ''}</div></div>
        <input type="hidden" name="duration" value="${d.duration || ''}">
        <h2 style="margin-top:12px">Quiz question</h2>
        <p class="help">Exactly one question with three answer options. The correct answer is checked on the server and is never sent to the student app.</p>
        <label>Question<textarea name="question" maxlength="500">${esc(d.question)}</textarea></label>
        ${[0, 1, 2].map((i) => `<div style="display:grid;grid-template-columns:auto 1fr;gap:10px;align-items:center">
          <label class="check" title="Correct answer"><input type="radio" name="correct" value="${i}" ${d.correct === i ? 'checked' : ''}> correct</label>
          <label>Option ${'ABC'[i]}<input name="option${i}" value="${esc(d.options?.[i] || '')}" maxlength="300"></label></div>`).join('')}
        <div class="row"><label>Feedback after a correct answer<textarea name="feedbackCorrect" maxlength="500" placeholder="e.g. Genau! E-Zigaretten enthalten oft Nikotin …">${esc(d.feedbackCorrect)}</textarea></label>
          <label>Feedback after an incorrect answer<textarea name="feedbackIncorrect" maxlength="500" placeholder="e.g. Nicht ganz. Richtig ist: …">${esc(d.feedbackIncorrect)}</textarea></label></div>
        <div id="vf-msg"></div>
        <div class="toolbar"><button class="primary" type="submit">${isNew ? 'Create draft' : 'Save draft'}</button><span id="vf-progress" class="muted"></span></div>
      </form>
      ${isNew ? '' : `<div class="card"><h2>Version history</h2><div class="table-wrap"><table class="t"><thead><tr><th>Version</th><th>Published</th><th>By (role)</th><th>Title</th><th>Correct answer</th></tr></thead><tbody>
        ${v.versions.map((x) => `<tr><td>v${x.version}</td><td>${esc(fmtDT(x.published_at))}</td><td>${esc(x.published_by)} (${esc(x.published_role)})</td><td>${esc(x.data.title)}</td><td>${'ABC'[x.data.correct]}: ${esc(x.data.options[x.data.correct])}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Not published yet.</td></tr>'}
        </tbody></table></div></div>`}`;

    const form = $('#vf');
    let dirty = false;
    form.addEventListener('input', () => { dirty = true; });
    if (c && converting(v)) {
      // Follow the conversion; reload the page when it is done (unless the operator is editing the form).
      const timer = setInterval(async () => {
        const box = $('#v-conv');
        if (!box || !document.body.contains(box)) return clearInterval(timer);
        let cur; try { cur = await api('GET', `/videos/${id}`); } catch { return; }
        if (converting(cur)) { box.innerHTML = conversionText(cur.conversion); return; }
        clearInterval(timer);
        if (!dirty) return H.reload();
        box.className = 'notice ok';
        box.innerHTML = cur.conversion?.status === 'done' ? 'Conversion finished. Save your changes (or reload the page) to see the new video.' : 'Conversion stopped. Reload the page for details.';
      }, 1500);
    }
    if ($('#v-convert')) $('#v-convert').onclick = async () => {
      if (dirty && !(await confirmBox('Unsaved changes', 'Starting the conversion reloads this page, so unsaved changes in the form are lost. Continue?', 'Continue'))) return;
      try { await api('POST', `/videos/${id}/convert`, { force: !!$('#v-convert').dataset.force }); toast('Conversion started.'); H.reload(); } catch (e) { fail(e); }
    };
    form.elements.file.onchange = () => {
      const f = form.elements.file.files[0]; if (!f) return;
      const el = document.createElement('video'); el.preload = 'metadata';
      const done = (dur) => { form.elements.duration.value = Number.isFinite(dur) && dur > 0 ? dur.toFixed(2) : ''; URL.revokeObjectURL(el.src); };
      el.onloadedmetadata = () => {
        if (Number.isFinite(el.duration)) return done(el.duration);
        // Files without a duration header (e.g. some WebM): seeking far ahead makes the browser compute it.
        el.ontimeupdate = () => { el.ontimeupdate = null; done(el.duration); };
        el.currentTime = 1e101;
      };
      el.src = URL.createObjectURL(f);
      if (!form.elements.title.value) form.elements.title.value = f.name.replace(/\.[^.]+$/, '');
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      if (!form.elements.file.files.length) fd.delete('file');
      if (!form.elements.thumbnail.files.length) fd.delete('thumbnail');
      fd.set('removeThumbnail', form.elements.removeThumbnail?.checked ? '1' : '0');
      if (!fd.has('correct')) fd.set('correct', '');
      const btn = form.querySelector('[type=submit]'); btn.disabled = true;
      try {
        const r = await upload(isNew ? 'POST' : 'PUT', isNew ? '/videos' : `/videos/${id}`, fd, (p) => { $('#vf-progress').textContent = `Uploading … ${Math.round(p * 100)} %`; });
        toast('Draft saved.');
        if (isNew) location.hash = `#/video/${r.id}`; else H.reload();
      } catch (err) { $('#vf-msg').innerHTML = errMsg(err); btn.disabled = false; $('#vf-progress').textContent = ''; }
    };
    if (isNew) return;

    const pub = v.published;
    if ($('#v-publish')) $('#v-publish').onclick = () => {
      const changes = [];
      if (!pub) changes.push('First publication.');
      else {
        for (const [k, l] of [['title', 'Title'], ['topic', 'Topic'], ['file', 'Video file'], ['thumb', 'Thumbnail'], ['question', 'Question'], ['feedbackCorrect', 'Feedback (correct)'], ['feedbackIncorrect', 'Feedback (incorrect)']]) if (pub[k] !== d[k]) changes.push(`${l} changed`);
        [0, 1, 2].forEach((i) => { if (pub.options[i] !== d.options[i]) changes.push(`Option ${'ABC'[i]} changed`); });
        if (pub.correct !== d.correct) changes.push(`<strong>Answer key changed: ${'ABC'[pub.correct]} → ${'ABC'[d.correct]}</strong> (answers already submitted keep their original scoring)`);
      }
      modal({ title: 'Publish video', body: `<p>Publishing creates version <strong>v${v.publishedVersion + 1}</strong>. ${v.active ? 'The video is active, so the new version is used immediately.' : 'The video is inactive; activate it to deliver it.'}</p><ul>${changes.map((c) => `<li>${c}</li>`).join('')}</ul>`,
        actions: [{ label: 'Cancel' }, { label: 'Preview first', onClick: () => { previewVideo(d); } }, { label: 'Publish', cls: 'primary', onClick: async () => { await api('POST', `/videos/${id}/publish`); toast('Published.'); H.reload(); } }] });
    };
    if ($('#v-discard')) $('#v-discard').onclick = async () => { if (await confirmBox('Discard draft changes?', 'The draft is reset to the currently published version.', 'Discard', true)) { await api('POST', `/videos/${id}/discard-draft`).catch(fail); H.reload(); } };
    $('#v-preview').onclick = () => previewVideo(d);
    // Shortcuts in the delivery checklist trigger the same actions as the buttons above.
    $$('[data-do]').forEach((b) => b.onclick = () => { const t = $(b.dataset.do); if (t) t.click(); });
    if ($('#v-active')) $('#v-active').onclick = async () => {
      if (v.active && !(await confirmBox('Deactivate video?', 'It will no longer be delivered to participants who have not completed it yet. Recorded answers and points are kept.', 'Deactivate'))) return;
      try { await api('POST', `/videos/${id}/active`, { active: !v.active }); toast(v.active ? 'Deactivated.' : 'Activated.'); H.reload(); } catch (e) { fail(e); }
    };
    $('#v-archive').onclick = async () => {
      if (!v.archived && !(await confirmBox('Archive video?', 'The video is deactivated and removed from all monthly pools. All responses, points and versions are kept for analysis.', 'Archive'))) return;
      await api('POST', `/videos/${id}/archive`, { archived: !v.archived }).catch(fail); H.reload();
    };
    if ($('#v-delete')) $('#v-delete').onclick = async () => {
      if (!v.usage) {
        if (!(await confirmBox('Delete video permanently?', 'This video has never been shown to participants, so it is removed completely with its files and quiz. This cannot be undone.', 'Delete', true))) return;
        try { await api('DELETE', `/videos/${id}`); toast('Deleted.'); location.hash = '#/videos'; } catch (e) { fail(e); }
        return;
      }
      modal({
        title: `Delete video #${v.id}`,
        body: `<div class="notice bad"><strong>This cannot be undone.</strong> „${esc(d.title || '(untitled)')}“ has been shown in ${v.usage} activit${v.usage === 1 ? 'y' : 'ies'}.
            The video file, thumbnail and quiz are removed from the app, from all monthly pools and from every participant’s list of unplayed videos.
            If a participant has started it but not answered the quiz yet, that unfinished activity is cancelled and they can start their next video instead.</div>
          <p class="help">Participants’ data is <strong>kept</strong>: their activities, quiz answers, class points and ratings for this video stay in exports and rankings (marked as deleted).
            To hide the video but keep it restorable, close this and choose <em>Archive</em> instead.</p>
          <div class="form"><label>Reason (logged)<textarea name="reason" maxlength="500" placeholder="e.g. Content error, replaced by a new version"></textarea></label>
          <label><span>Type the video number <span class="mono">${v.id}</span> to confirm</span><input name="confirm" class="mono" maxlength="10" autocomplete="off" inputmode="numeric"></label></div>`,
        actions: [{ label: 'Cancel' }, { label: 'Delete video', cls: 'primary danger', onClick: async (c, root) => {
          const f = formData(root);
          if (f.confirm.trim().replace(/^#/, '') !== String(v.id)) throw new Error('The number you typed does not match.');
          if (!f.reason.trim()) throw new Error('Please enter a reason.');
          await api('DELETE', `/videos/${id}`, { reason: f.reason });
          toast('Video deleted.'); location.hash = '#/videos';
        } }],
      });
    };
  };

  function previewVideo(d) {
    modal({ title: 'Preview (as students see it)', wide: true, body: `<div class="preview-frame">
      <h3 style="margin-top:0">${esc(d.title)}</h3>
      ${d.file ? `<video class="preview" src="${media('videos', d.file)}" controls playsinline></video>` : '<p class="notice warn">No video file.</p>'}
      <p class="help">In the student app the video loops; “Weiter” appears only after one complete playback.</p>
      <h3>Quizfrage</h3><p><strong>${esc(d.question || '(no question)')}</strong></p>
      <div id="pv-opts">${[0, 1, 2].map((i) => `<button class="preview-opt" data-i="${i}">${'ABC'[i]} · ${esc(d.options?.[i] || '')}</button>`).join('')}</div>
      <div id="pv-fb"></div></div>`,
    actions: [{ label: 'Close' }],
    onOpen: (root) => $$('.preview-opt', root).forEach((b) => b.onclick = () => {
      $$('.preview-opt', root).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      const ok = +b.dataset.i === d.correct;
      $('#pv-fb', root).innerHTML = `<div class="notice ${ok ? 'ok' : 'bad'}"><strong>${ok ? '✓ Richtig!' : '✗ Leider nicht richtig.'}</strong> ${esc(ok ? d.feedbackCorrect : d.feedbackIncorrect)}${ok ? '<br>+1 Punkt für deine Klasse!' : ''}</div>
        <p>Wie hat dir das Video gefallen? 👍 Gut · 😐 Geht so · 👎 Nicht gut</p>`;
    }) });
  }

  // ---------- Monthly pools ----------
  pages.pools = async (view) => {
    const [months, { videos }] = await Promise.all([api('GET', '/months'), api('GET', '/videos')]);
    const qp = new URLSearchParams(location.hash.split('?')[1] || '');
    const current = months.filter((m) => !m.archived);
    const sel = current.find((m) => String(m.id) === qp.get('month')) || current[0];
    const topic = qp.get('topic') || '';
    view.innerHTML = `<div class="page-head"><div><h1>Monthly pools</h1><p class="muted">Each month has its own video pool. Both pools may contain smoking, vaping and alcohol videos. Changes apply immediately, also during the pilot: completed videos, answers and points are kept, removed videos are no longer delivered, and newly added videos are inserted at a random position into each participant’s remaining playlist.</p></div>
      <button class="primary" id="add-month">+ Month</button></div>
      <div class="grid cols-2" style="margin-bottom:16px">${current.map((m) => {
    const inPool = m.pool.filter((p) => p.active);
    const byTopic = {}; inPool.forEach((p) => { const v = videos.find((x) => x.id === p.video_id); const t = v?.draft.topic || 'other'; byTopic[t] = (byTopic[t] || 0) + 1; });
    return `<div class="card" style="margin:0;${sel && m.id === sel.id ? 'border-color:var(--brand);box-shadow:0 0 0 2px var(--brand-soft)' : ''}">
        <div class="toolbar"><h2 style="margin:0">${esc(m.label)}</h2><span class="spacer"></span><button class="sm" data-edit-month="${m.id}">Edit</button><a class="btn sm" href="#/pools?month=${m.id}">Select videos</a></div>
        <p class="muted" style="margin:6px 0">${esc(fmtD(m.start_date))} – ${esc(fmtD(m.end_date))}</p>
        <div class="stat" style="border:0;padding:0"><span class="n">${m.deliverable}</span> <span class="l">active videos delivered</span></div>
        <p class="small muted">${inPool.length} in pool${inPool.length !== m.deliverable ? ` (${inPool.length - m.deliverable} not delivered: inactive or unpublished)` : ''} · ${Object.entries(byTopic).map(([t, n]) => `${esc(TOPIC_LABEL[t] || t)}: ${n}`).join(', ') || 'empty'}</p></div>`;
  }).join('') || '<div class="notice info">No months yet. Create “Monat 1” and “Monat 2” with their date ranges.</div>'}</div>
      ${months.some((m) => m.archived) ? `<p class="small muted">Archived: ${months.filter((m) => m.archived).map((m) => `${esc(m.label)} <button class="link" data-edit-month="${m.id}">edit</button>`).join(', ')}</p>` : ''}
      ${sel ? `<div class="card"><div class="toolbar"><h2 style="margin:0">Videos in “${esc(sel.label)}”</h2><span class="spacer"></span>
        <label class="check">Topic <select id="topic-f" style="width:auto"><option value="">All</option>${Object.entries(TOPIC_LABEL).map(([k, l]) => `<option value="${k}" ${topic === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <button class="sm" id="sel-all">Add all shown</button></div>
        <div class="table-wrap" style="margin-top:12px"><table class="t"><thead><tr><th>In pool</th><th>Title</th><th>Topic</th><th>Status</th><th>Other pools</th></tr></thead><tbody>
        ${videos.filter((v) => !v.archived && (!topic || v.draft.topic === topic)).map((v) => {
    const row = sel.pool.find((p) => p.video_id === v.id && p.active);
    const delivered = row && v.active && v.publishedVersion;
    return `<tr><td><label class="check"><input type="checkbox" data-vid="${v.id}" ${row ? 'checked' : ''} aria-label="In pool: ${esc(v.draft.title)}"> ${row ? (delivered ? '<span class="pill ok">delivered</span>' : '<span class="pill warn">not delivered</span>') : ''}</label></td>
            <td><a href="#/video/${v.id}">${esc(v.published?.title || v.draft.title || '(untitled)')}</a></td><td>${esc(TOPIC_LABEL[v.draft.topic])}</td><td>${statusPills(v)}</td>
            <td>${v.pools.filter((p) => p.id !== sel.id).map((p) => `<span class="pill brand">${esc(p.label)}</span>`).join(' ')}</td></tr>`;
  }).join('') || '<tr><td colspan="5" class="muted">No videos. Upload videos under Videos & quizzes first.</td></tr>'}
        </tbody></table></div></div>` : ''}`;

    const monthForm = (m = { label: '', start_date: '', end_date: '' }) => `<div class="form"><label>Label (shown to students)<input name="label" value="${esc(m.label)}" placeholder="e.g. Monat 1"></label>
      <div class="row"><label>First day<input type="date" name="startDate" value="${esc(m.start_date || '')}"></label><label>Last day<input type="date" name="endDate" value="${esc(m.end_date || '')}"></label></div></div>`;
    $('#add-month').onclick = () => modal({ title: 'New month', body: monthForm(), actions: [{ label: 'Cancel' }, { label: 'Create', cls: 'primary', onClick: async (c, root) => { await api('POST', '/months', formData(root)); toast('Created.'); H.reload(); } }] });
    $$('[data-edit-month]').forEach((b) => b.onclick = () => {
      const m = months.find((x) => x.id === +b.dataset.editMonth);
      modal({ title: 'Edit month', body: monthForm(m), actions: [
        { label: m.archived ? 'Restore' : 'Archive', start: true, onClick: async () => { await api('PUT', `/months/${m.id}`, { archived: !m.archived }); H.reload(); } },
        { label: 'Cancel' }, { label: 'Save', cls: 'primary', onClick: async (c, root) => { await api('PUT', `/months/${m.id}`, formData(root)); toast('Saved.'); H.reload(); } }] });
    });
    if (!sel) return;
    $('#topic-f').onchange = (e) => { location.hash = `#/pools?month=${sel.id}${e.target.value ? '&topic=' + e.target.value : ''}`; };
    $$('[data-vid]').forEach((cb) => cb.onchange = async () => {
      const inPool = cb.checked;
      if (!inPool && !(await confirmBox('Remove from pool?', 'Participants who have not completed this video will no longer receive it in this month. Completed activities, answers and points are kept.', 'Remove'))) { cb.checked = true; return; }
      try { await api('POST', `/months/${sel.id}/pool`, { videoId: +cb.dataset.vid, inPool }); toast(inPool ? 'Added to pool.' : 'Removed from pool.'); H.reload(); }
      catch (e) { fail(e); cb.checked = !inPool; }
    });
    $('#sel-all').onclick = async () => {
      const ids = $$('[data-vid]').filter((cb) => !cb.checked).map((cb) => +cb.dataset.vid);
      if (!ids.length) return toast('All shown videos are already in the pool.');
      if (!(await confirmBox('Add videos?', `Add ${ids.length} video(s) to “${esc(sel.label)}”?`, 'Add'))) return;
      await api('POST', `/months/${sel.id}/pool`, { videoIds: ids, inPool: true }).catch(fail); H.reload();
    };
  };

  // ---------- Calendar & delivery ----------
  pages.calendar = async (view) => {
    const c = await api('GET', '/calendar');
    const s = c.settings;
    const qp = new URLSearchParams(location.hash.split('?')[1] || '');
    const schoolId = qp.get('school') || c.schools[0]?.id;
    view.innerHTML = `<div class="page-head"><div><h1>Calendar & delivery</h1><p class="muted">Intervention participants can start at most one new video activity per active school day. These settings take effect immediately.</p></div></div>
      <form id="cf" class="card form"><h2>Pilot & delivery rules</h2>
        <div class="row"><label>Pilot start<input type="date" name="pilotStart" value="${esc(s.pilotStart || '')}"></label>
          <label>Pilot end<input type="date" name="pilotEnd" value="${esc(s.pilotEnd || '')}"></label>
          <label>Time zone<input name="timezone" value="${esc(s.timezone)}"><span class="help">Day boundaries and the daily limit use this zone.</span></label></div>
        <fieldset style="border:1px solid var(--line);border-radius:8px;padding:10px 14px"><legend><strong>Missed school days</strong></legend>
          <label class="check"><input type="radio" name="missedDays" value="catch_up" ${s.missedDays !== 'skip' ? 'checked' : ''}> Make available later – the participant continues with the next video in their order (still max. one per day)</label>
          <label class="check"><input type="radio" name="missedDays" value="skip" ${s.missedDays === 'skip' ? 'checked' : ''}> Skip – one playlist slot per school day; videos of missed days are skipped and not delivered later</label></fieldset>
        <label class="check"><input type="checkbox" name="resumeDuringPauses" ${s.resumeDuringPauses ? 'checked' : ''}> Allow an interrupted (unfinished) activity to be resumed on non-school days and during pauses</label>
        <div class="toolbar"><button class="primary">Save rules</button></div></form>
      <div class="grid cols-2">
        <div class="card"><div class="toolbar"><h2 style="margin:0">Holidays & pauses</h2><span class="spacer"></span><button class="sm" id="add-pause">+ Pause</button></div>
          <div class="table-wrap" style="margin-top:10px"><table class="t"><thead><tr><th>Dates</th><th>Applies to</th><th>Label</th><th></th></tr></thead><tbody>
          ${c.pauses.map((p) => `<tr><td>${esc(fmtD(p.start_date))} – ${esc(fmtD(p.end_date))}</td><td>${esc(p.school || 'All schools')}</td><td>${esc(p.label || '')}</td><td class="num"><button class="sm danger" data-del-pause="${p.id}">Remove</button></td></tr>`).join('') || '<tr><td colspan="4" class="muted">None.</td></tr>'}
          </tbody></table></div>
          <p class="help" style="margin-top:8px">Regular school weekdays are set per school under Schools & classes.</p></div>
        <div class="card"><div class="toolbar"><h2 style="margin:0">Calendar check</h2><span class="spacer"></span>
          <select id="cal-school" style="width:auto">${c.schools.map((x) => `<option value="${x.id}" ${String(x.id) === String(schoolId) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
          <div id="cal-days" style="margin-top:10px"><p class="muted">${c.schools.length ? 'Loading …' : 'Add a school first.'}</p></div></div></div>`;
    $('#cf').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('PUT', '/calendar/settings', formData($('#cf'))); toast('Saved.'); H.reload(); } catch (err) { fail(err); }
    };
    $('#add-pause').onclick = () => modal({ title: 'New holiday / pause', body: `<div class="form"><label>Label<input name="label" placeholder="e.g. Weihnachtsferien"></label>
      <div class="row"><label>From<input type="date" name="startDate"></label><label>To (inclusive)<input type="date" name="endDate"></label></div>
      <label>Applies to<select name="schoolId"><option value="">All schools</option>${c.schools.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></label></div>`,
    actions: [{ label: 'Cancel' }, { label: 'Add', cls: 'primary', onClick: async (x, root) => { await api('POST', '/pauses', formData(root)); toast('Added.'); H.reload(); } }] });
    $$('[data-del-pause]').forEach((b) => b.onclick = async () => { if (await confirmBox('Remove pause?', 'The days become regular school days again (if they fall on school weekdays).', 'Remove')) { await api('DELETE', `/pauses/${b.dataset.delPause}`).catch(fail); H.reload(); } });
    if (!c.schools.length) return;
    $('#cal-school').onchange = (e) => { location.hash = '#/calendar?school=' + e.target.value; };
    const r = await api('GET', `/calendar/days?school=${schoolId}`);
    const REASON = { before_pilot: 'before pilot', after_pilot: 'after pilot', no_school_day: 'no school', pause: 'pause', no_month: 'no pool' };
    const pad = r.days.length ? r.days[0].weekday - 1 : 0;
    $('#cal-days').innerHTML = `<p class="small"><strong>${r.activeDays}</strong> active school days in total. <span class="pill ok">active</span> <span class="pill warn">pause</span> <span class="pill">inactive</span></p>
      <div class="cal">${WEEKDAYS.map((w) => `<div class="h">${w}</div>`).join('')}${'<div></div>'.repeat(pad)}
      ${r.days.map((d) => `<div class="d ${d.active ? 'on' : d.reason === 'pause' ? 'pause' : 'off'}" title="${esc(d.date)} ${esc(d.active ? d.month : REASON[d.reason] || '')} ${esc(d.label || '')}">
        <b>${+d.date.slice(8)}.${+d.date.slice(5, 7)}.</b>${d.active ? esc(d.month) : esc(d.label || REASON[d.reason] || '')}</div>`).join('')}</div>`;
  };
})(window.HDM);
