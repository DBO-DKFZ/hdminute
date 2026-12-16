'use strict';
const express = require('express');
const { db, now, randomId } = require('../db');
const cal = require('../calendar');
const { issueDevice, deviceToken, clearDeviceCookie, participantAuth } = require('../auth');
const dl = require('../delivery');
const qn = require('../questionnaires');
const { computeRanking } = require('../ranking');
const { getSetting } = require('../db');

const r = express.Router();
const CODE_RE = /^[A-Za-z0-9]{6}$/;
const normCode = (c) => String(c || '').trim().toUpperCase();
const bad = (res, status, error, message) => res.status(status).json({ error, message });

// ---------- Entry: schools, classes, registration ----------
r.get('/schools', (req, res) => {
  res.json(db.prepare('SELECT id, name FROM schools WHERE archived = 0 ORDER BY name').all());
});
// Editable texts of the sign-in screens (no login needed).
r.get('/texts', (req, res) => {
  res.json({ codeLabel: getSetting('codeLabel') });
});
r.get('/schools/:id/classes', (req, res) => {
  const rows = db.prepare(`SELECT c.id, c.name FROM classes c JOIN schools s ON s.id = c.school_id
    WHERE c.school_id = ? AND c.archived = 0 AND s.archived = 0 ORDER BY c.name`).all(Number(req.params.id));
  // `full`: no new registrations possible (returning participants can still sign in).
  res.json(rows.map((c) => ({ ...c, full: dl.classCapacity(c.id).full })));
});

function lookupEntry(body) {
  const cls = db.prepare(`SELECT c.*, s.archived s_archived FROM classes c JOIN schools s ON s.id = c.school_id
    WHERE c.id = ? AND c.school_id = ?`).get(Number(body.classId), Number(body.schoolId));
  if (!cls || cls.archived || cls.s_archived) return { error: ['invalid_class', 'Bitte wähle deine Schule und Klasse erneut aus.'] };
  const code = normCode(body.code);
  if (!CODE_RE.test(code)) return { error: ['invalid_code', 'Der Code muss genau 6 Zeichen haben (nur Buchstaben und Ziffern).'] };
  return { cls, code };
}

r.post('/register', (req, res) => {
  const { cls, code, error } = lookupEntry(req.body);
  if (error) return bad(res, 400, ...error);
  const mode = req.body.mode === 'returning' ? 'returning' : 'new';
  const existing = db.prepare("SELECT * FROM participants WHERE class_id = ? AND code = ? AND status = 'active' AND is_preview = 0").get(cls.id, code);
  if (mode === 'new') {
    if (existing) return bad(res, 409, 'conflict', 'Dieser Code ist in deiner Klasse schon vergeben.');
    const id = db.transaction(() => {
      if (dl.classCapacity(cls.id).full) return null;
      const pid = randomId('P');
      const p = { id: pid, school_id: cls.school_id, class_id: cls.id, is_preview: 0 };
      db.prepare(`INSERT INTO participants (id, school_id, class_id, code, group_id_at_registration, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?)`).run(pid, cls.school_id, cls.id, code, dl.effectiveGroupId(p), now(), now());
      db.prepare("INSERT INTO participant_history (participant_id, at, change, new_school_id, new_class_id, new_code) VALUES (?,?, 'registered', ?,?,?)")
        .run(pid, now(), cls.school_id, cls.id, code);
      return pid;
    })();
    if (!id) return bad(res, 409, 'class_full', 'Diese Klasse ist schon voll. Neue Anmeldungen sind nicht mehr möglich. Bitte sprich mit deiner Lehrkraft.');
    const token = issueDevice(req, res, id);
    return res.json({ ok: true, token, mode });
  }
  if (!existing) return bad(res, 404, 'not_found', 'Wir haben für diese Schule, Klasse und diesen Code keinen Eintrag gefunden.');
  const token = issueDevice(req, res, existing.id);
  res.json({ ok: true, token, mode });
});

r.post('/report', (req, res) => {
  const kinds = ['conflict', 'forgotten', 'wrong_class', 'other'];
  const kind = kinds.includes(req.body.kind) ? req.body.kind : 'other';
  const code = normCode(req.body.code).slice(0, 6);
  db.prepare('INSERT INTO support_reports (kind, school_id, class_id, code, note, created_at) VALUES (?,?,?,?,?,?)')
    .run(kind, Number(req.body.schoolId) || null, Number(req.body.classId) || null, code || null, String(req.body.note || '').slice(0, 500), now());
  res.json({ ok: true });
});

