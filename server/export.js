'use strict';
const zlib = require('zlib');
const { db, settings } = require('./db');
const cal = require('./calendar');
const { computeRanking, RANKING_METHODS } = require('./ranking');

// ---------- CSV + ZIP helpers ----------
function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'boolean' ? (v ? '1' : '0') : String(v);
  // Spreadsheet formula injection: quoting does not stop Excel from evaluating "=…", so text starting with
  // = + - @ (or a tab / carriage return) gets a leading apostrophe. Plain numbers such as -1 are left alone.
  if (/^[=+\-@\t\r]/.test(s) && (typeof v !== 'number' && (s.trim() === '' || isNaN(Number(s))))) s = "'" + s;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(columns, rows) {
  const lines = [columns.map(csvCell).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
/** Minimal ZIP writer (deflate). files: [{ name, data: Buffer|string }] */
function zip(files) {
  const parts = []; const central = []; let offset = 0;
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const comp = zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    parts.push(local, name, comp);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(dosTime, 12); cen.writeUInt16LE(dosDate, 14); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(raw.length, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += 30 + name.length + comp.length;
  }
  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cenBuf, end]);
}

// ---------- Data ----------
function loadParticipants(f) {
  const rows = db.prepare(`SELECT p.*, s.name school_name, c.name class_name, COALESCE(c.group_id, s.group_id) gid
      FROM participants p JOIN schools s ON s.id = p.school_id JOIN classes c ON c.id = p.class_id WHERE p.is_preview = 0`).all();
  const groups = new Map(db.prepare('SELECT * FROM study_groups').all().map((g) => [g.id, g]));
  const out = new Map();
  for (const p of rows) {
    if (f.school && p.school_id !== f.school) continue;
    if (f.class && p.class_id !== f.class) continue;
    if (f.group && p.gid !== f.group) continue;
    const g = groups.get(p.gid);
    out.set(p.id, { ...p, group_name: g ? g.name : '', group_kind: g ? g.kind : 'intervention (unassigned)' });
  }
  return out;
}
const pcols = (p) => ({
  participant_id: p.id, pseudonym_code: p.code, school_id: p.school_id, school: p.school_name,
  class_id: p.class_id, class: p.class_name, study_group: p.group_name, study_group_type: p.group_kind,
});
const inRange = (day, f) => (!f.from || (day && day >= f.from)) && (!f.to || (day && day <= f.to));
const localDay = (iso) => (iso ? cal.localDate(new Date(iso)) : null);

function participantsCsv(f) {
  const ps = loadParticipants(f);
  const cols = ['participant_id', 'pseudonym_code', 'school_id', 'school', 'class_id', 'class', 'study_group', 'study_group_type',
    'status', 'registered_utc', 'last_seen_utc', 'code_or_assignment_changes', 'activities_completed', 'class_points_earned'];
  const acts = new Map(db.prepare(`SELECT participant_id, SUM(status='completed') n, SUM(points_awarded) pts FROM activities WHERE is_preview = 0 GROUP BY participant_id`)
    .all().map((r) => [r.participant_id, r]));
  const hist = new Map(db.prepare("SELECT participant_id, COUNT(*) n FROM participant_history WHERE change <> 'registered' GROUP BY participant_id").all().map((r) => [r.participant_id, r.n]));
  const rows = [...ps.values()].map((p) => ({
    ...pcols(p), status: p.status, registered_utc: p.created_at, last_seen_utc: p.last_seen_at,
    code_or_assignment_changes: hist.get(p.id) || 0, activities_completed: acts.get(p.id)?.n || 0, class_points_earned: acts.get(p.id)?.pts || 0,
  }));
  return toCsv(cols, rows);
}

function participantHistoryCsv(f) {
  const ps = loadParticipants(f);
  const cols = ['participant_id', 'changed_utc', 'change', 'old_school_id', 'old_class_id', 'old_code', 'new_school_id', 'new_class_id', 'new_code', 'reason', 'changed_by', 'changed_by_role'];
  const rows = db.prepare('SELECT * FROM participant_history ORDER BY id').all().filter((h) => ps.has(h.participant_id)).map((h) => ({
    participant_id: h.participant_id, changed_utc: h.at, change: h.change, old_school_id: h.old_school_id, old_class_id: h.old_class_id, old_code: h.old_code,
    new_school_id: h.new_school_id, new_class_id: h.new_class_id, new_code: h.new_code, reason: h.reason, changed_by: h.username, changed_by_role: h.role,
  }));
  return toCsv(cols, rows);
}

