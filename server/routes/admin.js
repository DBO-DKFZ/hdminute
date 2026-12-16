'use strict';
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { db, now, UPLOAD_DIR, settings, setSetting, getSetting, randomId } = require('../db');
const auth = require('../auth');
const cal = require('../calendar');
const dl = require('../delivery');
const qn = require('../questionnaires');
const { computeRanking, RANKING_METHODS } = require('../ranking');
const exp = require('../export');
const media = require('../media');

const { staffAuth, requirePerm, audit } = auth;
const r = express.Router();
const bad = (res, status, message, extra) => res.status(status).json({ error: 'bad_request', message, ...extra });
const int = (v) => (v === '' || v == null ? null : Number.isInteger(Number(v)) ? Number(v) : null);
const str = (v, max = 300) => String(v ?? '').trim().slice(0, max);

// ---------- Login ----------
const attempts = new Map();
r.post('/login', (req, res) => {
  const key = req.ip + '|' + str(req.body.username);
  const a = attempts.get(key) || { n: 0, until: 0 };
  if (a.until > Date.now()) return bad(res, 429, 'Too many failed attempts. Please wait a few minutes.');
  const row = db.prepare('SELECT * FROM staff WHERE username = ? AND active = 1').get(str(req.body.username));
  if (!row || !auth.verifyPassword(String(req.body.password || ''), row.password_hash)) {
    a.n++; if (a.n >= 5) { a.until = Date.now() + 5 * 60e3; a.n = 0; }
    attempts.set(key, a);
    return bad(res, 401, 'Wrong username or password.');
  }
  attempts.delete(key);
  auth.createStaffSession(res, req, row.id);
  req.staff = { id: row.id, username: row.username, role: row.role };
  audit(req, 'login', 'staff', row.id);
  res.json({ ok: true });
});
r.post('/logout', (req, res) => { auth.destroyStaffSession(req, res); res.json({ ok: true }); });

r.use(staffAuth);

r.get('/me', (req, res) => res.json({ ...req.staff, roleLabel: auth.ROLES[req.staff.role], roles: auth.ROLES }));
r.post('/me/password', (req, res) => {
  const row = db.prepare('SELECT * FROM staff WHERE id = ?').get(req.staff.id);
  if (!auth.verifyPassword(String(req.body.current || ''), row.password_hash)) return bad(res, 400, 'Current password is wrong.');
  if (String(req.body.password || '').length < 10) return bad(res, 400, 'The new password must have at least 10 characters.');
  db.transaction(() => {
    db.prepare('UPDATE staff SET password_hash = ? WHERE id = ?').run(auth.hashPassword(req.body.password), row.id);
    // Log out this account everywhere else; the session that changed the password stays logged in.
    db.prepare('DELETE FROM staff_sessions WHERE staff_id = ? AND token <> ?').run(row.id, req.staffToken);
  })();
  audit(req, 'password_changed', 'staff', row.id);
  res.json({ ok: true });
});

// ---------- Dashboard ----------
r.get('/dashboard', (req, res) => {
  const c = cal.loadCalendar();
  const day = cal.localDate(new Date(), c.s.timezone);
  const month = cal.monthFor(day, c);
  const count = (sql, ...a) => db.prepare(sql).get(...a).n;
  res.json({
    today: day, timezone: c.s.timezone, month, pilotStart: c.s.pilotStart, pilotEnd: c.s.pilotEnd,
    counts: {
      schools: count('SELECT COUNT(*) n FROM schools WHERE archived = 0'),
      classes: count('SELECT COUNT(*) n FROM classes WHERE archived = 0'),
      participants: count("SELECT COUNT(*) n FROM participants WHERE is_preview = 0 AND status = 'active'"),
      activitiesToday: count("SELECT COUNT(*) n FROM activities WHERE is_preview = 0 AND counted_day = ? AND status = 'completed'", day),
      openReports: count("SELECT COUNT(*) n FROM support_reports WHERE status = 'open'"),
      activeQuestionnaires: count('SELECT COUNT(*) n FROM questionnaires WHERE active = 1 AND archived = 0'),
    },
    pools: c.months.map((m) => ({ id: m.id, label: m.label, start: m.start_date, end: m.end_date, active: dl.deliverableIds(m.id).length })),
    rankingPublished: !!c.s.rankingPublished,
  });
});

// ---------- Study groups ----------
r.get('/groups', (req, res) => res.json(db.prepare('SELECT * FROM study_groups ORDER BY archived, id').all()));
r.post('/groups', requirePerm('content'), (req, res) => {
  const name = str(req.body.name, 100); const kind = req.body.kind === 'control' ? 'control' : 'intervention';
  if (!name) return bad(res, 400, 'Name is required.');
  const id = db.prepare('INSERT INTO study_groups (name, kind, created_at) VALUES (?,?,?)').run(name, kind, now()).lastInsertRowid;
  audit(req, 'group_created', 'study_group', id, { name, kind });
  res.json({ id });
});
r.put('/groups/:id', requirePerm('content'), (req, res) => {
  const g = db.prepare('SELECT * FROM study_groups WHERE id = ?').get(int(req.params.id));
  if (!g) return bad(res, 404, 'Group not found.');
  const name = str(req.body.name, 100) || g.name; const kind = req.body.kind === 'control' ? 'control' : req.body.kind === 'intervention' ? 'intervention' : g.kind;
  const archived = req.body.archived === undefined ? g.archived : req.body.archived ? 1 : 0;
  db.prepare('UPDATE study_groups SET name = ?, kind = ?, archived = ? WHERE id = ?').run(name, kind, archived, g.id);
  audit(req, 'group_updated', 'study_group', g.id, { before: g, after: { name, kind, archived } });
  res.json({ ok: true });
});

/**
 * Removes staff preview participants (never study data) and everything they produced. `where` selects them by a
 * participants column, e.g. deletePreviews('class_id = ?', 7). Used before deleting a class or school and to clear
 * out old previews.
 */
function deletePreviews(where, ...params) {
  const ids = db.prepare(`SELECT id FROM participants WHERE is_preview = 1 AND ${where}`).all(...params).map((p) => p.id);
  for (const id of ids) {
    for (const sql of [
      'DELETE FROM playback_events WHERE participant_id = ?',
      'DELETE FROM activities WHERE participant_id = ?',
      'DELETE FROM playlist_items WHERE participant_id = ?',
      'DELETE FROM playlists WHERE participant_id = ?',
      'DELETE FROM responses WHERE response_set_id IN (SELECT id FROM response_sets WHERE participant_id = ?)',
      'DELETE FROM response_sets WHERE participant_id = ?',
      'DELETE FROM devices WHERE participant_id = ?',
      'DELETE FROM participant_history WHERE participant_id = ?',
      'DELETE FROM participants WHERE id = ?',
    ]) db.prepare(sql).run(id);
  }
  return ids.length;
}