r.post('/logout', (req, res) => {
  const t = deviceToken(req);
  if (t) db.prepare("UPDATE devices SET revoked_at = ?, revoked_by = 'participant_logout' WHERE token = ? AND revoked_at IS NULL").run(now(), t);
  clearDeviceCookie(req, res);
  res.json({ ok: true });
});

// ---------- Everything below requires a remembered participant ----------
r.use(participantAuth);

function activityPayload(a) {
  const v = dl.publishedVideo(a.video_id, a.video_version);
  const out = {
    id: a.id, status: a.status, unlocked: !!a.first_full_playback_at,
    step: a.status === 'started' ? 'video' : a.status === 'quiz' ? 'quiz' : 'completed',
    video: v ? { title: v.title, url: v.file ? `/media/videos/${v.file}` : null, poster: v.thumb ? `/media/thumbs/${v.thumb}` : null, duration: v.duration || null } : null,
    rating: a.rating,
  };
  if (a.status === 'quiz') out.quiz = quizFor(a);
  if (a.status === 'completed') out.result = resultFor(a);
  return out;
}
function quizFor(a) {
  const v = dl.publishedVideo(a.video_id);
  return v ? { question: v.question, options: (v.options || []).slice(0, 3) } : null; // never includes the correct answer
}
function resultFor(a) {
  const v = dl.publishedVideo(a.video_id, a.answer_version);
  return { correct: !!a.correct, points: a.points_awarded, feedback: (a.correct ? v?.feedbackCorrect : v?.feedbackIncorrect) || '' };
}

r.get('/state', (req, res) => {
  const p = req.participant;
  const school = db.prepare('SELECT * FROM schools WHERE id = ?').get(p.school_id);
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(p.class_id);
  const group = dl.groupOf(p);
  const intervention = !group || group.kind === 'intervention';
  const c = cal.loadCalendar();
  const day = cal.localDate(new Date(), c.s.timezone);
  const month = cal.monthFor(day, c);
  const qs = qn.openAdministrations(p).map(({ admin, ...q }) => q);
  const video = db.transaction(() => dl.videoStep(p))();
  let next;
  const required = qs.find((q) => q.required);
  if (required) next = { kind: 'questionnaire', ...required };
  else if (video.kind === 'video') next = { kind: 'video', mode: video.mode };
  else if (video.kind === 'done_today') {
    next = { kind: 'done_today', nextDate: video.nextDate, ratingPending: video.activity.status === 'completed' && !video.activity.rating, activityId: video.activity.id };
  } else next = { kind: 'unavailable', reason: video.reason, nextDate: video.nextDate || null, hasUnfinished: !!video.hasUnfinished };
  res.json({
    participant: { code: p.code, school: school.name, className: cls.name, intervention, preview: !!p.is_preview, groupName: group?.name || null },
    today: day, month: month ? { label: month.label, start: month.start_date, end: month.end_date } : null,
    next, questionnaires: qs, showRanking: intervention && !!getSetting('rankingPublished'),
  });
});

// ---------- Video activities ----------
function ownActivity(req, res) {
  const a = db.prepare('SELECT * FROM activities WHERE id = ? AND participant_id = ?').get(Number(req.params.id), req.participant.id);
  if (!a) { bad(res, 404, 'not_found', 'Diese Aktivität wurde nicht gefunden.'); return null; }
  if (!dl.isIntervention(req.participant)) { bad(res, 403, 'control', 'Für deine Gruppe gibt es keine Videos.'); return null; }
  return a;
}

r.post('/activity/start', (req, res) => {
  const p = req.participant;
  if (!dl.isIntervention(p)) return bad(res, 403, 'control', 'Für deine Gruppe gibt es keine Videos.');
  if (qn.openAdministrations(p).some((q) => q.required)) return bad(res, 409, 'questionnaire_required', 'Bitte fülle zuerst den Fragebogen aus.');
  const step = db.transaction(() => dl.videoStep(p, { create: true }))();
  if (step.kind !== 'video') return res.status(409).json({ error: step.kind, reason: step.reason, nextDate: step.nextDate, message: 'Heute ist kein neues Video verfügbar.' });
  res.json({ activity: activityPayload(step.activity) });
});