const versionCache = new Map();
function videoVersion(videoId, version) {
  const k = `${videoId}:${version}`;
  if (!versionCache.has(k)) {
    const r = db.prepare('SELECT data FROM video_versions WHERE video_id = ? AND version = ?').get(videoId, version);
    versionCache.set(k, r ? JSON.parse(r.data) : null);
  }
  return versionCache.get(k);
}

function activitiesCsv(f) {
  versionCache.clear();
  const ps = loadParticipants(f);
  const months = new Map(db.prepare('SELECT * FROM months').all().map((m) => [m.id, m]));
  const classes = new Map(db.prepare('SELECT id, name FROM classes').all().map((c) => [c.id, c.name]));
  const cols = ['participant_id', 'pseudonym_code', 'school_id', 'school', 'class_id', 'class', 'study_group', 'study_group_type',
    'activity_id', 'activity_date', 'started_date', 'monthly_pool_id', 'monthly_pool', 'video_id', 'video_version_delivered', 'video_title', 'video_topic',
    'playback_start_utc', 'first_full_playback_utc', 'quiz_transition_utc', 'total_playback_seconds', 'complete_playbacks', 'technical_interruptions',
    'quiz_answer_option', 'quiz_answer_text', 'quiz_version_answered', 'answer_correct', 'answered_utc', 'class_points_awarded', 'credited_class_id', 'credited_class',
    'rating', 'rated_utc', 'activity_status', 'activity_completed', 'completed_utc', 'cancelled_reason'];
  const rows = [];
  for (const a of db.prepare('SELECT * FROM activities WHERE is_preview = 0 ORDER BY participant_id, id').all()) {
    const p = ps.get(a.participant_id);
    if (!p || !inRange(a.counted_day, f)) continue;
    const v = videoVersion(a.video_id, a.video_version) || {};
    const av = a.answer_version ? videoVersion(a.video_id, a.answer_version) || {} : {};
    rows.push({
      ...pcols(p), activity_id: a.id, activity_date: a.counted_day, started_date: a.started_day,
      monthly_pool_id: a.month_id, monthly_pool: months.get(a.month_id)?.label, video_id: a.video_id, video_version_delivered: a.video_version,
      video_title: v.title, video_topic: v.topic, playback_start_utc: a.first_play_at, first_full_playback_utc: a.first_full_playback_at,
      quiz_transition_utc: a.quiz_opened_at, total_playback_seconds: Math.round(a.total_play_seconds * 10) / 10, complete_playbacks: a.complete_playbacks,
      technical_interruptions: a.interruptions, quiz_answer_option: a.answer_index == null ? null : a.answer_index + 1,
      quiz_answer_text: a.answer_index == null ? null : av.options?.[a.answer_index], quiz_version_answered: a.answer_version,
      answer_correct: a.correct, answered_utc: a.answered_at, class_points_awarded: a.points_awarded, credited_class_id: a.class_id,
      credited_class: classes.get(a.class_id), rating: a.rating, rated_utc: a.rated_at, activity_status: a.status,
      activity_completed: a.status === 'completed' ? 1 : 0, completed_utc: a.completed_at, cancelled_reason: a.cancelled_reason,
    });
  }
  return toCsv(cols, rows);
}

function playbackEventsCsv(f) {
  const ps = loadParticipants(f);
  const cols = ['event_id', 'activity_id', 'participant_id', 'video_id', 'event_type', 'event_utc', 'event_local_date', 'video_position_seconds', 'detail'];
  const rows = [];
  for (const e of db.prepare(`SELECT e.*, a.video_id FROM playback_events e JOIN activities a ON a.id = e.activity_id WHERE a.is_preview = 0 ORDER BY e.id`).all()) {
    if (!ps.has(e.participant_id)) continue;
    const day = localDay(e.at);
    if (!inRange(day, f)) continue;
    rows.push({ event_id: e.id, activity_id: e.activity_id, participant_id: e.participant_id, video_id: e.video_id, event_type: e.type,
      event_utc: e.at, event_local_date: day, video_position_seconds: e.position, detail: e.detail });
  }
  return toCsv(cols, rows);
}