// ---------- Schools & classes ----------
r.get('/schools', (req, res) => {
  const schools = db.prepare('SELECT * FROM schools ORDER BY archived, name').all();
  const classes = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM participants p WHERE p.class_id = c.id AND p.is_preview = 0 AND p.status = 'active') participants
    FROM classes c ORDER BY c.archived, c.name`).all();
  res.json(schools.map((s) => ({ ...s, classes: classes.filter((c) => c.school_id === s.id) })));
});
const WEEKDAYS_RE = /^[1-7](,[1-7])*$/;
r.post('/schools', requirePerm('content'), (req, res) => {
  const name = str(req.body.name, 200);
  if (!name) return bad(res, 400, 'School name is required.');
  const weekdays = WEEKDAYS_RE.test(req.body.weekdays || '') ? req.body.weekdays : '1,2,3,4,5';
  const id = db.prepare('INSERT INTO schools (name, group_id, weekdays, created_at) VALUES (?,?,?,?)').run(name, int(req.body.groupId), weekdays, now()).lastInsertRowid;
  audit(req, 'school_created', 'school', id, { name, groupId: int(req.body.groupId), weekdays });
  res.json({ id });
});
r.put('/schools/:id', requirePerm('content'), (req, res) => {
  const s = db.prepare('SELECT * FROM schools WHERE id = ?').get(int(req.params.id));
  if (!s) return bad(res, 404, 'School not found.');
  const next = {
    name: req.body.name !== undefined ? str(req.body.name, 200) || s.name : s.name,
    group_id: req.body.groupId !== undefined ? int(req.body.groupId) : s.group_id,
    weekdays: req.body.weekdays !== undefined && WEEKDAYS_RE.test(req.body.weekdays) ? req.body.weekdays : s.weekdays,
    archived: req.body.archived !== undefined ? (req.body.archived ? 1 : 0) : s.archived,
  };
  db.prepare('UPDATE schools SET name = ?, group_id = ?, weekdays = ?, archived = ? WHERE id = ?').run(next.name, next.group_id, next.weekdays, next.archived, s.id);
  audit(req, 'school_updated', 'school', s.id, { before: s, after: next });
  res.json({ ok: true });
});
r.delete('/schools/:id', requirePerm('content'), (req, res) => {
  const id = int(req.params.id);
  if (db.prepare('SELECT COUNT(*) n FROM participants WHERE school_id = ? AND is_preview = 0').get(id).n) return bad(res, 409, 'This school already has participant data. Archive it instead.');
  if (db.prepare('SELECT COUNT(*) n FROM classes WHERE school_id = ?').get(id).n) return bad(res, 409, 'Delete or move the classes of this school first.');
  db.transaction(() => {
    deletePreviews('school_id = ?', id);
    db.prepare('DELETE FROM pauses WHERE school_id = ?').run(id);
    db.prepare('DELETE FROM schools WHERE id = ?').run(id);
  })();
  audit(req, 'school_deleted', 'school', id);
  res.json({ ok: true });
});
/** Parses the class participant limit: empty = no limit, otherwise a whole number ≥ 1. Returns undefined if invalid. */
function parseMax(v) {
  if (v === '' || v == null) return null;
  const n = int(v);
  return n && n >= 1 && n <= 100000 ? n : undefined;
}
r.post('/classes', requirePerm('content'), (req, res) => {
  const name = str(req.body.name, 100); const schoolId = int(req.body.schoolId);
  const max = parseMax(req.body.maxParticipants);
  if (max === undefined) return bad(res, 400, 'The participant limit must be a whole number of at least 1 (or empty for no limit).');
  if (!name || !db.prepare('SELECT id FROM schools WHERE id = ?').get(schoolId)) return bad(res, 400, 'Class name and school are required.');
  if (db.prepare('SELECT id FROM classes WHERE school_id = ? AND lower(name) = lower(?) AND archived = 0').get(schoolId, name)) return bad(res, 409, 'This school already has a class with that name.');
  const id = db.prepare('INSERT INTO classes (school_id, name, group_id, max_participants, created_at) VALUES (?,?,?,?,?)').run(schoolId, name, int(req.body.groupId), max, now()).lastInsertRowid;
  audit(req, 'class_created', 'class', id, { schoolId, name, groupId: int(req.body.groupId), maxParticipants: max });
  res.json({ id });
});
r.put('/classes/:id', requirePerm('content'), (req, res) => {
  const c = db.prepare('SELECT * FROM classes WHERE id = ?').get(int(req.params.id));
  if (!c) return bad(res, 404, 'Class not found.');
  const next = {
    name: req.body.name !== undefined ? str(req.body.name, 100) || c.name : c.name,
    group_id: req.body.groupId !== undefined ? int(req.body.groupId) : c.group_id,
    archived: req.body.archived !== undefined ? (req.body.archived ? 1 : 0) : c.archived,
    max_participants: req.body.maxParticipants !== undefined ? parseMax(req.body.maxParticipants) : c.max_participants,
  };
  if (next.max_participants === undefined) return bad(res, 400, 'The participant limit must be a whole number of at least 1 (or empty for no limit).');
  db.prepare('UPDATE classes SET name = ?, group_id = ?, archived = ?, max_participants = ? WHERE id = ?').run(next.name, next.group_id, next.archived, next.max_participants, c.id);
  audit(req, 'class_updated', 'class', c.id, { before: c, after: next });
  res.json({ ok: true });
});
r.delete('/classes/:id', requirePerm('content'), (req, res) => {
  const id = int(req.params.id);
  if (db.prepare('SELECT COUNT(*) n FROM participants WHERE class_id = ? AND is_preview = 0').get(id).n) return bad(res, 409, 'This class already has participant data. Archive it instead.');
  db.transaction(() => {
    deletePreviews('class_id = ?', id); // staff previews are not participant data
    db.prepare('DELETE FROM classes WHERE id = ?').run(id);
  })();
  audit(req, 'class_deleted', 'class', id);
  res.json({ ok: true });
});

// ---------- Participants, codes, devices, support reports ----------
r.get('/participants', requirePerm('participants'), (req, res) => {
  const q = str(req.query.q, 6).toUpperCase();
  const rows = db.prepare(`SELECT p.id, p.code, p.status, p.created_at, p.last_seen_at, p.school_id, p.class_id, s.name school, c.name class_name,
      g.name group_name,
      (SELECT COUNT(*) FROM activities a WHERE a.participant_id = p.id AND a.status = 'completed') completed,
      (SELECT COALESCE(SUM(points_awarded),0) FROM activities a WHERE a.participant_id = p.id) points,
      (SELECT COUNT(*) FROM devices d WHERE d.participant_id = p.id AND d.revoked_at IS NULL) devices
    FROM participants p JOIN schools s ON s.id = p.school_id JOIN classes c ON c.id = p.class_id
    LEFT JOIN study_groups g ON g.id = COALESCE(c.group_id, s.group_id)
    WHERE p.is_preview = 0 AND (? = '' OR p.code LIKE ? OR p.id = ?) AND (? IS NULL OR p.school_id = ?) AND (? IS NULL OR p.class_id = ?)
      AND (? = '' OR p.status = ?)
    ORDER BY s.name, c.name, p.code LIMIT 2000`).all(q, `%${q}%`, q, int(req.query.school), int(req.query.school), int(req.query.class), int(req.query.class),
    str(req.query.status), str(req.query.status));
  res.json(rows);
});
r.get('/participants/:id', requirePerm('participants'), (req, res) => {
  const p = db.prepare('SELECT * FROM participants WHERE id = ? AND is_preview = 0').get(req.params.id);
  if (!p) return bad(res, 404, 'Participant not found.');
  const history = db.prepare('SELECT * FROM participant_history WHERE participant_id = ? ORDER BY id DESC').all(p.id);
  const devices = db.prepare('SELECT substr(token,1,6) token_prefix, created_at, last_seen_at, revoked_at, revoked_by, user_agent FROM devices WHERE participant_id = ? ORDER BY created_at DESC').all(p.id);
  const activities = db.prepare(`SELECT a.id, a.counted_day, a.status, a.video_id, a.correct, a.points_awarded, a.rating, a.complete_playbacks, m.label month
    FROM activities a LEFT JOIN months m ON m.id = a.month_id WHERE a.participant_id = ? ORDER BY a.id DESC`).all(p.id);
  // Completion status only – individual answers are available to research roles via the export.
  const responseSets = db.prepare(`SELECT rs.id, rs.administration_id, a.label, rs.status, rs.started_at, rs.submitted_at, rs.version FROM response_sets rs
      JOIN administrations a ON a.id = rs.administration_id WHERE rs.participant_id = ? ORDER BY rs.id`).all(p.id);
  res.json({ participant: { ...p, group: dl.groupOf(p) }, history, devices, activities, responseSets });
});
r.put('/participants/:id', requirePerm('participants'), (req, res) => {
  const p = db.prepare('SELECT * FROM participants WHERE id = ? AND is_preview = 0').get(req.params.id);
  if (!p) return bad(res, 404, 'Participant not found.');
  const schoolId = int(req.body.schoolId); const classId = int(req.body.classId);
  const code = str(req.body.code, 10).toUpperCase(); const reason = str(req.body.reason, 500);
  if (!db.prepare('SELECT id FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId)) return bad(res, 400, 'The class does not belong to the selected school.');
  if (!/^[A-Z0-9]{6}$/.test(code)) return bad(res, 400, 'The code must have exactly 6 letters or digits.');
  if (!reason) return bad(res, 400, 'Please give a reason for the change (it is logged).');
  if (schoolId === p.school_id && classId === p.class_id && code === p.code) return bad(res, 400, 'Nothing changed.');
  const clash = db.prepare("SELECT id FROM participants WHERE class_id = ? AND code = ? AND status = 'active' AND is_preview = 0 AND id <> ?").get(classId, code, p.id);
  if (clash && p.status === 'active') return bad(res, 409, `Another participant (${clash.id}) already uses this code in that class. Records are never merged automatically – correct or exclude that record first.`);
  if (classId !== p.class_id && p.status === 'active') {
    const cap = dl.classCapacity(classId);
    if (cap.full) return bad(res, 409, `The target class is full (${cap.count} of ${cap.max} participants). Raise its participant limit under Schools & classes first.`);
  }
  const movePoints = req.body.movePoints !== false;
  const moved = db.transaction(() => {
    db.prepare('UPDATE participants SET school_id = ?, class_id = ?, code = ?, updated_at = ? WHERE id = ?').run(schoolId, classId, code, now(), p.id);
    db.prepare(`INSERT INTO participant_history (participant_id, at, username, role, change, old_school_id, old_class_id, old_code, new_school_id, new_class_id, new_code, reason)
      VALUES (?,?,?,?, 'reassigned', ?,?,?,?,?,?,?)`).run(p.id, now(), req.staff.username, req.staff.role, p.school_id, p.class_id, p.code, schoolId, classId, code, reason + (movePoints ? '' : ' [class points kept with previous class]'));
    if (movePoints && classId !== p.class_id) {
      return db.prepare('UPDATE activities SET school_id = ?, class_id = ? WHERE participant_id = ?').run(schoolId, classId, p.id).changes;
    }
    return 0;
  })();
  audit(req, 'participant_reassigned', 'participant', p.id, { from: { schoolId: p.school_id, classId: p.class_id, code: p.code }, to: { schoolId, classId, code }, reason, movePoints, activitiesMoved: moved });
  res.json({ ok: true, activitiesMoved: moved });
});
r.post('/participants/:id/status', requirePerm('participants'), (req, res) => {
  const p = db.prepare('SELECT * FROM participants WHERE id = ? AND is_preview = 0').get(req.params.id);
  if (!p) return bad(res, 404, 'Participant not found.');
  const status = req.body.status === 'excluded' ? 'excluded' : 'active';
  const reason = str(req.body.reason, 500);
  if (!reason) return bad(res, 400, 'Please give a reason (it is logged).');
  if (status === 'active' && db.prepare("SELECT id FROM participants WHERE class_id = ? AND code = ? AND status = 'active' AND is_preview = 0 AND id <> ?").get(p.class_id, p.code, p.id)) {
    return bad(res, 409, 'Another active participant uses this code in this class. Change the code first.');
  }
  if (status === 'active' && p.status !== 'active') {
    const cap = dl.classCapacity(p.class_id);
    if (cap.full) return bad(res, 409, `The class is full (${cap.count} of ${cap.max} participants). Raise its participant limit under Schools & classes first.`);
  }
  db.transaction(() => {
    db.prepare('UPDATE participants SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), p.id);
    if (status === 'excluded') db.prepare("UPDATE devices SET revoked_at = ?, revoked_by = ? WHERE participant_id = ? AND revoked_at IS NULL").run(now(), req.staff.username, p.id);
    db.prepare('INSERT INTO participant_history (participant_id, at, username, role, change, reason) VALUES (?,?,?,?,?,?)')
      .run(p.id, now(), req.staff.username, req.staff.role, `status:${p.status}->${status}`, reason);
  })();
  audit(req, 'participant_status', 'participant', p.id, { from: p.status, to: status, reason });
  res.json({ ok: true });
});
r.post('/participants/:id/reset-devices', requirePerm('participants'), (req, res) => {
  const n = db.prepare('UPDATE devices SET revoked_at = ?, revoked_by = ? WHERE participant_id = ? AND revoked_at IS NULL').run(now(), req.staff.username, req.params.id).changes;
  audit(req, 'devices_reset', 'participant', req.params.id, { devicesRevoked: n });
  res.json({ ok: true, revoked: n });
});
r.delete('/participants/:id', requirePerm('participants'), (req, res) => {
  const p = db.prepare('SELECT * FROM participants WHERE id = ? AND is_preview = 0').get(req.params.id);
  if (!p) return bad(res, 404, 'Participant not found.');
  const reason = str(req.body?.reason, 500);
  if (!reason) return bad(res, 400, 'Please give a reason (it is logged).');
  const summary = {
    code: p.code, schoolId: p.school_id, classId: p.class_id, status: p.status, registeredAt: p.created_at,
    activities: db.prepare('SELECT COUNT(*) n FROM activities WHERE participant_id = ?').get(p.id).n,
    classPoints: db.prepare('SELECT COALESCE(SUM(points_awarded),0) n FROM activities WHERE participant_id = ?').get(p.id).n,
    responseSets: db.prepare('SELECT COUNT(*) n FROM response_sets WHERE participant_id = ?').get(p.id).n,
  };
  db.transaction(() => {
    for (const sql of [
      'DELETE FROM playback_events WHERE participant_id = ?',
      'DELETE FROM activities WHERE participant_id = ?',
      'DELETE FROM playlist_items WHERE participant_id = ?',
      'DELETE FROM playlists WHERE participant_id = ?',
      'DELETE FROM responses WHERE response_set_id IN (SELECT id FROM response_sets WHERE participant_id = ?)',
      'DELETE FROM response_sets WHERE participant_id = ?',
      'DELETE FROM devices WHERE participant_id = ?',
      'DELETE FROM participant_history WHERE participant_id = ?',
      'DELETE FROM participants WHERE id = ?',
    ]) db.prepare(sql).run(p.id);
  })();
  audit(req, 'participant_deleted', 'participant', p.id, { ...summary, reason });
  res.json({ ok: true });
});

// ---------- Individual monthly playlists ----------
const videoTitle = (vid) => {
  const v = dl.publishedVideo(vid);
  if (v) return v.title;
  const row = db.prepare('SELECT draft FROM videos WHERE id = ?').get(vid);
  return row ? JSON.parse(row.draft).title || `Video #${vid}` : `Video #${vid} (deleted)`;
};
function playlistParticipant(req, res) {
  const p = db.prepare('SELECT * FROM participants WHERE id = ? AND is_preview = 0').get(req.params.id);
  if (!p) { bad(res, 404, 'Participant not found.'); return null; }
  return p;
}
function playlistMonth(req, res) {
  const m = db.prepare('SELECT * FROM months WHERE id = ?').get(int(req.params.monthId));
  if (!m) { bad(res, 404, 'Month not found.'); return null; }
  return m;
}
r.get('/participants/:id/playlists', requirePerm('participants'), (req, res) => {
  const p = playlistParticipant(req, res); if (!p) return;
  const months = db.prepare('SELECT * FROM months WHERE archived = 0 OR id IN (SELECT month_id FROM playlists WHERE participant_id = ?) ORDER BY start_date, id').all(p.id);
  const completed = new Map(db.prepare("SELECT video_id, month_id, completed_at FROM activities WHERE participant_id = ? AND status = 'completed'").all(p.id)
    .map((a) => [a.video_id, a]));
  const out = months.map((m) => {
    const pl = db.prepare('SELECT * FROM playlists WHERE participant_id = ? AND month_id = ?').get(p.id, m.id);
    const deliverable = new Set(dl.deliverableIds(m.id));
    const open = dl.openActivity(p.id, m.id);
    let nextFound = false;
    const items = dl.itemsOf(p.id, m.id).map((it, i) => {
      const c = completed.get(it.video_id);
      const servable = it.status === 'pending' && (deliverable.has(it.video_id) || (it.manual && dl.isUsableVideo(it.video_id)));
      let state;
      if (it.status === 'done') state = 'played';
      else if (it.status === 'skipped' || it.status === 'removed') state = it.status;
      else if (open && open.video_id === it.video_id) state = 'in_progress';
      else if (c) state = 'played_elsewhere';
      else if (!servable) state = 'unavailable';
      else if (!nextFound) { state = 'next'; nextFound = true; } else state = 'unplayed';
      return { order: i + 1, videoId: it.video_id, title: videoTitle(it.video_id), status: it.status, state, manual: !!it.manual,
        inPool: deliverable.has(it.video_id), playedAt: it.status === 'done' ? (c?.completed_at || it.status_at) : null, statusAt: it.status_at, addedAt: it.added_at };
    });
    return { month: { id: m.id, label: m.label, start: m.start_date, end: m.end_date, archived: !!m.archived }, generated: !!pl, createdAt: pl?.created_at || null,
      poolSize: deliverable.size, items };
  });
  const addable = db.prepare('SELECT id FROM videos WHERE active = 1 AND archived = 0 AND deleted_at IS NULL AND published_version > 0 ORDER BY id').all()
    .map((v) => ({ id: v.id, title: videoTitle(v.id), months: db.prepare('SELECT month_id FROM month_pool WHERE video_id = ? AND active = 1').all(v.id).map((x) => x.month_id) }));
  res.json({ months: out, videos: addable });
});
function playlistEdit(action, fn) {
  return (req, res) => {
    const p = playlistParticipant(req, res); if (!p) return;
    const m = playlistMonth(req, res); if (!m) return;
    try {
      const details = db.transaction(() => fn(p, m, req))();
      audit(req, action, 'participant', p.id, { monthId: m.id, ...details });
      res.json({ ok: true });
    } catch (e) {
      if (e instanceof dl.PlaylistError) return bad(res, 409, e.message);
      throw e;
    }
  };
}
r.post('/participants/:id/playlists/:monthId/generate', requirePerm('participants'), playlistEdit('playlist_generated', (p, m) => {
  if (db.prepare('SELECT 1 FROM playlists WHERE participant_id = ? AND month_id = ?').get(p.id, m.id)) throw new dl.PlaylistError('The playlist exists already.');
  dl.ensurePlaylist(p, m, cal.today());
  return { videoIds: dl.itemsOf(p.id, m.id).map((i) => i.video_id) };
}));
r.put('/participants/:id/playlists/:monthId/order', requirePerm('participants'), playlistEdit('playlist_reordered', (p, m, req) => {
  const order = Array.isArray(req.body.order) ? req.body.order.map(int) : [];
  dl.reorderPending(p.id, m.id, order);
  return { order };
}));
r.post('/participants/:id/playlists/:monthId/items', requirePerm('participants'), playlistEdit('playlist_video_added', (p, m, req) => {
  const videoId = int(req.body.videoId);
  const position = ['random', 'next', 'end'].includes(req.body.position) ? req.body.position : 'random';
  dl.addItem(p.id, m.id, videoId, position);
  return { videoId, position };
}));
r.delete('/participants/:id/playlists/:monthId/items/:videoId', requirePerm('participants'), playlistEdit('playlist_video_removed', (p, m, req) => {
  const videoId = int(req.params.videoId);
  dl.removeItem(p.id, m.id, videoId);
  return { videoId };
}));

