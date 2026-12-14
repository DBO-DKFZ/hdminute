'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(path.join(UPLOAD_DIR, 'videos'), { recursive: true });
fs.mkdirSync(path.join(UPLOAD_DIR, 'thumbs'), { recursive: true });

const db = new Database(path.join(DATA_DIR, 'app.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS staff_sessions (
  token TEXT PRIMARY KEY, staff_id INTEGER NOT NULL REFERENCES staff(id),
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, staff_id INTEGER, username TEXT, role TEXT,
  action TEXT NOT NULL, entity TEXT, entity_id TEXT, details TEXT);

CREATE TABLE IF NOT EXISTS study_groups (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('intervention','control')),
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS schools (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, group_id INTEGER REFERENCES study_groups(id),
  weekdays TEXT NOT NULL DEFAULT '1,2,3,4,5', archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY, school_id INTEGER NOT NULL REFERENCES schools(id), name TEXT NOT NULL,
  group_id INTEGER REFERENCES study_groups(id), archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS participants (
  id TEXT PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  class_id INTEGER NOT NULL REFERENCES classes(id),
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  is_preview INTEGER NOT NULL DEFAULT 0,
  preview_group_id INTEGER,
  group_id_at_registration INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_seen_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS participants_identity
  ON participants(class_id, code) WHERE status = 'active' AND is_preview = 0;
CREATE TABLE IF NOT EXISTS participant_history (
  id INTEGER PRIMARY KEY, participant_id TEXT NOT NULL, at TEXT NOT NULL, username TEXT, role TEXT,
  change TEXT NOT NULL, old_school_id INTEGER, old_class_id INTEGER, old_code TEXT,
  new_school_id INTEGER, new_class_id INTEGER, new_code TEXT, reason TEXT);
CREATE TABLE IF NOT EXISTS devices (
  token TEXT PRIMARY KEY, participant_id TEXT NOT NULL REFERENCES participants(id),
  created_at TEXT NOT NULL, last_seen_at TEXT, revoked_at TEXT, revoked_by TEXT, user_agent TEXT);
CREATE TABLE IF NOT EXISTS support_reports (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, school_id INTEGER, class_id INTEGER, code TEXT, note TEXT,
  created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', resolved_at TEXT, resolved_by TEXT, resolution TEXT);

CREATE TABLE IF NOT EXISTS videos (
  id INTEGER PRIMARY KEY, draft TEXT NOT NULL, published_version INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS video_versions (
  id INTEGER PRIMARY KEY, video_id INTEGER NOT NULL REFERENCES videos(id), version INTEGER NOT NULL,
  data TEXT NOT NULL, published_at TEXT NOT NULL, published_by TEXT, published_role TEXT,
  UNIQUE (video_id, version));

CREATE TABLE IF NOT EXISTS months (
  id INTEGER PRIMARY KEY, label TEXT NOT NULL, start_date TEXT, end_date TEXT,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS month_pool (
  month_id INTEGER NOT NULL REFERENCES months(id), video_id INTEGER NOT NULL REFERENCES videos(id),
  active INTEGER NOT NULL DEFAULT 1, added_at TEXT NOT NULL, removed_at TEXT,
  PRIMARY KEY (month_id, video_id));
CREATE TABLE IF NOT EXISTS pauses (
  id INTEGER PRIMARY KEY, school_id INTEGER REFERENCES schools(id), start_date TEXT NOT NULL,
  end_date TEXT NOT NULL, label TEXT, created_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS playlists (
  participant_id TEXT NOT NULL, month_id INTEGER NOT NULL, created_at TEXT NOT NULL, created_day TEXT NOT NULL,
  PRIMARY KEY (participant_id, month_id));
CREATE TABLE IF NOT EXISTS playlist_items (
  participant_id TEXT NOT NULL, month_id INTEGER NOT NULL, video_id INTEGER NOT NULL,
  position REAL NOT NULL, status TEXT NOT NULL DEFAULT 'pending', added_at TEXT NOT NULL, status_at TEXT,
  PRIMARY KEY (participant_id, month_id, video_id));

CREATE TABLE IF NOT EXISTS activities (
  id INTEGER PRIMARY KEY, participant_id TEXT NOT NULL REFERENCES participants(id),
  school_id INTEGER, class_id INTEGER, group_id INTEGER, month_id INTEGER, video_id INTEGER NOT NULL,
  video_version INTEGER, answer_version INTEGER,
  started_day TEXT NOT NULL, counted_day TEXT NOT NULL,
  status TEXT NOT NULL, is_preview INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL, first_play_at TEXT, first_full_playback_at TEXT, quiz_opened_at TEXT,
  answered_at TEXT, answered_day TEXT, answer_index INTEGER, correct INTEGER, points_awarded INTEGER NOT NULL DEFAULT 0,
  rating TEXT, rated_at TEXT, completed_at TEXT, cancelled_at TEXT, cancelled_reason TEXT,
  total_play_seconds REAL NOT NULL DEFAULT 0, complete_playbacks INTEGER NOT NULL DEFAULT 0,
  interruptions INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS activities_one_per_day
  ON activities(participant_id, counted_day) WHERE status <> 'cancelled' AND is_preview = 0;
CREATE INDEX IF NOT EXISTS activities_participant ON activities(participant_id);
CREATE TABLE IF NOT EXISTS playback_events (
  id INTEGER PRIMARY KEY, activity_id INTEGER NOT NULL, participant_id TEXT NOT NULL, type TEXT NOT NULL,
  at TEXT NOT NULL, position REAL, detail TEXT);
CREATE INDEX IF NOT EXISTS playback_events_activity ON playback_events(activity_id);

CREATE TABLE IF NOT EXISTS questionnaires (
  id INTEGER PRIMARY KEY, draft TEXT NOT NULL, published_version INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS questionnaire_versions (
  id INTEGER PRIMARY KEY, questionnaire_id INTEGER NOT NULL REFERENCES questionnaires(id), version INTEGER NOT NULL,
  config TEXT NOT NULL, published_at TEXT NOT NULL, published_by TEXT, published_role TEXT,
  UNIQUE (questionnaire_id, version));
CREATE TABLE IF NOT EXISTS administrations (
  id INTEGER PRIMARY KEY, questionnaire_id INTEGER NOT NULL REFERENCES questionnaires(id), label TEXT NOT NULL,
  available_from TEXT, available_until TEXT, active INTEGER NOT NULL DEFAULT 0, required INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0, target TEXT NOT NULL DEFAULT '{"mode":"all"}',
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS response_sets (
  id INTEGER PRIMARY KEY, participant_id TEXT NOT NULL REFERENCES participants(id),
  questionnaire_id INTEGER NOT NULL, administration_id INTEGER NOT NULL, version INTEGER NOT NULL,
  is_preview INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
  started_at TEXT NOT NULL, updated_at TEXT NOT NULL, submitted_at TEXT,
  score REAL, score_detail TEXT,
  UNIQUE (participant_id, administration_id));
CREATE TABLE IF NOT EXISTS responses (
  response_set_id INTEGER NOT NULL REFERENCES response_sets(id), question_id TEXT NOT NULL,
  option_index INTEGER NOT NULL, label TEXT, code TEXT, value REAL, answered_at TEXT NOT NULL,
  PRIMARY KEY (response_set_id, question_id));

CREATE TABLE IF NOT EXISTS ranking_log (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, username TEXT, role TEXT, action TEXT NOT NULL, config TEXT NOT NULL);

-- Background conversion of uploaded video files (see media.js). status: queued | running | done | failed | cancelled
CREATE TABLE IF NOT EXISTS video_jobs (
  id INTEGER PRIMARY KEY, video_id INTEGER NOT NULL, source TEXT NOT NULL, original_name TEXT,
  status TEXT NOT NULL, progress REAL, error TEXT, output TEXT, duration REAL, info TEXT,
  staff_id INTEGER, username TEXT, role TEXT,
  created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT);
CREATE INDEX IF NOT EXISTS video_jobs_video ON video_jobs (video_id, id);
`);

// ---------- Additive migrations for databases created by earlier versions ----------
const hasColumn = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
// Maximum number of active participants per class (NULL = no limit).
if (!hasColumn('classes', 'max_participants')) db.exec('ALTER TABLE classes ADD COLUMN max_participants INTEGER');
// 1 = video added to this participant's playlist by staff (served even if it is not in the month's pool).
if (!hasColumn('videos', 'deleted_at')) db.exec('ALTER TABLE videos ADD COLUMN deleted_at TEXT');
// 1 = re-encode even if the file already looks iPad-compatible.
if (!hasColumn('video_jobs', 'force')) db.exec('ALTER TABLE video_jobs ADD COLUMN force INTEGER NOT NULL DEFAULT 0');
if (!hasColumn('playlist_items', 'manual')) db.exec('ALTER TABLE playlist_items ADD COLUMN manual INTEGER NOT NULL DEFAULT 0');

const now = () => new Date().toISOString();

const DEFAULT_SETTINGS = {
  timezone: 'Europe/Berlin',
  pilotStart: null,
  pilotEnd: null,
  missedDays: 'catch_up',          // 'catch_up' | 'skip'
  resumeDuringPauses: false,
  rankingDraft: { method: 'total', periodStart: null, periodEnd: null, denominators: {} },
  rankingPublished: null,
  // Student sign-in: label above the code field (editable under Schools & classes).
  codeLabel: 'Dein Code (6 Zeichen: Buchstaben und/oder Ziffern)',
};

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return DEFAULT_SETTINGS[key] === undefined ? null : structuredClone(DEFAULT_SETTINGS[key]);
  return JSON.parse(row.value);
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}
function settings() {
  const out = structuredClone(DEFAULT_SETTINGS);
  for (const row of db.prepare('SELECT key, value FROM settings').all()) out[row.key] = JSON.parse(row.value);
  return out;
}

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function randomId(prefix, len = 8) {
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
  return prefix + s;
}
const randomToken = () => crypto.randomBytes(32).toString('base64url');

// Seed the two default study groups on a fresh database.
if (db.prepare('SELECT COUNT(*) n FROM study_groups').get().n === 0) {
  const ins = db.prepare('INSERT INTO study_groups (name, kind, created_at) VALUES (?, ?, ?)');
  ins.run('Intervention', 'intervention', now());
  ins.run('Control', 'control', now());
}

module.exports = { db, now, DATA_DIR, UPLOAD_DIR, getSetting, setSetting, settings, randomId, randomToken };