function playlistsCsv(f) {
  const ps = loadParticipants(f);
  const months = new Map(db.prepare('SELECT * FROM months').all().map((m) => [m.id, m]));
  const cols = ['participant_id', 'monthly_pool_id', 'monthly_pool', 'order_index', 'video_id', 'playlist_status', 'added_by_staff', 'added_utc', 'status_changed_utc'];
  const rows = [];
  let last = ''; let idx = 0;
  for (const it of db.prepare('SELECT * FROM playlist_items ORDER BY participant_id, month_id, position').all()) {
    if (!ps.has(it.participant_id)) continue;
    const k = it.participant_id + ':' + it.month_id;
    idx = k === last ? idx + 1 : 1; last = k;
    rows.push({ participant_id: it.participant_id, monthly_pool_id: it.month_id, monthly_pool: months.get(it.month_id)?.label, order_index: idx,
      video_id: it.video_id, playlist_status: it.status, added_by_staff: it.manual ? 1 : 0, added_utc: it.added_at, status_changed_utc: it.status_at });
  }
  return toCsv(cols, rows);
}

function loadResponseSets(f) {
  const ps = loadParticipants(f);
  const admins = new Map(db.prepare('SELECT * FROM administrations').all().map((a) => [a.id, a]));
  const cfgs = new Map();
  const cfg = (qid, v) => {
    const k = qid + ':' + v;
    if (!cfgs.has(k)) cfgs.set(k, JSON.parse(db.prepare('SELECT config FROM questionnaire_versions WHERE questionnaire_id = ? AND version = ?').get(qid, v).config));
    return cfgs.get(k);
  };
  const out = [];
  for (const rs of db.prepare('SELECT * FROM response_sets WHERE is_preview = 0 ORDER BY id').all()) {
    const p = ps.get(rs.participant_id);
    if (!p) continue;
    if (f.administration && rs.administration_id !== f.administration) continue;
    if (!inRange(localDay(rs.submitted_at || rs.started_at), f)) continue;
    out.push({ rs, p, admin: admins.get(rs.administration_id), cfg: cfg(rs.questionnaire_id, rs.version) });
  }
  return out;
}
const rsStatus = (rs) => (rs.status === 'completed' ? 'completed' : 'interrupted');
const rsCols = ({ rs, p, admin, cfg }) => ({
  ...pcols(p), response_set_id: rs.id, questionnaire_id: rs.questionnaire_id, questionnaire_title: cfg.title,
  administration_id: rs.administration_id, administration_label: admin?.label, config_version: rs.version,
  completion_status: rsStatus(rs), started_utc: rs.started_at, last_saved_utc: rs.updated_at, submitted_utc: rs.submitted_at,
});
const RS_COLS = ['participant_id', 'pseudonym_code', 'school_id', 'school', 'class_id', 'class', 'study_group', 'study_group_type',
  'response_set_id', 'questionnaire_id', 'questionnaire_title', 'administration_id', 'administration_label', 'config_version',
  'completion_status', 'started_utc', 'last_saved_utc', 'submitted_utc'];

function responsesCsv(f) {
  const cols = [...RS_COLS, 'question_id', 'question_code', 'question_position', 'question_text', 'question_required',
    'answer_option_position', 'answer_label', 'response_code', 'scoring_value', 'missing', 'answered_utc'];
  const rows = [];
  for (const x of loadResponseSets(f)) {
    const ans = new Map(db.prepare('SELECT * FROM responses WHERE response_set_id = ?').all(x.rs.id).map((r) => [r.question_id, r]));
    x.cfg.questions.forEach((q, i) => {
      const a = ans.get(q.id);
      rows.push({ ...rsCols(x), question_id: q.id, question_code: q.code, question_position: i + 1, question_text: q.text, question_required: q.required ? 1 : 0,
        answer_option_position: a ? a.option_index + 1 : null, answer_label: a?.label, response_code: a?.code, scoring_value: a?.value,
        missing: a ? 0 : 1, answered_utc: a?.answered_at });
    });
  }
  return toCsv(cols, rows);
}