r.get('/reports', requirePerm('participants'), (req, res) => {
  res.json(db.prepare(`SELECT r.*, s.name school, c.name class_name FROM support_reports r LEFT JOIN schools s ON s.id = r.school_id
    LEFT JOIN classes c ON c.id = r.class_id ORDER BY r.status = 'open' DESC, r.id DESC LIMIT 500`).all());
});
r.post('/reports/:id/resolve', requirePerm('participants'), (req, res) => {
  const resolution = str(req.body.resolution, 1000);
  if (!resolution) return bad(res, 400, 'Describe how the report was resolved.');
  db.prepare("UPDATE support_reports SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution = ? WHERE id = ?").run(now(), req.staff.username, resolution, int(req.params.id));
  audit(req, 'report_resolved', 'support_report', req.params.id, { resolution });
  res.json({ ok: true });
});

// ---------- Participant-view preview ----------
r.post('/preview', requirePerm('content'), (req, res) => {
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(int(req.body.classId));
  if (!cls) return bad(res, 400, 'Choose a class to preview.');
  const groupId = int(req.body.groupId);
  // Previews are short-lived staff tests: clear out those older than a week.
  db.transaction(() => deletePreviews('created_at < ?', new Date(Date.now() - 7 * 864e5).toISOString()))();
  const pid = randomId('PREVIEW-');
  db.prepare(`INSERT INTO participants (id, school_id, class_id, code, is_preview, preview_group_id, created_at, updated_at)
    VALUES (?,?,?, 'PREVW1', 1, ?, ?, ?)`).run(pid, cls.school_id, cls.id, groupId, now(), now());
  const token = auth.issueDevice(req, res, pid, { setCookie: false });
  audit(req, 'preview_started', 'participant', pid, { classId: cls.id, groupId });
  res.json({ url: `/?preview=${encodeURIComponent(token)}` });
});