r.get('/activity/:id', (req, res) => {
  const a = ownActivity(req, res); if (!a) return;
  res.json({ activity: activityPayload(a) });
});

const EVENT_TYPES = ['play_start', 'full_playback', 'heartbeat', 'pause', 'interruption', 'replay_from_quiz'];
r.post('/activity/:id/event', (req, res) => {
  const a = ownActivity(req, res); if (!a) return;
  const type = String(req.body.type || '');
  if (!EVENT_TYPES.includes(type)) return bad(res, 400, 'bad_event', 'Unknown event.');
  if (!['started', 'quiz', 'completed'].includes(a.status)) return bad(res, 409, 'not_open', 'Activity is not open.');
  const delta = Math.min(Math.max(Number(req.body.deltaSeconds) || 0, 0), 120);
  const position = Number.isFinite(Number(req.body.position)) ? Number(req.body.position) : null;
  const detail = req.body.detail ? String(req.body.detail).slice(0, 300) : null;
  const result = db.transaction(() => {
    const t = now();
    if (type === 'full_playback') {
      const v = dl.publishedVideo(a.video_id, a.video_version);
      // Measured from the start of the current viewing session (the latest play_start), so a video resumed later
      // must again be watched to the end: the first session's start time would make any full_playback plausible.
      const lastStart = db.prepare("SELECT at FROM playback_events WHERE activity_id = ? AND type = 'play_start' ORDER BY id DESC LIMIT 1").get(a.id);
      const ref = lastStart?.at || a.started_at;
      const elapsed = (Date.now() - Date.parse(ref)) / 1000;
      if (v?.duration && elapsed < v.duration * 0.9 - 1) {
        db.prepare('INSERT INTO playback_events (activity_id, participant_id, type, at, position, detail) VALUES (?,?,?,?,?,?)')
          .run(a.id, a.participant_id, 'full_playback_rejected', t, position, `elapsed=${elapsed.toFixed(1)}s`);
        return { rejected: true };
      }
    }
    db.prepare('INSERT INTO playback_events (activity_id, participant_id, type, at, position, detail) VALUES (?,?,?,?,?,?)')
      .run(a.id, a.participant_id, type, t, position, detail);
    db.prepare(`UPDATE activities SET total_play_seconds = total_play_seconds + ?,
        first_play_at = CASE WHEN ? = 'play_start' AND first_play_at IS NULL THEN ? ELSE first_play_at END,
        first_full_playback_at = CASE WHEN ? = 'full_playback' AND first_full_playback_at IS NULL THEN ? ELSE first_full_playback_at END,
        complete_playbacks = complete_playbacks + (CASE WHEN ? = 'full_playback' THEN 1 ELSE 0 END),
        interruptions = interruptions + (CASE WHEN ? = 'interruption' THEN 1 ELSE 0 END)
      WHERE id = ?`).run(delta, type, t, type, t, type, type, a.id);
    return { rejected: false };
  })();
  if (result.rejected) return bad(res, 409, 'playback_incomplete', 'Bitte schau das Video ganz bis zum Ende.');
  const fresh = db.prepare('SELECT first_full_playback_at FROM activities WHERE id = ?').get(a.id);
  res.json({ ok: true, unlocked: !!fresh.first_full_playback_at });
});

r.post('/activity/:id/next', (req, res) => {
  const a = ownActivity(req, res); if (!a) return;
  if (a.status === 'cancelled') return bad(res, 409, 'cancelled', 'Dieses Video ist nicht mehr verfügbar.');
  if (!a.first_full_playback_at) return bad(res, 409, 'playback_incomplete', 'Bitte schau das Video zuerst einmal ganz an.');
  if (a.status === 'started') {
    db.transaction(() => {
      db.prepare("UPDATE activities SET status = 'quiz', quiz_opened_at = ? WHERE id = ? AND status = 'started'").run(now(), a.id);
      db.prepare("INSERT INTO playback_events (activity_id, participant_id, type, at) VALUES (?,?, 'quiz_open', ?)").run(a.id, a.participant_id, now());
    })();
  }
  res.json({ activity: activityPayload(db.prepare('SELECT * FROM activities WHERE id = ?').get(a.id)) });
});