function scoresCsv(f) {
  const cols = [...RS_COLS, 'overall_score', 'score_valid', 'scoring_method', 'missing_rule', 'min_answered', 'prorated', 'items_scored', 'items_answered', 'items_missing', 'questions_total', 'questions_answered'];
  const rows = loadResponseSets(f).map((x) => {
    const d = x.rs.score_detail ? JSON.parse(x.rs.score_detail) : {};
    const n = db.prepare('SELECT COUNT(*) n FROM responses WHERE response_set_id = ?').get(x.rs.id).n;
    return { ...rsCols(x), overall_score: x.rs.score, score_valid: x.rs.status === 'completed' ? (d.valid ? 1 : 0) : null,
      scoring_method: x.cfg.scoring?.method, missing_rule: x.cfg.scoring?.missing, min_answered: x.cfg.scoring?.minAnswered, prorated: x.cfg.scoring?.prorate ? 1 : 0,
      items_scored: d.items, items_answered: d.answered, items_missing: d.missingCount, questions_total: x.cfg.questions.length, questions_answered: n };
  });
  return toCsv(cols, rows);
}

function configCsv() {
  const cols = ['questionnaire_id', 'config_version', 'published_utc', 'published_by_role', 'title', 'language', 'partial_save',
    'scoring_method', 'missing_rule', 'min_answered', 'prorated', 'question_id', 'question_code', 'question_position', 'question_text',
    'question_type', 'question_required', 'included_in_score', 'option_position', 'option_label', 'response_code', 'scoring_value'];
  const rows = [];
  for (const v of db.prepare('SELECT * FROM questionnaire_versions ORDER BY questionnaire_id, version').all()) {
    const c = JSON.parse(v.config);
    c.questions.forEach((q, qi) => q.options.forEach((o, oi) => rows.push({
      questionnaire_id: v.questionnaire_id, config_version: v.version, published_utc: v.published_at, published_by_role: v.published_role,
      title: c.title, language: c.language, partial_save: c.partialSave ? 1 : 0, scoring_method: c.scoring.method, missing_rule: c.scoring.missing,
      min_answered: c.scoring.minAnswered, prorated: c.scoring.prorate ? 1 : 0, question_id: q.id, question_code: q.code, question_position: qi + 1,
      question_text: q.text, question_type: q.type, question_required: q.required ? 1 : 0, included_in_score: c.scoring.questionIds.includes(q.id) ? 1 : 0,
      option_position: oi + 1, option_label: o.label, response_code: o.code, scoring_value: o.value,
    })));
  }
  return toCsv(cols, rows);
}

function videosCsv() {
  const cols = ['video_id', 'version', 'published_utc', 'published_by_role', 'title', 'topic', 'duration_seconds', 'quiz_question',
    'option_1', 'option_2', 'option_3', 'correct_option', 'currently_active', 'archived', 'deleted_utc', 'pools_current'];
  const pools = new Map();
  for (const r of db.prepare('SELECT mp.video_id, m.label FROM month_pool mp JOIN months m ON m.id = mp.month_id WHERE mp.active = 1').all()) {
    pools.set(r.video_id, [...(pools.get(r.video_id) || []), r.label]);
  }
  const rows = db.prepare(`SELECT vv.*, v.active, v.archived, v.deleted_at FROM video_versions vv JOIN videos v ON v.id = vv.video_id ORDER BY vv.video_id, vv.version`).all().map((r) => {
    const d = JSON.parse(r.data);
    return { video_id: r.video_id, version: r.version, published_utc: r.published_at, published_by_role: r.published_role, title: d.title, topic: d.topic,
      duration_seconds: d.duration, quiz_question: d.question, option_1: d.options?.[0], option_2: d.options?.[1], option_3: d.options?.[2],
      correct_option: Number(d.correct) + 1, currently_active: r.active, archived: r.archived, deleted_utc: r.deleted_at, pools_current: (pools.get(r.video_id) || []).join(' | ') };
  });
  return toCsv(cols, rows);
}