// ---------- Videos ----------
// Uploaded files are served from this site (/media), so only known media extensions are accepted: the browser-supplied
// type alone is not enough (a ".html" or ".js" file claiming to be an image would otherwise be served as a page or script).
const UPLOAD_EXT = {
  file: ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.ogv', '.mpg', '.mpeg', '.3gp'],
  thumbnail: ['.jpg', '.jpeg', '.png', '.webp', '.gif'],
};
const uploadExt = (file) => path.extname(file.originalname).toLowerCase();
class UploadError extends Error { constructor(message) { super(message); this.status = 400; this.expose = true; } }
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, path.join(UPLOAD_DIR, file.fieldname === 'thumbnail' ? 'thumbs' : 'videos')),
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + uploadExt(file)),
  }),
  defParamCharset: 'utf8', // browsers send UTF-8 file names (e.g. "Lügendetektor.mp4")
  limits: { fileSize: 1024 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const thumb = file.fieldname === 'thumbnail';
    const allowed = UPLOAD_EXT[thumb ? 'thumbnail' : 'file'];
    if (!allowed.includes(uploadExt(file)) || !(thumb ? /^image\//.test(file.mimetype) : /^video\//.test(file.mimetype))) {
      return cb(new UploadError(`"${file.originalname}" is not accepted as ${thumb ? 'a thumbnail' : 'a video'}. Allowed file types: ${allowed.join(', ')}.`));
    }
    cb(null, true);
  },
}).fields([{ name: 'file', maxCount: 1 }, { name: 'thumbnail', maxCount: 1 }]);

/** Uploaded video files are stored unchanged; conversion is started separately (POST /videos/:id/convert). */
function takeUpload(req) {
  const f = req.files?.file?.[0];
  return f ? { file: f.filename, originalName: f.originalname, duration: Number(req.body.duration) || null } : null;
}

