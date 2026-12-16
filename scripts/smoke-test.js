'use strict';
/* End-to-end API test against a throw-away database. Usage: npm test */
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');

const DATA_DIR = fs.mkdtempSync(path.join(process.env.TEST_TMP || os.tmpdir(), 'hdm-test-'));
process.env.DATA_DIR = DATA_DIR;
process.env.ADMIN_PASSWORD = 'test-password-123';
const app = require('../server/index');
const { localDate } = require('../server/calendar');
const media = require('../server/media');
const { spawnSync } = require('child_process');

let base; let adminCookie = '';
const today = localDate(new Date(), 'Europe/Berlin');
const addDays = (ds, n) => { const d = new Date(ds + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, url, body, { token, admin, form } = {}) {
  const headers = {};
  if (admin) { headers.cookie = adminCookie; headers['x-hdm'] = '1'; }
  if (token) headers['x-device-token'] = token;
  if (body && !form) headers['content-type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body ? (form ? body : JSON.stringify(body)) : undefined });
  const sc = res.headers.get('set-cookie');
  if (admin && sc && sc.startsWith('hdm_staff=')) adminCookie = sc.split(';')[0];
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}
const A = (m, u, b, o = {}) => req(m, '/api/a' + u, b, { ...o, admin: true });
const S = (m, u, b, token) => req(m, '/api/s' + u, b, { token });
let passed = 0;
async function step(name, fn) { await fn(); passed++; console.log('  ✓ ' + name); }

// Real test clips (made with the same ffmpeg the server uses), so uploads go through the actual conversion.
function makeClip(name, size, seconds, fps = 24) {
  const out = path.join(DATA_DIR, name);
  const r = spawnSync(media.FFMPEG(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=${fps}:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=duration=${seconds}`, '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out]);
  assert.equal(r.status, 0, String(r.stderr));
  return out;
}
const probe = (file) => {
  const t = spawnSync(media.FFMPEG(), ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr;
  const v = t.match(/Video: (\w+)[^\n]*?, (\d+)x(\d+)[^\n]*?, ([\d.]+) fps/);
  return { codec: v[1], width: Number(v[2]), height: Number(v[3]), fps: Number(v[4]) };
};
let SMALL_CLIP;
const clipBlob = (file, type = 'video/mp4') => new Blob([fs.readFileSync(file)], { type });
async function waitConverted(id, { timeout = 60e3 } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = (await A('GET', `/videos/${id}`)).data;
    if (!['queued', 'running'].includes(v.conversion?.status)) return v;
    if (Date.now() - t0 > timeout) throw new Error(`conversion of video ${id} timed out`);
    await sleep(100);
  }
}

async function makeVideo(title, correct = 1) {
  const fd = new FormData();
  fd.set('title', title); fd.set('topic', 'vaping'); fd.set('duration', '1.5');
  fd.set('question', `Frage zu ${title}?`); fd.set('option0', 'A'); fd.set('option1', 'B'); fd.set('option2', 'C'); fd.set('correct', String(correct));
  fd.set('feedbackCorrect', 'Super!'); fd.set('feedbackIncorrect', 'Schade.');
  fd.set('file', clipBlob(SMALL_CLIP), `${title}.mp4`);
  const r = await A('POST', '/videos', fd, { form: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await A('POST', `/videos/${r.data.id}/publish`)).status, 200);
  assert.equal((await A('POST', `/videos/${r.data.id}/active`, { active: true })).status, 200);
  return r.data.id;
}

async function main() {
  const server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  console.log(`Testing against ${base} (data in ${DATA_DIR}), local date ${today}`);
  assert.ok(media.info().enabled, `video conversion must be available for the tests: ${media.info().reason}`);
  SMALL_CLIP = makeClip('small.mp4', '320x240', 1.5);
  let school; let cls; let ctlCls; let month; let vids; let groups;
  let tokA; let pidA; let actA;

  await step('operator login & role protection', async () => {
    assert.equal((await A('GET', '/me')).status, 401);
    assert.equal((await A('POST', '/login', { username: 'admin', password: 'wrong' })).status, 401);
    assert.equal((await A('POST', '/login', { username: 'admin', password: 'test-password-123' })).status, 200);
    assert.equal((await A('GET', '/me')).data.role, 'admin');
    const noCsrf = await req('POST', '/api/a/schools', { name: 'X' }, { token: null, admin: false });
    assert.equal(noCsrf.status, 401);
  });

  await step('schools, classes, groups, calendar, months', async () => {
    groups = (await A('GET', '/groups')).data;
    const control = groups.find((g) => g.kind === 'control');
    school = (await A('POST', '/schools', { name: 'Testschule', weekdays: '1,2,3,4,5,6,7' })).data.id;
    cls = (await A('POST', '/classes', { schoolId: school, name: '7a' })).data.id;
    ctlCls = (await A('POST', '/classes', { schoolId: school, name: '7b', groupId: control.id })).data.id;
    assert.equal((await A('POST', '/classes', { schoolId: school, name: '7A' })).status, 409);
    assert.equal((await A('PUT', '/calendar/settings', { pilotStart: addDays(today, -10), pilotEnd: addDays(today, 50), timezone: 'Europe/Berlin', missedDays: 'catch_up' })).status, 200);
    month = (await A('POST', '/months', { label: 'Monat 1', startDate: addDays(today, -10), endDate: addDays(today, 20) })).data.id;
    assert.equal((await A('POST', '/months', { label: 'Overlap', startDate: today, endDate: addDays(today, 3) })).status, 409);
    await A('POST', '/months', { label: 'Monat 2', startDate: addDays(today, 21), endDate: addDays(today, 50) });
  });

  await step('videos: draft, publish, versions, pool', async () => {
    vids = [await makeVideo('V1'), await makeVideo('V2'), await makeVideo('V3')];
    const r = await A('POST', `/months/${month}/pool`, { videoIds: vids, inPool: true });
    assert.equal(r.data.changed, 3);
    const v = (await A('GET', `/videos/${vids[0]}`)).data;
    assert.equal(v.publishedVersion, 1); assert.equal(v.unpublishedChanges, false);
    assert.equal((await A('POST', `/videos/${vids[0]}/publish`)).status, 400, 'no changes → no new version');
  });

  await step('video conversion: on request only, copy if compatible, re-encode otherwise, publish blocked meanwhile', async () => {
    const files = (v) => path.join(DATA_DIR, 'uploads', 'videos', v.draft.file);
    const { createHash } = require('crypto');
    const videoHash = (f) => createHash('sha1').update(spawnSync(media.FFMPEG(), ['-v', 'error', '-i', f, '-map', '0:v:0', '-c', 'copy', '-f', 'h264', '-'], { maxBuffer: 1e9 }).stdout).digest('hex');
    // Uploads are stored unchanged.
    const big = makeClip('big.mov', '3840x2880', 1, 120);
    const fd = new FormData();
    fd.set('title', 'Konvertierung'); fd.set('topic', 'other'); fd.set('duration', '1');
    fd.set('question', 'Q?'); fd.set('option0', 'A'); fd.set('option1', 'B'); fd.set('option2', 'C'); fd.set('correct', '0');
    fd.set('file', clipBlob(big, 'video/quicktime'), 'Lügendetektor.mov');
    const id = (await A('POST', '/videos', fd, { form: true })).data.id;
    let v = (await A('GET', `/videos/${id}`)).data;
    assert.equal(v.conversion, null, 'no automatic conversion');
    assert.equal(v.draft.originalName, 'Lügendetektor.mov', 'UTF-8 file name kept');
    assert.match(v.draft.file, /\.mov$/);
    assert.equal(fs.readFileSync(files(v)).equals(fs.readFileSync(big)), true, 'stored as uploaded');
    const uploaded = v.draft.file;
    // Convert: oversized → re-encoded; the draft keeps its file and cannot be published until done.
    media.setPaused(true);
    assert.equal((await A('POST', `/videos/${id}/convert`)).status, 200);
    assert.equal((await A('POST', `/videos/${id}/convert`)).status, 409, 'one at a time');
    v = (await A('GET', `/videos/${id}`)).data;
    assert.equal(v.conversion.status, 'queued');
    assert.equal(v.draft.file, uploaded);
    assert.ok(v.errors.some((e) => /being converted/.test(e)));
    assert.equal((await A('POST', `/videos/${id}/publish`)).status, 400, 'publish blocked while converting');
    media.setPaused(false);
    v = await waitConverted(id);
    assert.equal(v.conversion.status, 'done', JSON.stringify(v.conversion));
    assert.equal(v.conversion.mode, 'reencode');
    assert.match(v.draft.file, /^[0-9a-f]{24}\.mp4$/);
    assert.ok(Math.abs(v.draft.duration - 1) < 0.1, `duration ${v.draft.duration}`);
    const out = probe(files(v));
    assert.deepEqual([out.codec, out.width, out.height, out.fps], ['h264', 2560, 1920, 60], JSON.stringify(out));
    assert.ok(fs.existsSync(path.join(DATA_DIR, 'uploads', 'videos', uploaded)), 'original file kept');
    assert.equal(fs.readdirSync(media.INCOMING_DIR).length, 0, 'queue folder cleaned up');
    assert.ok((await A('GET', '/audit?entity=video')).data.some((x) => x.entity_id === String(id) && x.action === 'video_converted'));
    assert.equal((await A('POST', `/videos/${id}/publish`)).status, 200);
    // Compatible file: only repackaged, video stream bit for bit; "re-encode anyway" forces a re-encode.
    const fd2 = new FormData(); fd2.set('file', clipBlob(SMALL_CLIP), 'klein.mp4'); fd2.set('duration', '1.5');
    assert.equal((await A('PUT', `/videos/${id}`, fd2, { form: true })).status, 200);
    assert.equal((await A('POST', `/videos/${id}/convert`)).status, 200);
    v = await waitConverted(id);
    assert.equal(v.conversion.mode, 'copy');
    assert.equal(videoHash(files(v)), videoHash(SMALL_CLIP), 'video stream unchanged');
    assert.equal((await A('POST', `/videos/${id}/convert`, { force: true })).status, 200);
    v = await waitConverted(id);
    assert.equal(v.conversion.mode, 'reencode');
    assert.notEqual(videoHash(files(v)), videoHash(SMALL_CLIP));
    // Broken file: conversion fails, the file stays.
    const fd3 = new FormData(); fd3.set('file', new Blob([Buffer.from('not a video')], { type: 'video/mp4' }), 'kaputt.mp4');
    assert.equal((await A('PUT', `/videos/${id}`, fd3, { form: true })).status, 200);
    const broken = (await A('GET', `/videos/${id}`)).data.draft.file;
    assert.equal((await A('POST', `/videos/${id}/convert`)).status, 200);
    v = await waitConverted(id);
    assert.equal(v.conversion.status, 'failed');
    assert.ok(v.conversion.error, 'error message shown');
    assert.equal(v.draft.file, broken, 'file kept');
    assert.ok((await A('GET', '/audit?entity=video')).data.some((x) => x.action === 'video_conversion_failed'));
    // A new upload cancels a pending conversion of the previous file.
    assert.equal((await A('PUT', `/videos/${id}`, fd2, { form: true })).status, 200);
    media.setPaused(true);
    assert.equal((await A('POST', `/videos/${id}/convert`)).status, 200);
    assert.equal((await A('PUT', `/videos/${id}`, fd2, { form: true })).status, 200);
    const newest = (await A('GET', `/videos/${id}`)).data;
    assert.equal(newest.conversion.status, 'cancelled');
    media.setPaused(false);
    await sleep(300);
    assert.equal((await A('GET', `/videos/${id}`)).data.draft.file, newest.draft.file, 'new upload kept');
    // Deleting a video cancels its pending conversion.
    media.setPaused(true);
    assert.equal((await A('POST', `/videos/${id}/convert`)).status, 200);
    assert.equal((await A('DELETE', `/videos/${id}`)).status, 200);
    media.setPaused(false);
    await sleep(300);
    assert.equal(fs.readdirSync(media.INCOMING_DIR).length, 0, 'cancelled conversion removed');
  });

  await step('student entry: schools → classes filtered by school', async () => {
    const s = (await S('GET', '/schools')).data;
    assert.deepEqual(s.map((x) => x.name), ['Testschule']);
    const c = (await S('GET', `/schools/${school}/classes`)).data;
    assert.equal(c.length, 2);
  });

  await step('registration: validation, case-insensitive codes, leading zeros, conflicts', async () => {
    assert.equal((await S('POST', '/register', { schoolId: school, classId: cls, code: '12345', mode: 'new' })).status, 400);
    assert.equal((await S('POST', '/register', { schoolId: school, classId: cls, code: 'ab-123', mode: 'new' })).status, 400);
    const r = await S('POST', '/register', { schoolId: school, classId: cls, code: '0ab12c', mode: 'new' });
    assert.equal(r.status, 200); tokA = r.data.token;
    const dup = await S('POST', '/register', { schoolId: school, classId: cls, code: '0AB12C', mode: 'new' });
    assert.equal(dup.status, 409); assert.equal(dup.data.error, 'conflict');
    const nf = await S('POST', '/register', { schoolId: school, classId: cls, code: 'ZZZ999', mode: 'returning' });
    assert.equal(nf.status, 404);
    // Same code in another class is a different participant (never merged).
    const other = await S('POST', '/register', { schoolId: school, classId: ctlCls, code: '0AB12C', mode: 'new' });
    assert.equal(other.status, 200);
    const st = (await S('GET', '/state', null, tokA)).data;
    assert.equal(st.participant.code, '0AB12C');
    assert.equal(st.next.kind, 'video');
    pidA = (await A('GET', '/participants?q=0AB12C')).data.find((p) => p.class_id === cls).id;
  });

  await step('video activity: unlock only after plausible full playback; quiz hides answer key', async () => {
    const a = (await S('POST', '/activity/start', null, tokA)).data.activity;
    actA = a.id;
    assert.equal(a.step, 'video'); assert.equal(a.unlocked, false);
    assert.equal((await S('POST', `/activity/${a.id}/next`, null, tokA)).status, 409);
    await S('POST', `/activity/${a.id}/event`, { type: 'play_start' }, tokA);
    const tooFast = await S('POST', `/activity/${a.id}/event`, { type: 'full_playback', deltaSeconds: 1.5 }, tokA);
    assert.equal(tooFast.status, 409, 'seeking to the end must not unlock');
    await sleep(1400);
    const ok = await S('POST', `/activity/${a.id}/event`, { type: 'full_playback', deltaSeconds: 1.5 }, tokA);
    assert.equal(ok.data.unlocked, true);
    // Resume after interruption returns the same unfinished activity.
    const again = (await S('POST', '/activity/start', null, tokA)).data.activity;
    assert.equal(again.id, a.id); assert.equal(again.unlocked, true);
    const q = (await S('POST', `/activity/${a.id}/next`, null, tokA)).data.activity;
    assert.equal(q.step, 'quiz'); assert.equal(q.quiz.options.length, 3);
    assert.ok(!JSON.stringify(q).includes('"correct"'), 'answer key must not reach the student app');
  });

  await step('quiz scoring is server-side and idempotent; one rating only', async () => {
    const r1 = (await S('POST', `/activity/${actA}/answer`, { optionIndex: 1 }, tokA)).data.activity;
    assert.equal(r1.result.correct, true); assert.equal(r1.result.points, 1); assert.equal(r1.result.feedback, 'Super!');
    const r2 = (await S('POST', `/activity/${actA}/answer`, { optionIndex: 0 }, tokA)).data.activity;
    assert.equal(r2.result.correct, true, 'resubmission returns stored result');
    assert.equal((await S('POST', `/activity/${actA}/rating`, { rating: 'up' }, tokA)).data.alreadyRated, false);
    assert.equal((await S('POST', `/activity/${actA}/rating`, { rating: 'down' }, tokA)).data.alreadyRated, true);
    const pts = (await A('GET', '/participants?q=0AB12C')).data.find((p) => p.id === pidA).points;
    assert.equal(pts, 1);
  });

  await step('one new activity per school day (device-independent)', async () => {
    const st = (await S('GET', '/state', null, tokA)).data;
    assert.equal(st.next.kind, 'done_today');
    assert.ok(st.next.nextDate > today);
    // "New device": sign in again as returning participant.
    const r = await S('POST', '/register', { schoolId: school, classId: cls, code: '0ab12c', mode: 'returning' });
    assert.equal(r.status, 200);
    assert.equal((await S('POST', '/activity/start', null, r.data.token)).status, 409);
  });

  await step('control group: no videos, also via direct API calls', async () => {
    const tokC = (await S('POST', '/register', { schoolId: school, classId: ctlCls, code: 'CTRL01', mode: 'new' })).data.token;
    const st = (await S('GET', '/state', null, tokC)).data;
    assert.equal(st.participant.intervention, false); assert.equal(st.next.reason, 'control'); assert.equal(st.showRanking, false);
    assert.equal((await S('POST', '/activity/start', null, tokC)).status, 403);
    assert.equal((await S('POST', `/activity/${actA}/next`, null, tokC)).status, 404);
    assert.equal((await S('GET', '/ranking', null, tokC)).status, 403);
  });

  let tokB; let qid; let aid;
  await step('questionnaires: builder validation, versioning, required administration blocks video', async () => {
    tokB = (await S('POST', '/register', { schoolId: school, classId: cls, code: 'BBB222', mode: 'new' })).data.token;
    qid = (await A('POST', '/questionnaires', { title: 'Einstellungen' })).data.id;
    const bad = { title: 'Einstellungen', questions: [{ id: 'qa', code: 'A1', text: 'x', type: 'scale5', options: [{ label: 'a', code: '1', value: 1 }] }] };
    assert.ok((await A('PUT', `/questionnaires/${qid}/draft`, { config: bad })).data.errors.length > 0);
    assert.equal((await A('POST', `/questionnaires/${qid}/publish`)).status, 400);
    const scale = ['1', '2', '3', '4', '5'].map((c, i) => ({ label: `L${c}`, code: c, value: 5 - i }));
    const cfg = { title: 'Einstellungen', instructions: 'Bitte ehrlich antworten.', partialSave: true,
      questions: [
        { id: 'qa', code: 'A1', text: 'Frage A', type: 'scale5', required: true, options: scale },
        { id: 'qb', code: 'A2', text: 'Frage B', type: 'single', required: false, options: [{ label: 'Ja', code: 'J', value: 10 }, { label: 'Nein', code: 'N', value: 0 }, { label: 'Weiß nicht', code: '99', value: null }] },
      ],
      scoring: { method: 'sum', questionIds: ['qa', 'qb'], missing: 'ignore', prorate: false } };
    const saved = await A('PUT', `/questionnaires/${qid}/draft`, { config: cfg });
    assert.deepEqual(saved.data.errors, []);
    const sp = (await A('POST', '/questionnaires/score-preview', { config: cfg, answers: { qa: 0, qb: 0 } })).data;
    assert.equal(sp.score, 15);
    assert.equal((await A('POST', `/questionnaires/${qid}/active`, { active: true })).status, 400, 'must publish first');
    assert.equal((await A('POST', `/questionnaires/${qid}/publish`)).data.version, 1);
    await A('POST', `/questionnaires/${qid}/active`, { active: true });
    aid = (await A('POST', '/administrations', { questionnaireId: qid, label: 'Pre', active: true, required: true, sort: 1 })).data.id;
    const st = (await S('GET', '/state', null, tokB)).data;
    assert.equal(st.next.kind, 'questionnaire'); assert.equal(st.next.administrationId, aid);
    assert.equal((await S('POST', '/activity/start', null, tokB)).status, 409);
  });

  await step('questionnaire: partial save → interrupted, required check, scoring, no duplicates', async () => {
    const q = (await S('POST', `/questionnaires/${aid}/start`, null, tokB)).data;
    assert.equal(q.questions.length, 2);
    assert.ok(!JSON.stringify(q).includes('"value"'), 'scoring values are not sent to students');
    await S('POST', `/questionnaires/${aid}/answer`, { questionId: 'qb', optionIndex: 2 }, tokB);
    // Publish v2 meanwhile: the started response set keeps v1 because it has answers.
    const cfg2 = (await A('GET', `/questionnaires/${qid}`)).data.draft; cfg2.questions[0].text = 'Frage A (neu)';
    await A('PUT', `/questionnaires/${qid}/draft`, { config: cfg2 });
    assert.equal((await A('POST', `/questionnaires/${qid}/publish`)).data.version, 2);
    const resumed = (await S('POST', `/questionnaires/${aid}/start`, null, tokB)).data;
    assert.equal(resumed.answers.qb, 2); assert.equal(resumed.questions[0].text, 'Frage A');
    assert.equal((await S('POST', `/questionnaires/${aid}/submit`, { answers: { qb: 2 } }, tokB)).status, 400);
    assert.equal((await S('POST', `/questionnaires/${aid}/submit`, { answers: { qa: 1, qb: 2 } }, tokB)).status, 200);
    assert.equal((await S('POST', `/questionnaires/${aid}/submit`, { answers: { qa: 0, qb: 0 } }, tokB)).data.alreadySubmitted, true);
    const st = (await S('GET', '/state', null, tokB)).data;
    assert.equal(st.next.kind, 'video'); assert.equal(st.questionnaires.length, 0);
  });

  await step('pool change mid-pilot: new video inserted into remaining playlist only', async () => {
    const before = require('../server/db').db.prepare('SELECT video_id, position, status FROM playlist_items WHERE participant_id = ? ORDER BY position').all(pidA);
    const v4 = await makeVideo('V4');
    await A('POST', `/months/${month}/pool`, { videoId: v4, inPool: true });
    await A('POST', `/months/${month}/pool`, { videoId: vids[2], inPool: false });
    // Pool additions are inserted into existing playlists immediately (no participant access needed).
    const after = require('../server/db').db.prepare('SELECT video_id, position, status FROM playlist_items WHERE participant_id = ? ORDER BY position').all(pidA);
    assert.equal(after.length, before.length + 1);
    const done = after.find((x) => x.status === 'done');
    const ins = after.find((x) => x.video_id === v4);
    assert.ok(ins.position > done.position, 'new video comes after completed ones');
    const keptOrder = after.filter((x) => x.video_id !== v4).map((x) => x.video_id);
    assert.deepEqual(keptOrder, before.map((x) => x.video_id), 'existing order unchanged');
  });

  await step('ranking: per-participant needs denominators; preview → publish; students see it', async () => {
    assert.equal((await A('PUT', '/ranking/draft', { method: 'per_participant' })).status, 200);
    assert.equal((await A('POST', '/ranking/publish')).status, 400);
    await A('PUT', '/ranking/draft', { method: 'per_participant', denominators: { [cls]: 20 } });
    const rk = (await A('GET', '/ranking')).data;
    const row = rk.preview.rows.find((r) => r.classId === cls);
    assert.equal(row.points, 1); assert.equal(row.denominator, 20); assert.equal(row.score, 0.05); assert.equal(row.rank, 1);
    assert.ok(!rk.preview.rows.some((r) => r.classId === ctlCls), 'control classes do not compete');
    assert.equal((await A('POST', '/ranking/publish')).status, 200);
    const sr = (await S('GET', '/ranking', null, tokA)).data;
    assert.equal(sr.published, true); assert.equal(sr.rows.find((r) => r.own).points, 1);
  });

  await step('operator corrections: duplicate refused, reassignment logged, points follow', async () => {
    const pB = (await A('GET', '/participants?q=BBB222')).data[0].id;
    const clash = await A('PUT', `/participants/${pB}`, { schoolId: school, classId: cls, code: '0AB12C', reason: 'test' });
    assert.equal(clash.status, 409);
    assert.equal((await A('PUT', `/participants/${pidA}`, { schoolId: school, classId: cls, code: '0AB12D' })).status, 400, 'reason required');
    assert.equal((await A('PUT', `/participants/${pidA}`, { schoolId: school, classId: cls, code: '0AB12D', reason: 'typo' })).status, 200);
    const st = (await S('GET', '/state', null, tokA)).data;
    assert.equal(st.participant.code, '0AB12D', 'device keeps working after correction');
    const det = (await A('GET', `/participants/${pidA}`)).data;
    assert.ok(det.history.some((h) => h.change === 'reassigned' && h.old_code === '0AB12C' && h.role === 'admin'));
  });

  await step('logout keeps data; re-entry resumes the same record', async () => {
    assert.equal((await S('POST', '/logout', null, tokA)).status, 200);
    assert.equal((await S('GET', '/state', null, tokA)).status, 401);
    const r = await S('POST', '/register', { schoolId: school, classId: cls, code: '0ab12d', mode: 'returning' });
    const st = (await S('GET', '/state', null, r.data.token)).data;
    assert.equal(st.next.kind, 'questionnaire', 'pending required questionnaire comes first');
    const rec = (await A('GET', '/participants?q=0AB12D')).data;
    assert.equal(rec.length, 1); assert.equal(rec[0].id, pidA); assert.equal(rec[0].completed, 1);
  });

  await step('archiving used content (deleting it needs a reason)', async () => {
    const used = require('../server/db').db.prepare('SELECT video_id FROM activities WHERE id = ?').get(actA).video_id;
    assert.equal((await A('DELETE', `/videos/${used}`)).status, 400, 'delivered video: deleting needs a reason');
    assert.equal((await A('POST', `/videos/${used}/archive`, { archived: true })).status, 200);
    assert.equal((await A('DELETE', `/questionnaires/${qid}`)).status, 409);
    assert.equal((await A('DELETE', `/classes/${cls}`)).status, 409);
  });

  await step('exports: CSV files, filters, ZIP and data dictionary; preview excluded', async () => {
    await A('POST', '/preview', { classId: cls });
    const acts = await A('GET', '/export/activities.csv');
    const text = acts.data.toString('utf8');
    assert.ok(text.startsWith('﻿participant_id,pseudonym_code'));
    assert.equal(text.trim().split('\r\n').length, 2, 'one completed activity + header');
    assert.ok(!text.includes('PREVIEW-'));
    const resp = (await A('GET', `/export/questionnaire_responses.csv?administration=${aid}`)).data.toString('utf8');
    assert.ok(resp.includes(',1,A1,') || resp.includes('A1'), 'question codes exported');
    assert.ok(resp.includes(',99,'), 'response codes exported');
    const scores = (await A('GET', '/export/questionnaire_scores.csv')).data.toString('utf8');
    assert.ok(scores.split('\r\n')[1].includes(',4,'), 'score 4 = value 4 (qa option 2) + missing value (qb "weiß nicht")');
    const zip = await A('GET', '/export/all.zip?school=' + school);
    assert.equal(zip.headers.get('content-type'), 'application/zip');
    assert.equal(zip.data.readUInt32LE(0), 0x04034b50);
    fs.writeFileSync(path.join(DATA_DIR, 'export.zip'), zip.data);
    const empty = (await A('GET', `/export/activities.csv?from=${addDays(today, 1)}`)).data.toString('utf8');
    assert.equal(empty.trim().split('\r\n').length, 1, 'date filter');
  });

  await step('class participant limit: full classes refuse new registrations only', async () => {
    assert.equal((await A('POST', '/classes', { schoolId: school, name: '8x', maxParticipants: 0 })).status, 400);
    const c8 = (await A('POST', '/classes', { schoolId: school, name: '8a', maxParticipants: 1 })).data.id;
    const listed = () => S('GET', `/schools/${school}/classes`).then((r) => r.data.find((c) => c.id === c8));
    assert.equal((await listed()).full, false);
    assert.equal((await S('POST', '/register', { schoolId: school, classId: c8, code: 'CAP001', mode: 'new' })).status, 200);
    assert.equal((await listed()).full, true);
    const refused = await S('POST', '/register', { schoolId: school, classId: c8, code: 'CAP002', mode: 'new' });
    assert.equal(refused.status, 409); assert.equal(refused.data.error, 'class_full');
    assert.equal((await S('POST', '/register', { schoolId: school, classId: c8, code: 'cap001', mode: 'returning' })).status, 200, 'returning participants can sign in');
    assert.equal((await A('PUT', `/participants/${pidA}`, { schoolId: school, classId: c8, code: '0AB12D', reason: 'test' })).status, 409, 'cannot move into a full class');
    assert.equal((await A('PUT', `/classes/${c8}`, { maxParticipants: '' })).status, 200);
    assert.equal((await S('POST', '/register', { schoolId: school, classId: c8, code: 'CAP002', mode: 'new' })).status, 200, 'no limit');
    assert.equal((await A('PUT', `/classes/${c8}`, { maxParticipants: 2 })).status, 200);
    const row = (await A('GET', '/schools')).data.flatMap((s) => s.classes).find((c) => c.id === c8);
    assert.equal(row.max_participants, 2); assert.equal(row.participants, 2);
  });

  let pidP; let tokP;
  await step('participant playlists: view, reorder, remove, add; pool additions inserted at once', async () => {
    const { db } = require('../server/db');
    const r = await S('POST', '/register', { schoolId: school, classId: cls, code: 'PLY001', mode: 'new' });
    tokP = r.data.token;
    pidP = (await A('GET', '/participants?q=PLY001')).data[0].id;
    const get = async () => (await A('GET', `/participants/${pidP}/playlists`)).data.months.find((m) => m.month.id === month);
    assert.equal((await get()).generated, false);
    assert.equal((await A('POST', `/participants/${pidP}/playlists/${month}/generate`)).status, 200);
    let pl = await get();
    assert.equal(pl.generated, true); assert.ok(pl.items.length >= 2);
    assert.equal(pl.items[0].state, 'next');
    // Reorder: reverse the unplayed items.
    const order = pl.items.map((i) => i.videoId).reverse();
    assert.equal((await A('PUT', `/participants/${pidP}/playlists/${month}/order`, { order })).status, 200);
    pl = await get();
    assert.deepEqual(pl.items.map((i) => i.videoId), order);
    assert.equal((await A('PUT', `/participants/${pidP}/playlists/${month}/order`, { order: order.slice(1) })).status, 409, 'stale order refused');
    // Remove the first one; add a video that is not in the month's pool as the next video.
    const removed = order[0];
    assert.equal((await A('DELETE', `/participants/${pidP}/playlists/${month}/items/${removed}`)).status, 200);
    const v5 = await makeVideo('V5');
    assert.equal((await A('POST', `/participants/${pidP}/playlists/${month}/items`, { videoId: v5, position: 'next' })).status, 200);
    assert.equal((await A('POST', `/participants/${pidP}/playlists/${month}/items`, { videoId: v5 })).status, 409, 'no duplicates');
    pl = await get();
    assert.equal(pl.items.find((i) => i.videoId === removed).state, 'removed');
    const next = pl.items.find((i) => i.state === 'next');
    assert.equal(next.videoId, v5); assert.equal(next.manual, true); assert.equal(next.inPool, false);
    // The student gets the manually added video, and it cannot be removed while in progress.
    await S('POST', `/questionnaires/${aid}/start`, null, tokP); // the required questionnaire comes first
    assert.equal((await S('POST', `/questionnaires/${aid}/submit`, { answers: { qa: 1, qb: 2 } }, tokP)).status, 200);
    const started = await S('POST', '/activity/start', null, tokP);
    assert.equal(started.status, 200, JSON.stringify(started.data));
    const a = started.data.activity;
    assert.equal(a.video.title, 'V5');
    assert.equal((await A('DELETE', `/participants/${pidP}/playlists/${month}/items/${v5}`)).status, 409);
    pl = await get();
    assert.equal(pl.items.find((i) => i.videoId === v5).state, 'in_progress');
    // A new pool video is inserted right away, after the video in progress; removed items stay removed.
    const v6 = await makeVideo('V6');
    await A('POST', `/months/${month}/pool`, { videoId: v6, inPool: true });
    pl = await get();
    const ids = pl.items.map((i) => i.videoId);
    assert.ok(ids.includes(v6), 'inserted without participant access');
    assert.ok(ids.indexOf(v6) > ids.indexOf(v5), 'not before the video in progress');
    assert.equal(pl.items.find((i) => i.videoId === removed).state, 'removed');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM playlist_items WHERE video_id = ? AND participant_id = ?").get(v6, pidA).n, 1, 'also in other participants’ playlists');
    // No unplayed videos left → a newly added video becomes the next one.
    const pend = pl.items.filter((i) => i.status === 'pending' && i.videoId !== v5).map((i) => i.videoId);
    for (const vid of pend) await A('DELETE', `/participants/${pidP}/playlists/${month}/items/${vid}`);
    const v7 = await makeVideo('V7');
    await A('POST', `/months/${month}/pool`, { videoId: v7, inPool: true });
    pl = await get();
    const ids2 = pl.items.filter((i) => ['in_progress', 'next', 'unplayed'].includes(i.state)).map((i) => i.videoId);
    assert.deepEqual(ids2, [v5, v7]);
  });

  await step('video statistics CSV: shown, repeat plays, ratings, % correct', async () => {
    const { db } = require('../server/db');
    const csv = (await A('GET', '/export/video_statistics.csv')).data.toString('utf8').replace(/^﻿/, '');
    const [head, ...lines] = csv.trim().split('\r\n');
    assert.equal(head, 'video_id,title,times_shown,avg_repeat_plays_per_session,ratings_thumbs_up,ratings_neutral,ratings_thumbs_down,quiz_answers_submitted,quiz_percent_correct,deleted');
    const rows = Object.fromEntries(lines.map((l) => { const c = l.split(','); return [c[0], c]; }));
    const used = db.prepare('SELECT video_id FROM activities WHERE id = ?').get(actA).video_id;
    const row = rows[used];
    assert.ok(row, 'row for the delivered video');
    const exp = db.prepare(`SELECT COUNT(*) shown, COALESCE(SUM(MAX(complete_playbacks - 1, 0)),0) rep FROM activities WHERE video_id = ? AND is_preview = 0 AND first_play_at IS NOT NULL`).get(used);
    assert.equal(+row[2], exp.shown);
    assert.equal(row[3], (exp.rep / exp.shown).toFixed(2));
    assert.ok(+row[4] >= 1, 'thumbs up from participant A');
    const ans = db.prepare('SELECT COUNT(*) n, SUM(correct) c FROM activities WHERE video_id = ? AND is_preview = 0 AND answer_index IS NOT NULL').get(used);
    assert.equal(+row[7], ans.n); assert.equal(row[8], (100 * ans.c / ans.n).toFixed(1));
    // A video without sessions has empty averages; repeat plays count playbacks beyond the first.
    const v7row = lines.map((l) => l.split(',')).find((c) => c[1] === 'V7');
    assert.deepEqual(v7row.slice(2), ['0', '', '0', '0', '0', '0', '', '0']);
    db.prepare('UPDATE activities SET complete_playbacks = 3 WHERE id = ?').run(actA);
    const again = (await A('GET', '/export/video_statistics.csv')).data.toString('utf8');
    const r2 = again.split('\r\n').map((l) => l.split(',')).find((c) => c[0] === String(used));
    assert.equal(r2[3], ((exp.rep + 2) / exp.shown).toFixed(2));
  });

  await step('delete video: unused ones vanish, delivered ones keep participant data', async () => {
    const { db } = require('../server/db');
    // Never shown → removed completely.
    const vx = await makeVideo('VX');
    assert.equal((await A('DELETE', `/videos/${vx}`, {})).status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM videos WHERE id = ?').get(vx).n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM video_versions WHERE video_id = ?').get(vx).n, 0);
    // Delivered (V5 is in progress for participant P) → reason required; video gone from the app, activities kept.
    const v5 = db.prepare("SELECT video_id FROM activities WHERE participant_id = ? AND status = 'started'").get(pidP).video_id;
    const before = db.prepare('SELECT COUNT(*) n FROM activities WHERE video_id = ?').get(v5).n;
    assert.equal((await A('DELETE', `/videos/${v5}`, {})).status, 400, 'reason required');
    assert.equal((await A('DELETE', `/videos/${v5}`, { reason: 'content error' })).status, 200);
    assert.equal((await A('GET', `/videos/${v5}`)).status, 404);
    assert.ok(!(await A('GET', '/videos')).data.videos.some((x) => x.id === v5), 'hidden from the list');
    assert.equal((await A('PUT', `/videos/${v5}`, { title: 'x' })).status, 404, 'read-only');
    assert.equal((await A('DELETE', `/videos/${v5}`, { reason: 'again' })).status, 404);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM activities WHERE video_id = ?').get(v5).n, before, 'participant data kept');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM month_pool WHERE video_id = ?').get(v5).n, 0);
    // The participant's unfinished activity is cancelled and the next video is offered instead.
    const st = (await S('GET', '/state', null, tokP)).data;
    assert.equal(db.prepare('SELECT status FROM activities WHERE participant_id = ? AND video_id = ?').get(pidP, v5).status, 'cancelled');
    const nxt = await S('POST', '/activity/start', null, tokP);
    assert.equal(nxt.status, 200, JSON.stringify(nxt.data) + JSON.stringify(st));
    assert.notEqual(nxt.data.activity.video.title, 'V5');
    const pl = (await A('GET', `/participants/${pidP}/playlists`)).data.months.find((m) => m.month.id === month);
    assert.ok(!pl.addable?.some?.((x) => x.id === v5), 'not addable');
    // Exports mark it as deleted; the deletion is logged with the reason.
    const vcsv = (await A('GET', '/export/videos.csv')).data.toString('utf8');
    assert.ok(vcsv.split('\r\n')[0].includes('deleted_utc'));
    const srow = (await A('GET', '/export/video_statistics.csv')).data.toString('utf8').split('\r\n').map((l) => l.split(',')).find((c) => c[0] === String(v5));
    assert.equal(srow[1], 'V5'); assert.equal(srow.at(-1), '1');
    const log = (await A('GET', '/audit')).data.find((x) => x.action === 'video_deleted' && x.entity_id == v5);
    assert.equal(JSON.parse(log.details).reason, 'content error');
  });

  await step('delete participant: reason required, all data removed, logged', async () => {
    const { db } = require('../server/db');
    assert.equal((await A('DELETE', `/participants/${pidP}`, {})).status, 400, 'reason required');
    assert.ok(db.prepare('SELECT COUNT(*) n FROM activities WHERE participant_id = ?').get(pidP).n > 0);
    assert.equal((await A('DELETE', `/participants/${pidP}`, { reason: 'consent withdrawn' })).status, 200);
    assert.equal((await A('GET', `/participants/${pidP}`)).status, 404);
    for (const t of ['activities', 'playback_events', 'playlist_items', 'playlists', 'devices', 'participant_history', 'response_sets']) {
      assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE participant_id = ?`).get(pidP).n, 0, t);
    }
    assert.equal((await S('GET', '/state', null, tokP)).status, 401, 'device no longer works');
    const log = (await A('GET', '/audit?entity=participant')).data.find((x) => x.action === 'participant_deleted');
    assert.equal(log.entity_id, pidP); assert.equal(JSON.parse(log.details).reason, 'consent withdrawn');
    assert.equal((await S('POST', '/register', { schoolId: school, classId: cls, code: 'PLY001', mode: 'new' })).status, 200, 'code is free again');
  });

  await step('sign-in text: code field label editable by staff', async () => {
    assert.equal((await S('GET', '/texts')).data.codeLabel, 'Dein Code (6 Zeichen: Buchstaben und/oder Ziffern)');
    assert.equal((await A('PUT', '/texts', { codeLabel: '  ' })).status, 400, 'empty text refused');
    assert.equal((await A('PUT', '/texts', { codeLabel: 'Dein persönlicher Code' })).status, 200);
    assert.equal((await S('GET', '/texts')).data.codeLabel, 'Dein persönlicher Code');
    assert.ok((await A('GET', '/audit')).data.some((x) => x.action === 'student_texts_updated'));
  });

  await step('roles: class view sees only rankings', async () => {
    await A('POST', '/users', { username: 'viewer', password: 'viewer-password', role: 'classview' });
    const saved = adminCookie; adminCookie = '';
    await A('POST', '/login', { username: 'viewer', password: 'viewer-password' });
    assert.equal((await A('GET', '/ranking')).status, 200);
    assert.equal((await A('GET', '/export/activities.csv')).status, 403);
    assert.equal((await A('GET', '/participants')).status, 403);
    assert.equal((await A('GET', '/videos')).status, 403);
    adminCookie = saved;
  });

  await step('robustness & security fixes', async () => {
    // A malformed cookie from another site on the parent domain must not break requests.
    const c3 = (await A('POST', '/classes', { schoolId: school, name: '8r' })).data.id;
    const devTok = (await S('POST', '/register', { schoolId: school, classId: c3, code: 'COOKIE', mode: 'new' })).data.token;
    const res = await fetch(base + '/api/s/state', { headers: { 'x-device-token': devTok, cookie: 'other=50%' } });
    assert.equal(res.status, 200, 'student request with a malformed cookie');
    const me = await fetch(base + '/api/a/me', { headers: { cookie: `other=50%; ${adminCookie}` } });
    assert.equal(me.status, 200, 'operator request with a malformed cookie');

    // Uploads: only known media extensions, whatever type the browser claims.
    const bad1 = new FormData(); bad1.set('title', 'x'); bad1.set('thumbnail', new Blob(['<h1>x</h1>'], { type: 'image/png' }), 'x.html');
    const r1 = await A('POST', '/videos', bad1, { form: true });
    assert.equal(r1.status, 400); assert.match(r1.data.message, /not accepted/);
    const bad2 = new FormData(); bad2.set('title', 'x'); bad2.set('file', new Blob(['alert(1)'], { type: 'video/mp4' }), 'x.js');
    assert.equal((await A('POST', '/videos', bad2, { form: true })).status, 400);
    const okFd = new FormData(); okFd.set('title', 'x'); okFd.set('file', clipBlob(SMALL_CLIP), 'ok.MP4');
    okFd.set('thumbnail', new Blob([fs.readFileSync(path.join(__dirname, '..', 'public', 'icon.svg'))], { type: 'image/png' }), 'thumb.png');
    const okId = (await A('POST', '/videos', okFd, { form: true })).data.id;
    const okV = (await A('GET', `/videos/${okId}`)).data;
    assert.match(okV.draft.file, /\.mp4$/); assert.match(okV.draft.thumb, /\.png$/);

    // Conversion copies the file without blocking the server: other work runs while it is copied.
    media.setPaused(true);
    let ticks = 0; let spinning = true;
    const spin = () => { if (spinning) { ticks++; setImmediate(spin); } };
    setImmediate(spin);
    const pending = media.enqueue(okId, okV.draft.file, 'ok.MP4', null);
    assert.equal(media.isPending(okId), true, 'pending (and so not publishable) while the file is copied');
    assert.ok(await pending);
    spinning = false;
    assert.ok(ticks > 0, 'event loop kept running during the copy');
    media.cancel(okId);
    assert.equal(media.isPending(okId), false);
    // Cancelled while copying: no job is created.
    const p2 = media.enqueue(okId, okV.draft.file, 'ok.MP4', null);
    media.cancel(okId);
    assert.equal(await p2, null);
    assert.equal(media.isPending(okId), false);
    media.setPaused(false);

    // Password changes end the account's other sessions.
    const saved = adminCookie;
    await A('POST', '/users', { username: 'editor', password: 'editor-password-1', role: 'content' });
    const editorId = (await A('GET', '/users')).data.users.find((u) => u.username === 'editor').id;
    const login = async (u, p) => { adminCookie = ''; await A('POST', '/login', { username: u, password: p }); return adminCookie; };
    const s1 = await login('editor', 'editor-password-1');
    adminCookie = saved;
    assert.equal((await A('PUT', `/users/${editorId}`, { password: 'editor-password-2' })).status, 200);
    adminCookie = s1; assert.equal((await A('GET', '/me')).status, 401, 'session ended by the admin reset');
    const sA = await login('editor', 'editor-password-2'); const sB = await login('editor', 'editor-password-2');
    adminCookie = sA;
    assert.equal((await A('POST', '/me/password', { current: 'editor-password-2', password: 'editor-password-3' })).status, 200);
    assert.equal((await A('GET', '/me')).status, 200, 'the session that changed it stays logged in');
    adminCookie = sB; assert.equal((await A('GET', '/me')).status, 401, 'other sessions are logged out');
    adminCookie = saved;
    assert.equal((await A('GET', '/me')).data.username, 'admin', 'the admin session was not affected');

    // A staff preview does not make a class or school undeletable.
    const s2 = (await A('POST', '/schools', { name: 'Vorschauschule' })).data.id;
    const c2 = (await A('POST', '/classes', { schoolId: s2, name: '9z' })).data.id;
    const prev = (await A('POST', '/preview', { classId: c2 })).data.url;
    const prevTok = decodeURIComponent(prev.split('preview=')[1]);
    assert.equal((await S('GET', '/state', null, prevTok)).status, 200);
    assert.equal((await A('DELETE', `/classes/${c2}`)).status, 200, 'class with only a staff preview can be deleted');
    assert.equal((await S('GET', '/state', null, prevTok)).status, 401, 'the preview went with it');
    assert.equal((await A('DELETE', `/schools/${s2}`)).status, 200);

    // Exports: formula-like text is neutralised, numbers are not.
    const { toCsv } = require('../server/export');
    const line = (v) => toCsv(['c'], [{ c: v }]).split('\r\n')[1];
    assert.equal(line('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
    assert.equal(line('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(line('- Antwort'), "'- Antwort");
    assert.equal(line('-1'), '-1'); assert.equal(line(-2.5), '-2.5'); assert.equal(line('Ja'), 'Ja');

    // Full playback is checked against the current viewing session, also for a resumed video.
    const vNew = await makeVideo('Wiederaufnahme');
    await A('POST', `/months/${month}/pool`, { videoIds: [vNew], inPool: true });
    // Required questionnaires from earlier steps would block the video: make them optional for this check.
    const required = (await A('GET', '/questionnaires')).data.administrations.filter((x) => x.required && x.active);
    for (const x of required) await A('PUT', `/administrations/${x.id}`, { required: false });
    const tok3 = (await S('POST', '/register', { schoolId: school, classId: c3, code: 'RESUME', mode: 'new' })).data.token;
    const startR = await S('POST', '/activity/start', null, tok3);
    assert.equal(startR.status, 200, JSON.stringify(startR.data));
    const act = startR.data.activity;
    await S('POST', `/activity/${act.id}/event`, { type: 'play_start' }, tok3);
    await sleep(1400); // first session long enough ago to have watched the 1.5 s video
    await S('POST', `/activity/${act.id}/event`, { type: 'play_start', detail: 'resumed' }, tok3); // new session, e.g. next day
    const fast = await S('POST', `/activity/${act.id}/event`, { type: 'full_playback', deltaSeconds: 1.5 }, tok3);
    assert.equal(fast.status, 409, 'a resumed video must be watched to the end again');
    await sleep(1400);
    assert.equal((await S('POST', `/activity/${act.id}/event`, { type: 'full_playback', deltaSeconds: 1.5 }, tok3)).data.unlocked, true);
    for (const x of required) await A('PUT', `/administrations/${x.id}`, { required: true });
  });

  server.close();
  console.log(`\nAll ${passed} test steps passed. ZIP sample: ${path.join(DATA_DIR, 'export.zip')}`);
}

main().catch((e) => { console.error('\n✗ FAILED:', e); process.exit(1); });