/** One row per video: exposure, repeat plays, ratings and quiz correctness (participant and date filters apply). */
function videoStatsCsv(f) {
  const ps = loadParticipants(f);
  const cols = ['video_id', 'title', 'times_shown', 'avg_repeat_plays_per_session', 'ratings_thumbs_up', 'ratings_neutral', 'ratings_thumbs_down',
    'quiz_answers_submitted', 'quiz_percent_correct', 'deleted'];
  const stats = new Map();
  const get = (vid) => {
    if (!stats.has(vid)) stats.set(vid, { shown: 0, repeats: 0, up: 0, neutral: 0, down: 0, answered: 0, correct: 0 });
    return stats.get(vid);
  };
  const titles = new Map();
  const deleted = new Set(db.prepare('SELECT id FROM videos WHERE deleted_at IS NOT NULL').all().map((x) => x.id));
  for (const v of db.prepare('SELECT * FROM videos ORDER BY id').all()) {
    const pub = v.published_version ? db.prepare('SELECT data FROM video_versions WHERE video_id = ? AND version = ?').get(v.id, v.published_version) : null;
    titles.set(v.id, JSON.parse(pub ? pub.data : v.draft).title || '');
    if (v.published_version) get(v.id);
  }
  for (const a of db.prepare('SELECT * FROM activities WHERE is_preview = 0').all()) {
    if (!ps.has(a.participant_id) || !inRange(a.counted_day, f)) continue;
    const x = get(a.video_id);
    // A viewing session = one activity in which playback actually started.
    if (a.first_play_at) { x.shown++; x.repeats += Math.max(a.complete_playbacks - 1, 0); }
    if (a.rating === 'up') x.up++; else if (a.rating === 'neutral') x.neutral++; else if (a.rating === 'down') x.down++;
    if (a.answer_index != null) { x.answered++; if (a.correct) x.correct++; }
  }
  const rows = [...stats.entries()].sort((a, b) => a[0] - b[0]).map(([vid, x]) => ({
    video_id: vid, title: titles.get(vid) ?? '(deleted video)', times_shown: x.shown,
    avg_repeat_plays_per_session: x.shown ? (x.repeats / x.shown).toFixed(2) : null,
    ratings_thumbs_up: x.up, ratings_neutral: x.neutral, ratings_thumbs_down: x.down,
    quiz_answers_submitted: x.answered, quiz_percent_correct: x.answered ? (100 * x.correct / x.answered).toFixed(1) : null,
    deleted: deleted.has(vid) ? 1 : 0,
  }));
  return toCsv(cols, rows);
}

function rankingCsv(f) {
  const s = settings();
  const cfg = s.rankingPublished || s.rankingDraft;
  const rk = computeRanking(cfg, { schoolId: f.school });
  const cols = ['ranking_config_status', 'reporting_period_start', 'reporting_period_end', 'ranking_method', 'school_id', 'school', 'class_id', 'class',
    'raw_points', 'denominator_eligible_participants', 'ranking_score', 'rank', 'tie'];
  const rows = rk.rows.filter((r) => !f.class || r.classId === f.class).map((r) => ({
    ranking_config_status: s.rankingPublished ? 'published' : 'draft (not published)', reporting_period_start: rk.periodStart, reporting_period_end: rk.periodEnd,
    ranking_method: rk.method, school_id: r.schoolId, school: r.school, class_id: r.classId, class: r.className, raw_points: r.points,
    denominator_eligible_participants: r.denominator, ranking_score: r.score, rank: r.rank, tie: r.tie ? 1 : 0,
  }));
  return toCsv(cols, rows);
}