r.post('/activity/:id/answer', (req, res) => {
  const a0 = ownActivity(req, res); if (!a0) return;
  const idx = Number(req.body.optionIndex);
  if (![0, 1, 2].includes(idx)) return bad(res, 400, 'bad_answer', 'Bitte wähle eine Antwort.');
  const out = db.transaction(() => {
    const a = db.prepare('SELECT * FROM activities WHERE id = ?').get(a0.id);
    if (a.status === 'completed') return { a }; // idempotent: repeated submissions never add points
    if (a.status !== 'quiz') return { error: true };
    const v = dl.publishedVideo(a.video_id);
    const correct = idx === Number(v.correct) ? 1 : 0;
    const points = correct && !a.is_preview && dl.isIntervention(req.participant) ? 1 : 0;
    const t = now();
    db.prepare(`UPDATE activities SET status = 'completed', answer_index = ?, answer_version = ?, correct = ?, points_awarded = ?,
        answered_at = ?, answered_day = ?, completed_at = ? WHERE id = ? AND status = 'quiz'`)
      .run(idx, v.version, correct, points, t, cal.today(), t, a.id);
    db.prepare("UPDATE playlist_items SET status = 'done', status_at = ? WHERE participant_id = ? AND month_id = ? AND video_id = ?")
      .run(t, a.participant_id, a.month_id, a.video_id);
    return { a: db.prepare('SELECT * FROM activities WHERE id = ?').get(a.id) };
  })();
  if (out.error) return bad(res, 409, 'quiz_not_open', 'Die Quizfrage ist noch nicht geöffnet.');
  res.json({ activity: activityPayload(out.a) });
});

const RATINGS = ['up', 'neutral', 'down'];
r.post('/activity/:id/rating', (req, res) => {
  const a = ownActivity(req, res); if (!a) return;
  if (!RATINGS.includes(req.body.rating)) return bad(res, 400, 'bad_rating', 'Bitte wähle eine Bewertung.');
  if (a.status !== 'completed') return bad(res, 409, 'not_completed', 'Bitte beantworte zuerst die Quizfrage.');
  const info = db.prepare('UPDATE activities SET rating = ?, rated_at = ? WHERE id = ? AND rating IS NULL').run(req.body.rating, now(), a.id);
  res.json({ ok: true, alreadyRated: info.changes === 0 });
});

r.get('/ranking', (req, res) => {
  if (!dl.isIntervention(req.participant)) return bad(res, 403, 'control', 'Nicht verfügbar.');
  const pub = getSetting('rankingPublished');
  if (!pub) return res.json({ published: false });
  const rk = computeRanking(pub);
  res.json({
    published: true, method: rk.method, periodStart: rk.periodStart, periodEnd: rk.periodEnd,
    rows: rk.rows.map((x) => ({ school: x.school, className: x.className, points: x.points, denominator: x.denominator, score: x.score, rank: x.rank, tie: x.tie, own: x.classId === req.participant.class_id })),
  });
});

// ---------- Questionnaires ----------
function openAdmin(req, res) {
  const a = qn.openAdministrations(req.participant).find((x) => x.administrationId === Number(req.params.aid));
  if (!a) { bad(res, 404, 'not_available', 'Dieser Fragebogen ist gerade nicht verfügbar.'); return null; }
  return a;
}
const getRs = (pid, aid) => db.prepare('SELECT * FROM response_sets WHERE participant_id = ? AND administration_id = ?').get(pid, aid);

