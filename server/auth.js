'use strict';
const crypto = require('crypto');
const { db, now, randomToken } = require('./db');

const ROLES = {
  admin: 'Technical administrator',
  content: 'Content manager',
  research: 'Researcher (data exports)',
  classview: 'Class view (aggregated rankings only)',
};

// Permission -> roles allowed.
const PERMS = {
  content: ['admin', 'content'],          // videos, quizzes, pools, questionnaires, calendar, schools
  participants: ['admin', 'content'],     // codes, assignments, devices, support reports
  ranking_view: ['admin', 'content', 'research', 'classview'],
  ranking_edit: ['admin', 'content'],
  export: ['admin', 'research'],          // research exports
  responses: ['admin', 'research'],       // individual questionnaire responses
  audit: ['admin', 'content', 'research'],
  users: ['admin'],
};
const permsFor = (role) => Object.keys(PERMS).filter((p) => PERMS[p].includes(role));

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [, saltHex, hashHex] = String(stored).split('$');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const raw = part.slice(i + 1).trim();
    // Other sites on the parent domain can send cookies we don't control; a malformed one must not break requests.
    let value = raw;
    try { value = decodeURIComponent(raw); } catch { /* keep the raw value */ }
    out[part.slice(0, i).trim()] = value;
  }
  return out;
}
function cookieFlags(req) {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  return `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

// ---------- Staff sessions ----------
const SESSION_HOURS = 12;
function createStaffSession(res, req, staffId) {
  const token = randomToken();
  const exp = new Date(Date.now() + SESSION_HOURS * 3600e3).toISOString();
  db.prepare('DELETE FROM staff_sessions WHERE expires_at <= ?').run(now());
  db.prepare('INSERT INTO staff_sessions (token, staff_id, created_at, expires_at) VALUES (?,?,?,?)').run(token, staffId, now(), exp);
  res.setHeader('Set-Cookie', `hdm_staff=${token}; ${cookieFlags(req)}; Max-Age=${SESSION_HOURS * 3600}`);
}
function destroyStaffSession(req, res) {
  const t = parseCookies(req).hdm_staff;
  if (t) db.prepare('DELETE FROM staff_sessions WHERE token = ?').run(t);
  res.setHeader('Set-Cookie', `hdm_staff=; ${cookieFlags(req)}; Max-Age=0`);
}
function staffAuth(req, res, next) {
  const t = parseCookies(req).hdm_staff;
  if (t) {
    req.staffToken = t;
    const row = db.prepare(`SELECT s.id, s.username, s.role, s.active, ss.expires_at FROM staff_sessions ss
      JOIN staff s ON s.id = ss.staff_id WHERE ss.token = ?`).get(t);
    if (row && row.active && row.expires_at > now()) {
      req.staff = { id: row.id, username: row.username, role: row.role, perms: permsFor(row.role) };
    }
  }
  if (!req.staff) return res.status(401).json({ error: 'not_authenticated', message: 'Please log in.' });
  // CSRF defence: state-changing requests must come from our own scripts (custom header).
  if (req.method !== 'GET' && req.headers['x-hdm'] !== '1') return res.status(403).json({ error: 'csrf', message: 'Missing request header.' });
  next();
}
const requirePerm = (perm) => (req, res, next) =>
  req.staff && req.staff.perms.includes(perm) ? next() : res.status(403).json({ error: 'forbidden', message: 'Your role does not allow this action.' });

function audit(req, action, entity, entityId, details) {
  db.prepare('INSERT INTO audit_log (at, staff_id, username, role, action, entity, entity_id, details) VALUES (?,?,?,?,?,?,?,?)')
    .run(now(), req.staff?.id ?? null, req.staff?.username ?? null, req.staff?.role ?? null, action, entity ?? null,
      entityId == null ? null : String(entityId), details == null ? null : JSON.stringify(details));
}

// ---------- Participant devices ----------
const DEVICE_MAX_AGE = 400 * 24 * 3600; // browsers cap cookie lifetime at ~400 days
function issueDevice(req, res, participantId, { setCookie = true } = {}) {
  const token = randomToken();
  db.prepare('INSERT INTO devices (token, participant_id, created_at, last_seen_at, user_agent) VALUES (?,?,?,?,?)')
    .run(token, participantId, now(), now(), String(req.headers['user-agent'] || '').slice(0, 200));
  if (setCookie) res.setHeader('Set-Cookie', `hdm_device=${token}; ${cookieFlags(req)}; Max-Age=${DEVICE_MAX_AGE}`);
  return token;
}
function deviceToken(req) { return req.headers['x-device-token'] || parseCookies(req).hdm_device || null; }
function clearDeviceCookie(req, res) { res.setHeader('Set-Cookie', `hdm_device=; ${cookieFlags(req)}; Max-Age=0`); }

function participantAuth(req, res, next) {
  const t = deviceToken(req);
  if (t) {
    const row = db.prepare(`SELECT p.* FROM devices d JOIN participants p ON p.id = d.participant_id
      WHERE d.token = ? AND d.revoked_at IS NULL AND p.status = 'active'`).get(t);
    if (row) {
      req.participant = row;
      req.deviceToken = t;
      db.prepare('UPDATE devices SET last_seen_at = ? WHERE token = ?').run(now(), t);
      db.prepare('UPDATE participants SET last_seen_at = ? WHERE id = ?').run(now(), row.id);
    }
  }
  if (!req.participant) return res.status(401).json({ error: 'no_participant', message: 'Bitte melde dich an.' });
  next();
}

module.exports = {
  ROLES, PERMS, permsFor, hashPassword, verifyPassword, parseCookies,
  createStaffSession, destroyStaffSession, staffAuth, requirePerm, audit,
  issueDevice, deviceToken, clearDeviceCookie, participantAuth,
};