const DICTIONARY = [
  ['*', '(general)', 'Text values that start with =, +, -, @ or a tab carry a leading apostrophe (\') so spreadsheet programs do not run them as formulas; remove it if needed. All files are UTF-8 CSV with comma separator. Fields ending in _utc are ISO 8601 timestamps in UTC. Fields ending in _date are local calendar dates (YYYY-MM-DD) in the configured time zone (see TIME_ZONE). Files can be joined on participant_id, activity_id, video_id (+version), response_set_id, questionnaire_id (+config_version), administration_id and question_id.'],
  ['*', 'participant_id', 'Stable internal participant identifier. Never changes, even if the pseudonymisation code, school or class is corrected.'],
  ['*', 'pseudonym_code', 'Six-character alphanumeric pseudonymisation code entered by the student (stored upper-case; leading zeros preserved). Current value – see participant_history.csv for corrections.'],
  ['*', 'school_id / school / class_id / class', 'Current school and class assignment of the participant.'],
  ['*', 'study_group / study_group_type', 'Current study group (class assignment overrides school assignment). Type is intervention or control; unassigned participants are treated as intervention.'],
  ['participants.csv', 'status', 'active = current record; excluded = record marked by staff as duplicate/withdrawn (data retained).'],
  ['participants.csv', 'class_points_earned', 'Class points credited through this participant’s correct quiz answers (never shown publicly).'],
  ['participant_history.csv', 'change', 'registered, reassigned (code/school/class corrected by staff), status change. Old/new values and reason are logged with the editing role.'],
  ['activities.csv', '(row)', 'One row per video activity (= one video delivered to one participant). Repeated playback of the same video within an activity is counted in complete_playbacks and does NOT create new rows; a new row always means exposure to a different video.'],
  ['activities.csv', 'activity_date', 'School day whose daily allowance the activity used (local date). started_date differs if an interrupted activity was resumed on a later day.'],
  ['activities.csv', 'monthly_pool', 'Monthly video pool from which the video was delivered.'],
  ['activities.csv', 'video_version_delivered', 'Published content version of the video at the start of the activity (see videos.csv).'],
  ['activities.csv', 'playback_start_utc', 'First time playback started (documents delivery, not attention).'],
  ['activities.csv', 'first_full_playback_utc', 'First uninterrupted complete playback (seeking cannot unlock this).'],
  ['activities.csv', 'quiz_transition_utc', 'Time the participant pressed Next (Weiter) to open the quiz.'],
  ['activities.csv', 'total_playback_seconds', 'Accumulated seconds of actual playback reported by the player, across all loops and sessions.'],
  ['activities.csv', 'complete_playbacks', 'Number of complete playbacks (loops) of the video in this activity.'],
  ['activities.csv', 'technical_interruptions', 'Count of technical interruptions (video load errors, stalls, network errors, page closed mid-activity).'],
  ['activities.csv', 'quiz_answer_option', 'Chosen answer option 1–3. quiz_version_answered = video content version used to check the answer.'],
  ['activities.csv', 'answer_correct', '1 = correct, 0 = incorrect, empty = not answered. Checked on the server.'],
  ['activities.csv', 'class_points_awarded', '1 if a class point was credited (correct answer, intervention participant), else 0. Credited once only.'],
  ['activities.csv', 'credited_class_id', 'Class that received the point.'],
  ['activities.csv', 'rating', 'Answer to "Wie hat dir das Video gefallen?": up, neutral, down; empty = not rated.'],
  ['activities.csv', 'activity_status', 'started (video), quiz (quiz opened, not answered), completed (quiz answer submitted), cancelled (video removed from pool before completion).'],
  ['playback_events.csv', 'event_type', 'play_start, full_playback, full_playback_rejected (implausibly fast), heartbeat, pause, interruption, quiz_open, replay_from_quiz.'],
  ['playlists.csv', '(row)', 'Individual random order of each participant’s monthly pool. playlist_status: pending (not played yet), done, skipped (missed school day under the "skip" policy), removed (taken out of this participant’s list by staff).'],
  ['playlists.csv', 'added_by_staff', '1 = video added to this participant’s list manually by staff (served even if it is not in the month’s pool); 0 = from the monthly pool.'],
  ['video_statistics.csv', '(row)', 'One row per video. Participant filters and the date range (activity date) apply. Preview participants are excluded.'],
  ['video_statistics.csv', 'times_shown', 'Number of viewing sessions in which the video was shown: activities in which playback started. Repeated or looped playback within one activity counts once.'],
  ['video_statistics.csv', 'avg_repeat_plays_per_session', 'Mean number of repeat plays per viewing session, including sessions with none. Repeat plays = complete playbacks beyond the first one (complete_playbacks − 1, minimum 0). Empty if the video was never shown.'],
  ['video_statistics.csv', 'ratings_thumbs_up / ratings_neutral / ratings_thumbs_down', 'Number of ratings given in each category (one rating per activity at most).'],
  ['video_statistics.csv', 'quiz_percent_correct', 'Correct answers as a percentage of submitted quiz answers (quiz_answers_submitted), one decimal. Empty if no answers were submitted.'],
  ['questionnaire_responses.csv', '(row)', 'One row per question per response set (long format). Unanswered questions appear with missing = 1.'],
  ['questionnaire_responses.csv', 'completion_status', 'completed = submitted; interrupted = started but not submitted (answers present only if partial saving was enabled).'],
  ['questionnaire_responses.csv', 'config_version', 'Questionnaire configuration version the participant answered (see questionnaire_config.csv). Later edits never change stored data.'],
  ['questionnaire_responses.csv', 'response_code / scoring_value', 'Response code and numeric scoring value of the chosen option, as configured in that version. They are configured independently.'],
  ['questionnaire_scores.csv', 'overall_score', 'Overall questionnaire score calculated at submission with the scoring rule of config_version. Empty if no score is configured or the missing-answer rule invalidated it. Separate from class competition points.'],
  ['questionnaire_scores.csv', 'missing_rule', 'ignore = score from answered items; zero = missing counted as 0; require_all = no score if any scored item missing; min_answered = no score if fewer than min_answered items answered. prorated = sum rescaled to all scored items (mean × number of items).'],
  ['questionnaire_config.csv', '(row)', 'Every published questionnaire version with all questions, answer options, response codes, scoring values and scoring rules.'],
  ['videos.csv', '(row)', 'Every published video version with quiz question, options and answer key.'],
  ['videos.csv', 'deleted_utc', 'When staff deleted the video (empty = not deleted). A deleted video and its files are gone from the app; its published versions are kept here so earlier activities stay interpretable.'],
  ['video_statistics.csv', 'deleted', '1 if staff have deleted the video (participant data for it is kept).'],
  ['ranking.csv', '(row)', 'Class ranking using the published ranking configuration (or the draft if none is published). raw_points = sum of class points in the reporting period; ranking_score = raw_points, or raw_points / denominator_eligible_participants for the per-participant method. Equal scores share a rank (tie = 1). Only intervention classes compete.'],
];