r.post('/questionnaires/:aid/start', (req, res) => {
  const a = openAdmin(req, res); if (!a) return;
  const p = req.participant;
  const rs = db.transaction(() => {
    let rs = getRs(p.id, a.administrationId);
    if (!rs) {
      db.prepare(`INSERT INTO response_sets (participant_id, questionnaire_id, administration_id, version, is_preview, status, started_at, updated_at)
        VALUES (?,?,?,?,?, 'in_progress', ?, ?)`).run(p.id, a.questionnaireId, a.administrationId, a.admin.published_version, p.is_preview, now(), now());
    } else if (rs.version !== a.admin.published_version) {
      // No answers stored yet → move to the newest published version.
      const n = db.prepare('SELECT COUNT(*) n FROM responses WHERE response_set_id = ?').get(rs.id).n;
      if (!n) db.prepare('UPDATE response_sets SET version = ?, updated_at = ? WHERE id = ?').run(a.admin.published_version, now(), rs.id);
    }
    return getRs(p.id, a.administrationId);
  })();
  const cfg = qn.versionConfig(rs.questionnaire_id, rs.version);
  const answers = {};
  for (const x of db.prepare('SELECT question_id, option_index FROM responses WHERE response_set_id = ?').all(rs.id)) answers[x.question_id] = x.option_index;
  res.json({
    administrationId: a.administrationId, required: a.required, title: cfg.title, instructions: cfg.instructions, language: cfg.language,
    partialSave: cfg.partialSave, answers,
    questions: cfg.questions.map((q) => ({ id: q.id, text: q.text, type: q.type, required: q.required, options: q.options.map((o) => o.label) })),
  });
});

function storeAnswer(rsId, q, idx) {
  if (idx == null) return db.prepare('DELETE FROM responses WHERE response_set_id = ? AND question_id = ?').run(rsId, q.id);
  const o = q.options[idx];
  db.prepare(`INSERT INTO responses (response_set_id, question_id, option_index, label, code, value, answered_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(response_set_id, question_id) DO UPDATE SET option_index = excluded.option_index, label = excluded.label,
    code = excluded.code, value = excluded.value, answered_at = excluded.answered_at`).run(rsId, q.id, idx, o.label, o.code, o.value, now());
}
function parseIdx(q, v) {
  if (v === null || v === undefined || v === '') return null;
  const i = Number(v);
  return Number.isInteger(i) && i >= 0 && i < q.options.length ? i : undefined;
}

r.post('/questionnaires/:aid/answer', (req, res) => {
  const a = openAdmin(req, res); if (!a) return;
  const rs = getRs(req.participant.id, a.administrationId);
  if (!rs) return bad(res, 409, 'not_started', 'Fragebogen nicht gestartet.');
  const cfg = qn.versionConfig(rs.questionnaire_id, rs.version);
  if (!cfg.partialSave) return res.json({ ok: true, saved: false });
  const q = cfg.questions.find((x) => x.id === req.body.questionId);
  const idx = q ? parseIdx(q, req.body.optionIndex) : undefined;
  if (!q || idx === undefined) return bad(res, 400, 'bad_answer', 'Ungültige Antwort.');
  db.transaction(() => {
    storeAnswer(rs.id, q, idx);
    db.prepare('UPDATE response_sets SET updated_at = ? WHERE id = ?').run(now(), rs.id);
  })();
  res.json({ ok: true, saved: true });
});

r.post('/questionnaires/:aid/submit', (req, res) => {
  const p = req.participant;
  const done = getRs(p.id, Number(req.params.aid));
  if (done && done.status === 'completed') return res.json({ ok: true, alreadySubmitted: true });
  const a = openAdmin(req, res); if (!a) return;
  const rs = getRs(p.id, a.administrationId);
  if (!rs) return bad(res, 409, 'not_started', 'Fragebogen nicht gestartet.');
  const cfg = qn.versionConfig(rs.questionnaire_id, rs.version);
  const input = req.body.answers || {};
  const answers = {};
  for (const q of cfg.questions) {
    const idx = parseIdx(q, input[q.id]);
    if (idx === undefined) return bad(res, 400, 'bad_answer', 'Ungültige Antwort.');
    if (idx == null && q.required) return bad(res, 400, 'missing_required', 'Bitte beantworte alle Pflichtfragen.');
    answers[q.id] = idx;
  }
  const { score, detail } = qn.scoreConfig(cfg, answers);
  db.transaction(() => {
    const cur = db.prepare('SELECT status FROM response_sets WHERE id = ?').get(rs.id);
    if (cur.status === 'completed') return;
    for (const q of cfg.questions) storeAnswer(rs.id, q, answers[q.id]);
    db.prepare("UPDATE response_sets SET status = 'completed', submitted_at = ?, updated_at = ?, score = ?, score_detail = ? WHERE id = ?")
      .run(now(), now(), score, JSON.stringify(detail), rs.id);
  })();
  res.json({ ok: true });
});

module.exports = r;