const TOPICS = ['smoking', 'vaping', 'alcohol', 'other'];
function videoDraftFrom(body, files, up, prev = {}) {
  const opts = [0, 1, 2].map((i) => str(body[`option${i}`] ?? prev.options?.[i], 300));
  const correct = body.correct !== undefined ? int(body.correct) : prev.correct;
  return {
    title: body.title !== undefined ? str(body.title, 200) : prev.title || '',
    topic: TOPICS.includes(body.topic) ? body.topic : prev.topic || 'other',
    file: up?.file || prev.file || null,
    originalName: up?.file ? up.originalName : prev.originalName || null,
    thumb: body.removeThumbnail === '1' ? null : files?.thumbnail?.[0]?.filename || prev.thumb || null,
    // The duration always comes from the file: measured by the browser on upload, or set by a conversion.
    duration: up?.file ? up.duration : prev.duration || null,
    question: body.question !== undefined ? str(body.question, 500) : prev.question || '',
    options: opts,
    correct: [0, 1, 2].includes(correct) ? correct : null,
    feedbackCorrect: body.feedbackCorrect !== undefined ? str(body.feedbackCorrect, 500) : prev.feedbackCorrect || '',
    feedbackIncorrect: body.feedbackIncorrect !== undefined ? str(body.feedbackIncorrect, 500) : prev.feedbackIncorrect || '',
  };
}
function videoErrors(d, videoId) {
  const e = [];
  if (!d.title) e.push('Title is missing.');
  if (videoId != null && media.isPending(videoId)) e.push('The uploaded video file is still being converted.');
  else if (!d.file) e.push('No video file uploaded.');
  if (!d.question) e.push('Quiz question is missing.');
  d.options.forEach((o, i) => { if (!o) e.push(`Answer option ${i + 1} is empty.`); });
  if (d.correct == null) e.push('Select the correct answer.');
  return e;
}
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Deleted videos keep a stub row (so earlier responses stay interpretable) but are invisible and read-only here.
const liveVideo = (id) => db.prepare('SELECT * FROM videos WHERE id = ? AND deleted_at IS NULL').get(int(id));
function videoSummary(v) {
  const draft = JSON.parse(v.draft);
  const pub = v.published_version ? dl.publishedVideo(v.id) : null;
  const { version, videoId, ...pubData } = pub || {};
  const conversion = media.latestJob(v.id);
  return {
    id: v.id, active: !!v.active, archived: !!v.archived, publishedVersion: v.published_version, draft, published: pub ? pubData : null,
    unpublishedChanges: !pub || !sameJson(draft, pubData), errors: videoErrors(draft, v.id), conversion,
    pools: db.prepare('SELECT m.id, m.label FROM month_pool mp JOIN months m ON m.id = mp.month_id WHERE mp.video_id = ? AND mp.active = 1').all(v.id),
    usage: db.prepare('SELECT COUNT(*) n FROM activities WHERE video_id = ? AND is_preview = 0').get(v.id).n,
    updatedAt: v.updated_at,
  };
}
r.get('/videos', requirePerm('content'), (req, res) => {
  res.json({ topics: TOPICS, videos: db.prepare('SELECT * FROM videos WHERE deleted_at IS NULL ORDER BY archived, id DESC').all().map(videoSummary) });
});
r.get('/videos/:id', requirePerm('content'), (req, res) => {
  const v = liveVideo(req.params.id);
  if (!v) return bad(res, 404, 'Video not found.');
  const versions = db.prepare('SELECT version, published_at, published_by, published_role, data FROM video_versions WHERE video_id = ? ORDER BY version DESC').all(v.id)
    .map((x) => ({ ...x, data: JSON.parse(x.data) }));
  res.json({ ...videoSummary(v), versions });
});
r.get('/video-conversion', requirePerm('content'), (req, res) => res.json(media.info()));
r.post('/videos', requirePerm('content'), upload, (req, res) => {
  const up = takeUpload(req);
  const d = videoDraftFrom(req.body, req.files, up);
  const id = db.prepare('INSERT INTO videos (draft, created_at, updated_at) VALUES (?,?,?)').run(JSON.stringify(d), now(), now()).lastInsertRowid;
  audit(req, 'video_created', 'video', id, { title: d.title });
  res.json({ id });
});
r.put('/videos/:id', requirePerm('content'), upload, (req, res) => {
  const v = liveVideo(req.params.id);
  if (!v) return bad(res, 404, 'Video not found.');
  const up = takeUpload(req);
  if (up) media.cancel(v.id); // a pending conversion of the previous file must not replace the new upload
  const d = videoDraftFrom(req.body, req.files, up, JSON.parse(v.draft));
  db.prepare('UPDATE videos SET draft = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(d), now(), v.id);
  audit(req, 'video_draft_saved', 'video', v.id, { draft: d });
  res.json({ ok: true });
});
// Converts the draft's current file for iPad playback (operator-triggered, e.g. for a file that did not play on iPads).
// force: re-encode even if the file already looks compatible.
r.post('/videos/:id/convert', requirePerm('content'), async (req, res, next) => {
  const v = liveVideo(req.params.id);
  if (!v) return bad(res, 404, 'Video not found.');
  if (!media.info().enabled) return bad(res, 400, `Video conversion is not available on this server: ${media.info().reason}`);
  if (media.isPending(v.id)) return bad(res, 409, 'This video is already being converted.');
  const d = JSON.parse(v.draft);
  if (!d.file || !fs.existsSync(path.join(media.VIDEO_DIR, path.basename(d.file)))) return bad(res, 400, 'The draft has no video file to convert.');
  const force = !!req.body?.force;
  let jobId;
  try { jobId = await media.enqueue(v.id, d.file, d.originalName || d.file, req.staff, { force }); } catch (e) { return next(e); }
  if (jobId == null) return bad(res, 409, 'The conversion was cancelled (the video was changed meanwhile).');
  audit(req, 'video_conversion_requested', 'video', v.id, { jobId, file: d.file, force });
  res.json({ ok: true });
});
r.post('/videos/:id/publish', requirePerm('content'), (req, res) => {
  const v = liveVideo(req.params.id);
  if (!v) return bad(res, 404, 'Video not found.');
  const d = JSON.parse(v.draft);
  const errors = videoErrors(d, v.id);
  if (errors.length) return bad(res, 400, 'The draft cannot be published yet.', { errors });
  const cur = v.published_version ? dl.publishedVideo(v.id) : null;
  if (cur) { const { version, videoId, ...data } = cur; if (sameJson(data, d)) return bad(res, 400, 'There are no unpublished changes.'); }
  const ver = v.published_version + 1;
  db.transaction(() => {
    db.prepare('INSERT INTO video_versions (video_id, version, data, published_at, published_by, published_role) VALUES (?,?,?,?,?,?)')
      .run(v.id, ver, JSON.stringify(d), now(), req.staff.username, req.staff.role);
    db.prepare('UPDATE videos SET published_version = ?, updated_at = ? WHERE id = ?').run(ver, now(), v.id);
  })();
  audit(req, 'video_published', 'video', v.id, { version: ver, answerKeyChanged: cur ? cur.correct !== d.correct : null, data: d });
  res.json({ ok: true, version: ver });
});
r.post('/videos/:id/discard-draft', requirePerm('content'), (req, res) => {
  const v = liveVideo(req.params.id);
  if (!v || !v.published_version) return bad(res, 400, 'Nothing to revert to.');
  const { version, videoId, ...data } = dl.publishedVideo(v.id);
  media.cancel(v.id); // a pending conversion would otherwise bring the discarded upload back
  db.prepare('UPDATE videos SET draft = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), now(), v.id);
  audit(req, 'video_draft_discarded', 'video', v.id);
  res.json({ ok: true });
});
r.post('/videos/:id/active', requirePerm('content'), (req, res) => {
  const v = liveVideo(req.params.id);
  if (!v) return bad(res, 404, 'Video not found.');
  const active = req.body.active ? 1 : 0;
  if (active && !v.published_version) return bad(res, 400, 'Publish the video before activating it.');
  if (active && v.archived) return bad(res, 400, 'Restore the video from the archive first.');
  db.transaction(() => {
    db.prepare('UPDATE videos SET active = ?, updated_at = ? WHERE id = ?').run(active, now(), v.id);
    if (active) dl.syncPlaylists(db.prepare('SELECT month_id FROM month_pool WHERE video_id = ? AND active = 1').all(v.id).map((x) => x.month_id));
  })();
  audit(req, active ? 'video_activated' : 'video_deactivated', 'video', v.id);
  res.json({ ok: true });
});
r.post('/videos/:id/archive', requirePerm('content'), (req, res) => {
  const v = liveVideo(req.params.id);
  if (!v) return bad(res, 404, 'Video not found.');
  const archived = req.body.archived === false ? 0 : 1;
  db.transaction(() => {
    db.prepare('UPDATE videos SET archived = ?, active = CASE WHEN ? = 1 THEN 0 ELSE active END, updated_at = ? WHERE id = ?').run(archived, archived, now(), v.id);
    if (archived) db.prepare('UPDATE month_pool SET active = 0, removed_at = ? WHERE video_id = ? AND active = 1').run(now(), v.id);
  })();
  audit(req, archived ? 'video_archived' : 'video_restored', 'video', v.id);
  res.json({ ok: true });
});
r.delete('/videos/:id', requirePerm('content'), (req, res) => {
  const v = liveVideo(req.params.id);
  if (!v) return bad(res, 404, 'Video not found.');
  const title = JSON.parse(v.draft).title || `Video #${v.id}`;
  const usage = {
    activities: db.prepare('SELECT COUNT(*) n FROM activities WHERE video_id = ? AND is_preview = 0').get(v.id).n,
    quizAnswers: db.prepare('SELECT COUNT(*) n FROM activities WHERE video_id = ? AND is_preview = 0 AND answer_index IS NOT NULL').get(v.id).n,
    classPoints: db.prepare('SELECT COALESCE(SUM(points_awarded),0) n FROM activities WHERE video_id = ? AND is_preview = 0').get(v.id).n,
  };
  const reason = str(req.body?.reason, 500);
  if (usage.activities && !reason) return bad(res, 400, 'This video has been shown to participants. Please give a reason (it is logged).');
  const files = new Set();
  const collect = (d) => { if (d.file) files.add(`videos/${path.basename(d.file)}`); if (d.thumb) files.add(`thumbs/${path.basename(d.thumb)}`); };
  collect(JSON.parse(v.draft));
  db.prepare('SELECT data FROM video_versions WHERE video_id = ?').all(v.id).forEach((x) => collect(JSON.parse(x.data)));
  const t = now();
  media.cancel(v.id);
  db.transaction(() => {
    // Preview (staff test) activities are not study data.
    db.prepare('DELETE FROM playback_events WHERE activity_id IN (SELECT id FROM activities WHERE video_id = ? AND is_preview = 1)').run(v.id);
    db.prepare('DELETE FROM activities WHERE video_id = ? AND is_preview = 1').run(v.id);
    db.prepare('DELETE FROM month_pool WHERE video_id = ?').run(v.id);
    if (!usage.activities) {
      // Never shown: remove completely.
      db.prepare('DELETE FROM playlist_items WHERE video_id = ?').run(v.id);
      db.prepare('DELETE FROM video_versions WHERE video_id = ?').run(v.id);
      db.prepare('DELETE FROM video_jobs WHERE video_id = ?').run(v.id);
      db.prepare('DELETE FROM videos WHERE id = ?').run(v.id);
    } else {
      // Shown before: remove the video and its files from the app, keep participants' activities, points and answers
      // together with the published versions (title, question, answer key) so exports stay interpretable.
      db.prepare("UPDATE playlist_items SET status = 'removed', status_at = ? WHERE video_id = ? AND status = 'pending'").run(t, v.id);
      db.prepare('UPDATE videos SET active = 0, archived = 1, deleted_at = ?, updated_at = ? WHERE id = ?').run(t, t, v.id);
    }
  })();
  for (const f of files) fs.rm(path.join(UPLOAD_DIR, f), { force: true }, () => {});
  audit(req, 'video_deleted', 'video', v.id, { title, ...usage, keptParticipantData: !!usage.activities, reason: reason || null });
  res.json({ ok: true, keptParticipantData: !!usage.activities });
});

// ---------- Months & pools ----------
r.get('/months', requirePerm('content'), (req, res) => {
  const months = db.prepare('SELECT * FROM months ORDER BY archived, start_date, id').all();
  res.json(months.map((m) => ({
    ...m,
    pool: db.prepare(`SELECT mp.video_id, mp.active, mp.added_at, mp.removed_at FROM month_pool mp WHERE mp.month_id = ? ORDER BY mp.added_at`).all(m.id),
    deliverable: dl.deliverableIds(m.id).length,
  })));
});
function monthBody(req, res, m = {}) {
  const label = req.body.label !== undefined ? str(req.body.label, 100) : m.label;
  const start = req.body.startDate !== undefined ? req.body.startDate || null : m.start_date;
  const end = req.body.endDate !== undefined ? req.body.endDate || null : m.end_date;
  if (!label) { bad(res, 400, 'Label is required.'); return null; }
  if ((start && !cal.isDate(start)) || (end && !cal.isDate(end)) || (start && end && start > end)) { bad(res, 400, 'Please enter a valid date range.'); return null; }
  const overlap = db.prepare('SELECT label FROM months WHERE archived = 0 AND id <> ? AND start_date <= ? AND end_date >= ?').get(m.id || 0, end || '9999', start || '0000');
  if (start && end && overlap) { bad(res, 409, `The date range overlaps with "${overlap.label}".`); return null; }
  return { label, start, end };
}
r.post('/months', requirePerm('content'), (req, res) => {
  const b = monthBody(req, res); if (!b) return;
  const id = db.prepare('INSERT INTO months (label, start_date, end_date, created_at) VALUES (?,?,?,?)').run(b.label, b.start, b.end, now()).lastInsertRowid;
  audit(req, 'month_created', 'month', id, b);
  res.json({ id });
});
r.put('/months/:id', requirePerm('content'), (req, res) => {
  const m = db.prepare('SELECT * FROM months WHERE id = ?').get(int(req.params.id));
  if (!m) return bad(res, 404, 'Month not found.');
  const b = monthBody(req, res, m); if (!b) return;
  const archived = req.body.archived !== undefined ? (req.body.archived ? 1 : 0) : m.archived;
  db.prepare('UPDATE months SET label = ?, start_date = ?, end_date = ?, archived = ? WHERE id = ?').run(b.label, b.start, b.end, archived, m.id);
  audit(req, 'month_updated', 'month', m.id, { before: m, after: { ...b, archived } });
  res.json({ ok: true });
});
r.post('/months/:id/pool', requirePerm('content'), (req, res) => {
  const m = db.prepare('SELECT * FROM months WHERE id = ?').get(int(req.params.id));
  const ids = (Array.isArray(req.body.videoIds) ? req.body.videoIds : [req.body.videoId]).map(int).filter(Boolean);
  if (!m || !ids.length) return bad(res, 400, 'Month and video are required.');
  const inPool = !!req.body.inPool;
  const changed = db.transaction(() => ids.map((vid) => {
    const v = db.prepare('SELECT * FROM videos WHERE id = ? AND deleted_at IS NULL').get(vid);
    if (!v || (inPool && v.archived)) return null;
    const row = db.prepare('SELECT * FROM month_pool WHERE month_id = ? AND video_id = ?').get(m.id, vid);
    if (inPool) {
      if (!row) db.prepare('INSERT INTO month_pool (month_id, video_id, active, added_at) VALUES (?,?,1,?)').run(m.id, vid, now());
      else if (!row.active) db.prepare('UPDATE month_pool SET active = 1, added_at = ?, removed_at = NULL WHERE month_id = ? AND video_id = ?').run(now(), m.id, vid);
      else return null;
    } else {
      if (!row || !row.active) return null;
      db.prepare('UPDATE month_pool SET active = 0, removed_at = ? WHERE month_id = ? AND video_id = ?').run(now(), m.id, vid);
    }
    return vid;
  }).filter(Boolean))();
  // New pool videos go into every existing playlist of this month right away (random position among unplayed items).
  if (inPool && changed.length) db.transaction(() => dl.syncPlaylists([m.id]))();
  if (changed.length) audit(req, inPool ? 'pool_videos_added' : 'pool_videos_removed', 'month', m.id, { videoIds: changed });
  res.json({ ok: true, changed: changed.length });
});

// ---------- Student app texts ----------
r.get('/texts', requirePerm('content'), (req, res) => {
  res.json({ codeLabel: getSetting('codeLabel') });
});
r.put('/texts', requirePerm('content'), (req, res) => {
  const codeLabel = str(req.body.codeLabel, 200);
  if (!codeLabel) return bad(res, 400, 'The text for the code field must not be empty.');
  const before = getSetting('codeLabel');
  if (before !== codeLabel) {
    setSetting('codeLabel', codeLabel);
    audit(req, 'student_texts_updated', 'settings', null, { before: { codeLabel: before }, after: { codeLabel } });
  }
  res.json({ ok: true });
});

// ---------- Calendar & delivery settings ----------
r.get('/calendar', requirePerm('content'), (req, res) => {
  const s = settings();
  res.json({
    settings: { timezone: s.timezone, pilotStart: s.pilotStart, pilotEnd: s.pilotEnd, missedDays: s.missedDays, resumeDuringPauses: s.resumeDuringPauses },
    pauses: db.prepare('SELECT p.*, s.name school FROM pauses p LEFT JOIN schools s ON s.id = p.school_id ORDER BY start_date').all(),
    schools: db.prepare('SELECT id, name, weekdays FROM schools WHERE archived = 0 ORDER BY name').all(),
  });
});
r.put('/calendar/settings', requirePerm('content'), (req, res) => {
  const b = req.body;
  const tz = str(b.timezone, 60) || 'Europe/Berlin';
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { return bad(res, 400, 'Unknown time zone.'); }
  for (const k of ['pilotStart', 'pilotEnd']) if (b[k] && !cal.isDate(b[k])) return bad(res, 400, 'Please enter valid pilot dates.');
  if (b.pilotStart && b.pilotEnd && b.pilotStart > b.pilotEnd) return bad(res, 400, 'Pilot start must be before pilot end.');
  const before = settings();
  const next = { timezone: tz, pilotStart: b.pilotStart || null, pilotEnd: b.pilotEnd || null,
    missedDays: b.missedDays === 'skip' ? 'skip' : 'catch_up', resumeDuringPauses: !!b.resumeDuringPauses };
  for (const [k, v] of Object.entries(next)) setSetting(k, v);
  audit(req, 'calendar_settings_updated', 'settings', null, { before: Object.fromEntries(Object.keys(next).map((k) => [k, before[k]])), after: next });
  res.json({ ok: true });
});
r.post('/pauses', requirePerm('content'), (req, res) => {
  const { startDate, endDate } = req.body;
  if (!cal.isDate(startDate) || !cal.isDate(endDate) || startDate > endDate) return bad(res, 400, 'Please enter a valid date range.');
  const id = db.prepare('INSERT INTO pauses (school_id, start_date, end_date, label, created_at) VALUES (?,?,?,?,?)')
    .run(int(req.body.schoolId), startDate, endDate, str(req.body.label, 100), now()).lastInsertRowid;
  audit(req, 'pause_created', 'pause', id, req.body);
  res.json({ id });
});
r.delete('/pauses/:id', requirePerm('content'), (req, res) => {
  const p = db.prepare('SELECT * FROM pauses WHERE id = ?').get(int(req.params.id));
  db.prepare('DELETE FROM pauses WHERE id = ?').run(int(req.params.id));
  audit(req, 'pause_deleted', 'pause', req.params.id, p);
  res.json({ ok: true });
});
r.get('/calendar/days', requirePerm('content'), (req, res) => {
  const c = cal.loadCalendar();
  const school = db.prepare('SELECT * FROM schools WHERE id = ?').get(int(req.query.school));
  if (!school) return bad(res, 404, 'School not found.');
  const starts = [c.s.pilotStart, ...c.months.map((m) => m.start_date)].filter(Boolean).sort();
  const ends = [c.s.pilotEnd, ...c.months.map((m) => m.end_date)].filter(Boolean).sort();
  const from = starts[0] || cal.today(); const to = ends[ends.length - 1] || cal.addDays(from, 70);
  const days = [];
  for (let d = from; d <= to && days.length < 370; d = cal.addDays(d, 1)) {
    const st = cal.dayStatus(school, d, c);
    days.push({ date: d, weekday: cal.weekday(d), active: st.active, reason: st.reason || null, label: st.label || null, month: st.month?.label || cal.monthFor(d, c)?.label || null });
  }
  res.json({ school: school.name, days, activeDays: days.filter((d) => d.active).length });
});

// ---------- Questionnaires ----------
function qSummary(q) {
  const draft = JSON.parse(q.draft);
  const { config, errors, warnings } = qn.normalizeConfig(draft);
  const latest = q.published_version ? qn.versionConfig(q.id, q.published_version) : null;
  return {
    id: q.id, active: !!q.active, archived: !!q.archived, publishedVersion: q.published_version, title: draft.title || '(untitled)',
    questionCount: (draft.questions || []).length, scoring: draft.scoring?.method || 'none', errors, warnings,
    unpublishedChanges: !latest || !sameJson(config, latest), updatedAt: q.updated_at,
    responseSets: db.prepare("SELECT COUNT(*) n FROM response_sets WHERE questionnaire_id = ? AND is_preview = 0").get(q.id).n,
  };
}
function adminRows(qid) {
  return db.prepare(`SELECT a.*, (SELECT COUNT(*) FROM response_sets rs WHERE rs.administration_id = a.id AND rs.status = 'completed' AND rs.is_preview = 0) completed,
      (SELECT COUNT(*) FROM response_sets rs WHERE rs.administration_id = a.id AND rs.status <> 'completed' AND rs.is_preview = 0) interrupted
    FROM administrations a WHERE (? IS NULL OR a.questionnaire_id = ?) ORDER BY a.archived, a.sort, a.id`).all(qid, qid)
    .map((a) => ({ ...a, target: JSON.parse(a.target) }));
}
r.get('/questionnaires', requirePerm('content'), (req, res) => {
  res.json({
    questionnaires: db.prepare('SELECT * FROM questionnaires ORDER BY archived, id DESC').all().map(qSummary),
    administrations: adminRows(null),
    types: qn.QUESTION_TYPES, methods: qn.SCORING_METHODS, missing: qn.MISSING_RULES,
  });
});
r.get('/questionnaires/:id', requirePerm('content'), (req, res) => {
  const q = db.prepare('SELECT * FROM questionnaires WHERE id = ?').get(int(req.params.id));
  if (!q) return bad(res, 404, 'Questionnaire not found.');
  res.json({
    ...qSummary(q), draft: JSON.parse(q.draft),
    versions: db.prepare('SELECT version, published_at, published_by, published_role FROM questionnaire_versions WHERE questionnaire_id = ? ORDER BY version DESC').all(q.id),
    administrations: adminRows(q.id), types: qn.QUESTION_TYPES, methods: qn.SCORING_METHODS, missing: qn.MISSING_RULES,
  });
});
r.get('/questionnaires/:id/versions/:v', requirePerm('content'), (req, res) => {
  const c = qn.versionConfig(int(req.params.id), int(req.params.v));
  if (!c) return bad(res, 404, 'Version not found.');
  res.json(c);
});
r.post('/questionnaires', requirePerm('content'), (req, res) => {
  const cfg = qn.defaultConfig(str(req.body.title, 300) || 'New questionnaire');
  cfg.questions.push(qn.newQuestion('scale5'));
  const id = db.prepare('INSERT INTO questionnaires (draft, created_at, updated_at) VALUES (?,?,?)').run(JSON.stringify(cfg), now(), now()).lastInsertRowid;
  audit(req, 'questionnaire_created', 'questionnaire', id, { title: cfg.title });
  res.json({ id });
});
r.post('/questionnaires/:id/copy', requirePerm('content'), (req, res) => {
  const q = db.prepare('SELECT * FROM questionnaires WHERE id = ?').get(int(req.params.id));
  if (!q) return bad(res, 404, 'Questionnaire not found.');
  const cfg = JSON.parse(q.draft); cfg.title = `${cfg.title} (copy)`;
  const id = db.prepare('INSERT INTO questionnaires (draft, created_at, updated_at) VALUES (?,?,?)').run(JSON.stringify(cfg), now(), now()).lastInsertRowid;
  audit(req, 'questionnaire_copied', 'questionnaire', id, { from: q.id });
  res.json({ id });
});
r.put('/questionnaires/:id/draft', requirePerm('content'), (req, res) => {
  const q = db.prepare('SELECT * FROM questionnaires WHERE id = ?').get(int(req.params.id));
  if (!q) return bad(res, 404, 'Questionnaire not found.');
  const { config, errors, warnings } = qn.normalizeConfig(req.body.config);
  db.prepare('UPDATE questionnaires SET draft = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(config), now(), q.id);
  audit(req, 'questionnaire_draft_saved', 'questionnaire', q.id, { title: config.title, questions: config.questions.length });
  res.json({ ok: true, config, errors, warnings });
});
r.post('/questionnaires/:id/publish', requirePerm('content'), (req, res) => {
  const q = db.prepare('SELECT * FROM questionnaires WHERE id = ?').get(int(req.params.id));
  if (!q) return bad(res, 404, 'Questionnaire not found.');
  const { config, errors } = qn.normalizeConfig(JSON.parse(q.draft));
  if (errors.length) return bad(res, 400, 'The draft cannot be published yet.', { errors });
  const latest = q.published_version ? qn.versionConfig(q.id, q.published_version) : null;
  if (latest && sameJson(latest, config)) return bad(res, 400, 'There are no unpublished changes.');
  const ver = q.published_version + 1;
  db.transaction(() => {
    db.prepare('INSERT INTO questionnaire_versions (questionnaire_id, version, config, published_at, published_by, published_role) VALUES (?,?,?,?,?,?)')
      .run(q.id, ver, JSON.stringify(config), now(), req.staff.username, req.staff.role);
    db.prepare('UPDATE questionnaires SET published_version = ?, draft = ?, updated_at = ? WHERE id = ?').run(ver, JSON.stringify(config), now(), q.id);
  })();
  audit(req, 'questionnaire_published', 'questionnaire', q.id, { version: ver, config });
  res.json({ ok: true, version: ver });
});
r.post('/questionnaires/:id/discard-draft', requirePerm('content'), (req, res) => {
  const q = db.prepare('SELECT * FROM questionnaires WHERE id = ?').get(int(req.params.id));
  if (!q || !q.published_version) return bad(res, 400, 'Nothing to revert to.');
  db.prepare('UPDATE questionnaires SET draft = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(qn.versionConfig(q.id, q.published_version)), now(), q.id);
  audit(req, 'questionnaire_draft_discarded', 'questionnaire', q.id);
  res.json({ ok: true });
});
r.post('/questionnaires/:id/active', requirePerm('content'), (req, res) => {
  const q = db.prepare('SELECT * FROM questionnaires WHERE id = ?').get(int(req.params.id));
  if (!q) return bad(res, 404, 'Questionnaire not found.');
  const active = req.body.active ? 1 : 0;
  if (active && !q.published_version) return bad(res, 400, 'Publish the questionnaire before activating it.');
  if (active && q.archived) return bad(res, 400, 'Restore the questionnaire from the archive first.');
  db.prepare('UPDATE questionnaires SET active = ?, updated_at = ? WHERE id = ?').run(active, now(), q.id);
  audit(req, active ? 'questionnaire_activated' : 'questionnaire_deactivated', 'questionnaire', q.id);
  res.json({ ok: true });
});
r.post('/questionnaires/:id/archive', requirePerm('content'), (req, res) => {
  const q = db.prepare('SELECT * FROM questionnaires WHERE id = ?').get(int(req.params.id));
  if (!q) return bad(res, 404, 'Questionnaire not found.');
  const archived = req.body.archived === false ? 0 : 1;
  db.prepare('UPDATE questionnaires SET archived = ?, active = CASE WHEN ? = 1 THEN 0 ELSE active END, updated_at = ? WHERE id = ?').run(archived, archived, now(), q.id);
  audit(req, archived ? 'questionnaire_archived' : 'questionnaire_restored', 'questionnaire', q.id);
  res.json({ ok: true });
});
r.delete('/questionnaires/:id', requirePerm('content'), (req, res) => {
  const id = int(req.params.id);
  if (db.prepare('SELECT COUNT(*) n FROM response_sets WHERE questionnaire_id = ? AND is_preview = 0').get(id).n) return bad(res, 409, 'Responses have been stored for this questionnaire. It can only be archived.');
  db.transaction(() => {
    // Only staff preview answers can be left at this point.
    db.prepare('DELETE FROM responses WHERE response_set_id IN (SELECT id FROM response_sets WHERE questionnaire_id = ?)').run(id);
    db.prepare('DELETE FROM response_sets WHERE questionnaire_id = ?').run(id);
    db.prepare('DELETE FROM administrations WHERE questionnaire_id = ?').run(id);
    db.prepare('DELETE FROM questionnaire_versions WHERE questionnaire_id = ?').run(id);
    db.prepare('DELETE FROM questionnaires WHERE id = ?').run(id);
  })();
  audit(req, 'questionnaire_deleted', 'questionnaire', id);
  res.json({ ok: true });
});
r.post('/questionnaires/score-preview', requirePerm('content'), (req, res) => {
  const { config, errors, warnings } = qn.normalizeConfig(req.body.config);
  res.json({ ...qn.scoreConfig(config, req.body.answers || {}), errors, warnings });
});

function adminBody(req, res, a = {}) {
  const b = req.body;
  const label = b.label !== undefined ? str(b.label, 200) : a.label;
  if (!label) { bad(res, 400, 'Label is required.'); return null; }
  const from = b.availableFrom !== undefined ? b.availableFrom || null : a.available_from;
  const until = b.availableUntil !== undefined ? b.availableUntil || null : a.available_until;
  if ((from && !cal.isDate(from)) || (until && !cal.isDate(until)) || (from && until && from > until)) { bad(res, 400, 'Please enter a valid availability window.'); return null; }
  let target = a.target ? JSON.parse(a.target) : { mode: 'all' };
  if (b.target) {
    const ids = (x) => (Array.isArray(x) ? x.map(int).filter(Boolean) : []);
    target = b.target.mode === 'selected' ? { mode: 'selected', schools: ids(b.target.schools), classes: ids(b.target.classes), groups: ids(b.target.groups) } : { mode: 'all' };
  }
  return {
    label, from, until, target,
    active: b.active !== undefined ? (b.active ? 1 : 0) : a.active ?? 0,
    required: b.required !== undefined ? (b.required ? 1 : 0) : a.required ?? 0,
    sort: b.sort !== undefined ? int(b.sort) ?? 0 : a.sort ?? 0,
  };
}
r.post('/administrations', requirePerm('content'), (req, res) => {
  const q = db.prepare('SELECT * FROM questionnaires WHERE id = ?').get(int(req.body.questionnaireId));
  if (!q) return bad(res, 404, 'Questionnaire not found.');
  const b = adminBody(req, res); if (!b) return;
  const id = db.prepare(`INSERT INTO administrations (questionnaire_id, label, available_from, available_until, active, required, sort, target, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(q.id, b.label, b.from, b.until, b.active, b.required, b.sort, JSON.stringify(b.target), now()).lastInsertRowid;
  audit(req, 'administration_created', 'administration', id, { questionnaireId: q.id, ...b });
  res.json({ id });
});
r.put('/administrations/:id', requirePerm('content'), (req, res) => {
  const a = db.prepare('SELECT * FROM administrations WHERE id = ?').get(int(req.params.id));
  if (!a) return bad(res, 404, 'Administration not found.');
  const b = adminBody(req, res, a); if (!b) return;
  const archived = req.body.archived !== undefined ? (req.body.archived ? 1 : 0) : a.archived;
  db.prepare('UPDATE administrations SET label = ?, available_from = ?, available_until = ?, active = ?, required = ?, sort = ?, target = ?, archived = ? WHERE id = ?')
    .run(b.label, b.from, b.until, archived ? 0 : b.active, b.required, b.sort, JSON.stringify(b.target), archived, a.id);
  audit(req, 'administration_updated', 'administration', a.id, { before: { ...a, target: JSON.parse(a.target) }, after: { ...b, archived } });
  res.json({ ok: true });
});
r.delete('/administrations/:id', requirePerm('content'), (req, res) => {
  const id = int(req.params.id);
  if (db.prepare('SELECT COUNT(*) n FROM response_sets WHERE administration_id = ? AND is_preview = 0').get(id).n) return bad(res, 409, 'Responses exist for this administration. Archive it instead.');
  db.transaction(() => {
    db.prepare('DELETE FROM responses WHERE response_set_id IN (SELECT id FROM response_sets WHERE administration_id = ?)').run(id);
    db.prepare('DELETE FROM response_sets WHERE administration_id = ?').run(id);
    db.prepare('DELETE FROM administrations WHERE id = ?').run(id);
  })();
  audit(req, 'administration_deleted', 'administration', id);
  res.json({ ok: true });
});

// ---------- Ranking ----------
r.get('/ranking', requirePerm('ranking_view'), (req, res) => {
  const s = settings();
  const schoolId = int(req.query.school);
  const canEdit = req.staff.perms.includes('ranking_edit');
  res.json({
    methods: RANKING_METHODS, draft: canEdit ? s.rankingDraft : null, published: s.rankingPublished, canEdit,
    preview: canEdit ? computeRanking(s.rankingDraft, { schoolId }) : null,
    current: s.rankingPublished ? computeRanking(s.rankingPublished, { schoolId }) : null,
    classes: computeRanking({ method: 'total' }).rows.map((r) => ({ classId: r.classId, school: r.school, className: r.className, schoolId: r.schoolId })),
    schools: db.prepare('SELECT id, name FROM schools WHERE archived = 0 ORDER BY name').all(),
    log: db.prepare('SELECT * FROM ranking_log ORDER BY id DESC LIMIT 50').all().map((l) => ({ ...l, config: JSON.parse(l.config) })),
  });
});
r.put('/ranking/draft', requirePerm('ranking_edit'), (req, res) => {
  const b = req.body;
  if ((b.periodStart && !cal.isDate(b.periodStart)) || (b.periodEnd && !cal.isDate(b.periodEnd))) return bad(res, 400, 'Please enter valid reporting dates.');
  const denominators = {};
  for (const [k, v] of Object.entries(b.denominators || {})) { const n = int(v); if (n && n > 0) denominators[k] = n; }
  const draft = { method: RANKING_METHODS[b.method] ? b.method : 'total', periodStart: b.periodStart || null, periodEnd: b.periodEnd || null, denominators };
  setSetting('rankingDraft', draft);
  db.prepare('INSERT INTO ranking_log (at, username, role, action, config) VALUES (?,?,?,?,?)').run(now(), req.staff.username, req.staff.role, 'draft_saved', JSON.stringify(draft));
  audit(req, 'ranking_draft_saved', 'ranking', null, draft);
  res.json({ ok: true });
});
r.post('/ranking/publish', requirePerm('ranking_edit'), (req, res) => {
  const draft = getSetting('rankingDraft');
  if (draft.method === 'per_participant') {
    const missing = computeRanking(draft).rows.filter((x) => x.denominator == null);
    if (missing.length) return bad(res, 400, `Set the eligible participant count for every class first (${missing.length} missing).`);
  }
  setSetting('rankingPublished', draft);
  db.prepare('INSERT INTO ranking_log (at, username, role, action, config) VALUES (?,?,?,?,?)').run(now(), req.staff.username, req.staff.role, 'published', JSON.stringify(draft));
  audit(req, 'ranking_published', 'ranking', null, draft);
  res.json({ ok: true });
});
r.post('/ranking/unpublish', requirePerm('ranking_edit'), (req, res) => {
  const pub = getSetting('rankingPublished');
  setSetting('rankingPublished', null);
  db.prepare('INSERT INTO ranking_log (at, username, role, action, config) VALUES (?,?,?,?,?)').run(now(), req.staff.username, req.staff.role, 'unpublished', JSON.stringify(pub || {}));
  audit(req, 'ranking_unpublished', 'ranking', null);
  res.json({ ok: true });
});

// ---------- Exports ----------
r.get('/export/options', requirePerm('export'), (req, res) => {
  res.json({
    files: Object.keys(exp.FILES),
    schools: db.prepare('SELECT id, name FROM schools ORDER BY name').all(),
    classes: db.prepare('SELECT id, name, school_id FROM classes ORDER BY name').all(),
    groups: db.prepare('SELECT id, name, kind FROM study_groups ORDER BY id').all(),
    administrations: db.prepare('SELECT a.id, a.label, a.questionnaire_id FROM administrations a ORDER BY a.id').all(),
  });
});
r.get('/export/:file', requirePerm('export'), (req, res) => {
  const f = exp.parseFilters(req.query);
  const stamp = new Date().toISOString().slice(0, 10);
  if (req.params.file === 'all.zip') {
    const files = Object.entries(exp.FILES).map(([name, fn]) => ({ name, data: fn(f) }));
    files.push({ name: 'filters.json', data: JSON.stringify({ ...f, exportedAt: new Date().toISOString(), exportedBy: req.staff.username }, null, 2) });
    audit(req, 'export', 'export', 'all.zip', f);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="hdm_export_${stamp}.zip"`);
    return res.send(exp.zip(files));
  }
  const fn = exp.FILES[req.params.file];
  if (!fn) return bad(res, 404, 'Unknown export file.');
  audit(req, 'export', 'export', req.params.file, f);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="hdm_${stamp}_${req.params.file}"`);
  res.send(fn(f));
});

// ---------- Audit log ----------
r.get('/audit', requirePerm('audit'), (req, res) => {
  const limit = Math.min(int(req.query.limit) || 200, 2000);
  res.json(db.prepare(`SELECT * FROM audit_log WHERE (? = '' OR entity = ?) ORDER BY id DESC LIMIT ?`).all(str(req.query.entity), str(req.query.entity), limit));
});

// ---------- Staff users ----------
r.get('/users', requirePerm('users'), (req, res) => {
  res.json({ roles: auth.ROLES, users: db.prepare('SELECT id, username, role, active, created_at FROM staff ORDER BY username').all() });
});
r.post('/users', requirePerm('users'), (req, res) => {
  const username = str(req.body.username, 60); const role = req.body.role;
  if (!/^[A-Za-z0-9._-]{3,60}$/.test(username)) return bad(res, 400, 'Username: 3–60 letters, digits, dot, dash or underscore.');
  if (!auth.ROLES[role]) return bad(res, 400, 'Choose a role.');
  if (String(req.body.password || '').length < 10) return bad(res, 400, 'The password must have at least 10 characters.');
  if (db.prepare('SELECT id FROM staff WHERE username = ?').get(username)) return bad(res, 409, 'This username exists already.');
  const id = db.prepare('INSERT INTO staff (username, password_hash, role, created_at) VALUES (?,?,?,?)').run(username, auth.hashPassword(req.body.password), role, now()).lastInsertRowid;
  audit(req, 'user_created', 'staff', id, { username, role });
  res.json({ id });
});
r.put('/users/:id', requirePerm('users'), (req, res) => {
  const u = db.prepare('SELECT * FROM staff WHERE id = ?').get(int(req.params.id));
  if (!u) return bad(res, 404, 'User not found.');
  const role = auth.ROLES[req.body.role] ? req.body.role : u.role;
  const active = req.body.active !== undefined ? (req.body.active ? 1 : 0) : u.active;
  if (u.id === req.staff.id && (role !== 'admin' || !active)) return bad(res, 400, 'You cannot remove your own administrator access.');
  if (req.body.password) {
    if (String(req.body.password).length < 10) return bad(res, 400, 'The password must have at least 10 characters.');
    db.prepare('UPDATE staff SET password_hash = ? WHERE id = ?').run(auth.hashPassword(req.body.password), u.id);
  }
  db.prepare('UPDATE staff SET role = ?, active = ? WHERE id = ?').run(role, active, u.id);
  // A disabled account or a reset password ends that user's sessions (except the admin's own current one).
  if (!active || req.body.password) db.prepare('DELETE FROM staff_sessions WHERE staff_id = ? AND token <> ?').run(u.id, req.staffToken);
  audit(req, 'user_updated', 'staff', u.id, { role, active, passwordReset: !!req.body.password });
  res.json({ ok: true });
});

module.exports = r;