function dictionaryCsv() {
  const s = settings();
  const rows = DICTIONARY.map(([file, field, description]) => ({ file, field, description }));
  rows.unshift({ file: '*', field: 'TIME_ZONE', description: `Configured local time zone: ${s.timezone}. Export generated ${new Date().toISOString()}.` });
  rows.push({ file: 'ranking.csv', field: 'ranking_method', description: Object.entries(RANKING_METHODS).map(([k, v]) => `${k} = ${v}`).join('; ') });
  return toCsv(['file', 'field', 'description'], rows);
}

const FILES = {
  'participants.csv': participantsCsv,
  'participant_history.csv': participantHistoryCsv,
  'activities.csv': activitiesCsv,
  'playback_events.csv': playbackEventsCsv,
  'playlists.csv': playlistsCsv,
  'questionnaire_responses.csv': responsesCsv,
  'questionnaire_scores.csv': scoresCsv,
  'questionnaire_config.csv': configCsv,
  'videos.csv': videosCsv,
  'video_statistics.csv': videoStatsCsv,
  'ranking.csv': rankingCsv,
  'data_dictionary.csv': dictionaryCsv,
};

function parseFilters(q) {
  const num = (v) => (v ? Number(v) || null : null);
  return { school: num(q.school), class: num(q.class), group: num(q.group), administration: num(q.administration),
    from: cal.isDate(q.from) ? q.from : null, to: cal.isDate(q.to) ? q.to : null };
}

module.exports = { FILES, parseFilters, zip, toCsv };
